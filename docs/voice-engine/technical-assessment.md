# Musical Voice Engine — technical assessment

Status: **working prototype, objectively measured, NOT validated with people.**
Date of measurements: November 2026. Reproduce with `pnpm voice:eval` (`services/voice-engine/eval/`).

## 1. Verdict in one paragraph

The engine reliably turns a recorded voice into three musical treatments (Melodic, Rhythmic, Harmonized) in
about 7% of the recording's length on a 2-core cloud container, without crashing on any input we threw at it,
and without measurable spectral damage to the voice. **What we cannot yet claim:** that the results sound
good, that the speaker remains recognisable, that the emotion survives, or that accents survive. Those need
human listeners and consenting speakers, and none were available. The "Musical" effect at the default
setting is also *measurably subtle* (see 4.3): whether it is musical enough to be a differentiator is the
first question for the listening test. Generating an audio file proves nothing; the numbers below are the
only claims this document makes.

## 2. What was built (implemented, not mocked)

| Part | State |
| --- | --- |
| Pitch/timing analysis (WORLD DIO + StoneMask), syllable nuclei, key from the speaker's own median pitch | Implemented, tested |
| TD-PSOLA pitch/time modification (own numpy implementation): keeps vowel formants, copies unvoiced consonants verbatim | Implemented; pitch accurate to ~0.1 % and formants preserved on a synthetic vowel |
| Natural / Melodic / Rhythmic / Harmonized transforms behind one registry (`/v1/modes` drives the UI, so a new mode needs no UI change) | Implemented |
| Quality guard (spectral-envelope drift → re-run softer) | Implemented; never fired on the corpus; **not calibrated to human perception** |
| Loudness matching + limiter (fair A/B, no clipping) | Implemented; no clipped samples in 153 runs |
| Delivery as MP3 + M4A/AAC with range requests | Implemented; duration + faststart verified with ffprobe |
| HTTP API, TTL deletion, explicit delete, keep/reject/save | Implemented, 44 tests |
| Web flow: record → listen → pick style → process → A/B compare → intensity → keep/reject → save | Implemented; end-to-end run in real Chromium with a fake microphone |
| Auth, quotas, object storage, job queue, database persistence | **Not built** (prototype stores files locally; localhost-only) |
| Real-time musical voice | **Not built, deliberately.** Live conversations stay unprocessed (project rule) |
| Voice cloning / voice conversion | **None, by design** |

## 3. Method and its limits

Corpus (`eval/corpus.py`): one real human clip (CMU PocketSphinx `goforward.raw`, 2.8 s, English; not bundled, set `VEYA_REAL_CLIP` to your copy, the harness runs without it); synthetic speech
from eSpeak NG in 7 languages (English ×3 pitches, Swahili, Spanish, French, Mandarin, Arabic, Hindi); 13
hostile inputs (silence, white noise, pure tone, 0.3 s, 70 s, truncated, random bytes, clipped, 10 dB noise,
8 kHz telephone band, 64 kbps MP3, stereo 48 kHz, 55 s).

**Synthetic speech is not evidence about real voices.** It has regular pitch, no breath, no room, no
emotion. It is useful for failure rates, multilingual crashes and timing. There is exactly one real human
utterance, so any statement about real speech rests on n = 1.

Metrics: processing time; mel-cepstral timbre drift (WORLD CheapTrick) between the original and the output
frame it was built from; STOI (pystoi, MIT) for intelligibility on the modes that keep timing intact;
distance of output pitch to the musical scale; ASR word error (PocketSphinx, English only) as a weak
secondary check; codec checks. A **metric sanity check** shows the drift metric responds to damage:
identical audio 0.03 dB; naive resample pitch-shift +2/+4/+7 semitones 27.4 / 30.4 / 32.9 dB.

## 4. Results (153 processing runs: 17 clips × 3 modes × 3 intensities; speech clips only unless stated)

### 4.1 Reliability
* Processing failures: **0 of 153** after fixes. The first run found a real crash (Rhythmic mode, Swahili
  clip: drum bed one sample shorter than the voice); fixed and covered by a regression test.
* Hostile inputs: silence → rejected `NO_SPEECH_DETECTED`; white noise → rejected; 0.3 s → `AUDIO_TOO_SHORT`;
  70 s → `AUDIO_TOO_LONG`; random bytes → `INVALID_AUDIO`; truncated file → `AUDIO_TOO_SHORT`. No crashes.
  A pure 220 Hz tone is *accepted* (it has a clear pitch). Harmless, and noted.

### 4.2 Speed and cost
* Real-time factor: **median 0.068, worst 0.10** (analysis + processing ÷ audio length) on 2 vCPU.
* 55 s recording (the maximum): 3.5–4.1 s per mode. Peak memory 266 MB for a 55 s clip.
* Analysis is done once per recording and reused for every style/intensity tried, so re-processing is cheaper.
* Consequence: this is **fast enough for an interactive "record → hear it a few seconds later" flow**,
  not for live conversation. Costs in §6.

### 4.3 Does it damage the voice? (proxies only)
| Mode | Timbre drift (dB, median; lower = closer to original) | STOI median (min) |
| --- | --- | --- |
| Melodic | 2.5 / 3.0 / 3.1 at intensity 0.3 / 0.6 / 1.0 | 0.97 (0.94) |
| Rhythmic | 2.6 / 2.5 / 2.5 | not computed (timing changes) |
| Harmonized | 2.5 / 2.6 / 2.8 | 0.97 → 0.95 (0.94) |

Maximum drift anywhere: 5.6 dB (speech), 5.8 dB (hostile inputs); the guard limit is 6.0. STOI is
0.94–0.98 for every language tested (Swahili, Spanish, French, Mandarin, Arabic, Hindi, English). Caveats:
STOI was designed for noise, not music; drift measures the *spectral envelope*, not identity. **A low drift
means "no gross vowel/timbre damage". It does not mean "sounds like you".**

### 4.4 Is it actually musical?
Median distance of the output pitch from the nearest note of the chosen scale (input ≈ 55 cents):
Melodic **52 / 51 / 38 cents** at intensity 0.3 / 0.6 / 1.0. So at the **default (0.5) the pitch is only
slightly more "on the notes" than speech**; only at the top of the slider does it move clearly. This is a
design trade (intelligibility first, shifts capped at ±1.5–4 semitones, natural micro-intonation kept). It
may be *too* gentle to be perceived as singing. We chose not to tune it blind; the listening test decides.
Rhythmic changes total duration by only 0.2–0.8 % (individual syllables move ≤ 90 ms); most of its audible
effect is the drum bed. Harmonized adds two backing voices built from the speaker's own syllables.

### 4.5 The intelligibility problem we found and mitigated
On the single real clip, the first version of Harmonized turned "go forward ten **meters**" into "…ten
**years**" (PocketSphinx). An ablation (`eval/harmonized_ablation.py`, STOI, the 10 speech clips) showed the cost was
spread across the backing voices, the pad and the reverb (each ≈ 0.01–0.02 STOI; mean 0.928 vs 0.949
without them). Mitigation: backing voices 4 dB quieter, reverb roughly halved, the pad now **off by default**
(it was always described as optional). After the change the real clip is recognised correctly in all
three modes at all intensities, and Harmonized STOI is 0.96 at the default. This is one word on one clip: it
shows the fix moved things the right way, not that Harmonized is now safe. **Harmonized remains the
highest intelligibility risk** and the first thing to test with people.

### 4.6 A note on the ASR numbers (what NOT to conclude)
PocketSphinx is a small English recogniser and mangles even the *unprocessed* eSpeak audio (median
word error 0.63). Processed Harmonized audio scored a *lower* error (0.16) on those clips. That is an
ASR/language-model quirk, not evidence that Harmonized improves clarity, and we do not claim it.
ASR is therefore only used as a tripwire on the real clip. **Multilingual ASR was not measured** at all.

### 4.7 Playback compatibility
MP3 128 kbps and AAC-LC 96 kbps in an MP4 container with the index first (`+faststart`); durations match
within 150 ms in 17/17 files; HTTP range requests are served (iOS Safari needs them). **Not tested on any real
iPhone/Android device or in Safari** (only ffprobe and Chromium). Treat mobile playback as unverified.

## 5. What could not be measured here

| Question | Why not | How to answer it |
| --- | --- | --- |
| Is the speaker recognisable? | Needs listeners who know/compare voices | `listening-protocol.md` |
| Does it sound natural / pleasant? | Subjective | same |
| Is emotion preserved? Are accents preserved? | Needs native/accented speakers and raters | same, with a deliberately varied speaker set |
| Is Melodic "musical enough"? | Subjective | same (the `musical` rating) |
| Word intelligibility in languages other than English | No multilingual recogniser available | transcription task in the protocol, with native listeners |
| Real-device playback | No devices | manual matrix: iOS Safari/Chrome, Android Chrome, low-end Android, Bluetooth earbuds |
| Failure rate at scale / adversarial uploads | Single machine, small corpus | load test + fuzzing before any public deployment |

## 6. Cost and scaling (derived from measurements, not quotes)

RTF ≈ 0.07 means one processing worker handled roughly 14 s of audio per wall-clock second on this 2-vCPU
container. For a 30 s message, trying three styles takes about 6 s of wall-clock time in total (measured
RTF includes analysis, which the real flow does only once). I have **not** verified any cloud price, so no
dollar figure is given: cost per message ≈ worker-seconds ÷ 3600 × your provider's hourly price for the
instance. This engine needs no GPU and no per-minute third-party API. Compare with the only commercial speech
APIs found (research.md): ElevenLabs Voice Changer/Isolator list at $0.12/min, and the voice changer
converts to a *different* voice, which VEYA must not do by default.

## 7. Known limitations and honest risks

1. **No human validation.** Everything above is a proxy.
2. PSOLA limits: works best on clean speech, one speaker. Breathy/whispered, creaky voice, heavy
   noise, music in the background and overlapping speakers degrade pitch tracking; the engine would still
   process them (the hostile-noise clips ran, with drift ≤ 5.8 dB) but quality there is **unmeasured**.
3. Tonal languages (Mandarin, Vietnamese, Yoruba, …): pitch carries meaning. Snapping pitch to a scale can alter
   lexical tone. Only tested for crashes and STOI on synthetic Mandarin; **real tonal-language intelligibility
   is a launch blocker until native listeners test it**. Consider limiting or disabling Melodic for
   tonal languages.
4. The quality-guard limit is a safety net, not a calibrated perceptual threshold.
5. Rhythmic detects syllables by energy peaks; fast, whispered or very slow speech may yield too few
   syllables, in which case it does no timing change and says so (`timing_applied: false`).
6. Prototype service has no authentication and binds to localhost. **Do not expose it to the internet as is.**
7. Licensing of evaluation-only tools (eSpeak NG, Parselmouth) is GPL; they are not part of the shipped engine.

## 8. Recommendation

1. Run the listening test (protocol provided) with ≥ 8 consenting speakers across at least 3 languages
   including one tonal language, ≥ 8 listeners. Decide go / tune / stop **before** building product
   features on top of musical voice.
2. If Melodic reads as "barely different", raise the default intensity or the shift cap and re-test; if
   Harmonized hurts clarity, ship it behind the opt-in pad/harmony sliders only.
3. Only then invest in: authenticated upload, object storage, a job queue, quotas, and the real-device matrix.
4. Keep real-time musical transformation out of scope until recorded messages prove the value.

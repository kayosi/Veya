# Musical voice: technology research

Every fact is labelled. **VERIFIED** = read from the project's own licence/pricing/source page during this
build (November 2026). **UNVERIFIED** = from memory or secondary knowledge, not checked; do not rely on it
(for licences or prices, check the primary source before any decision). Prices change; re-check.
Nothing here is a statement about capabilities of any third-party API beyond what its own page says.

## What the engine uses

| Component | Role | Licence | Status |
| --- | --- | --- | --- |
| WORLD vocoder via `pyworld` (DIO, StoneMask, CheapTrick) | F0 tracking, spectral-envelope analysis for drift metric | Modified BSD | VERIFIED |
| TD-PSOLA | Pitch/time modification keeping formants | Own numpy implementation (original code) | n/a |
| Own synthesis (drums, pad, reverb) | Backing material | Original code; **no samples used**, so no sample licensing | n/a |
| FFmpeg (`libmp3lame`, `aac`) | Decode any browser format, encode MP3/AAC | FFmpeg is LGPL/GPL depending on build; MP3/AAC patent position varies by region | UNVERIFIED: check your FFmpeg build's licence and codec-patent position before distribution |
| numpy / scipy / FastAPI | Maths, filters, HTTP | Permissive (BSD/MIT) | UNVERIFIED (well known, not re-read) |

## Evaluation-only tools (never shipped)

| Tool | Use | Licence | Status |
| --- | --- | --- | --- |
| pystoi | STOI intelligibility proxy | MIT (package metadata) | VERIFIED |
| PocketSphinx | Weak English ASR tripwire | BSD-style (CMU licence file read) | VERIFIED |
| eSpeak NG via `espeakng-loader` | Synthetic multilingual test speech | GPLv3 | UNVERIFIED (not re-read); evaluation only, which keeps it out of the shipped code |
| Praat-Parselmouth | Candidate pitch baseline | GPLv3+ | VERIFIED. Strong copyleft: would force the engine open under GPL if linked, so rejected for shipping |

## Considered and not adopted

| Option | Why not | Status of the facts |
| --- | --- | --- |
| Pedalboard (Spotify) pitch shift/effects | GPLv3 | Licence VERIFIED |
| Rubber Band time-stretch/pitch library | GPL or paid commercial licence; no royalties but GPL is incompatible with iOS/macOS App Store distribution | VERIFIED |
| Signalsmith Stretch | Not evaluated | Licence UNVERIFIED |
| librosa, CREPE, Basic Pitch (pitch/note tracking) | Not evaluated; WORLD already gave adequate pitch tracks | Licences and quality UNVERIFIED |
| ElevenLabs Voice Changer / Voice Isolator | Voice Changer converts speech to a *different* voice, the opposite of keeping the speaker's identity; sends audio to a third party | List price $0.12/min VERIFIED; fitness judgement is ours |
| Auphonic (loudness/mastering API) | Possible later for mastering; sends audio to a third party; not needed now | Free tier 2 h/month with API access VERIFIED |
| Neural singing-voice / voice-conversion models (RVC-style, DDSP-style, etc.) | Not evaluated. They tend to re-synthesise or convert the voice, which raises identity-drift and cloning/impersonation risk (project rule: no cloning by default); GPU cost | Not assessed; no claim made |
| Speech/music source separation | Not needed (input is a single voice); would matter only for background-music recordings | Not evaluated |

## Why a classical DSP approach first

* Keeps the person's *own* voice: PSOLA moves pitch without moving formants, so vowels and the vocal-tract
  character stay put. Consonants (unvoiced frames) are copied untouched, which protects intelligibility.
* No voice model, no cloning surface, no GPU, no per-minute API cost, audio never leaves the machine.
* Cost: it is *less* musical than neural approaches. The prototype is a gentle "sung speech", not a produced
  vocal. If listening tests show that is not enough, a neural stage is the next thing to evaluate **together
  with** consent and anti-impersonation safeguards.

## Multilingual limits

* Pitch-tracking works on any language, but **tonal languages** use pitch for word meaning; scale snapping can
  change tone. Unverified with real speakers: treat as a launch blocker (see assessment §7).
* Syllable detection is energy-based, so it is language-agnostic but cannot tell stress or tone, and
  languages with very different rhythm (mora-timed, e.g. Japanese) may fit a beat grid differently.
* Automatic intelligibility measurement was English-only (PocketSphinx). STOI is language-independent
  but not a transcription test.

## Open questions this research could not close

Licence terms of Signalsmith Stretch, librosa, Basic Pitch and CREPE; any cloud compute price; the legal
position of MP3/AAC encoding in each launch region; quality of neural alternatives.

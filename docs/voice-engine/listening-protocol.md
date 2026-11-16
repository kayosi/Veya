# Human listening test protocol

Purpose: answer the questions no automatic metric can: **Are the words clear? Is it still the same person?
Does it sound natural? Is emotion and accent kept? Is it actually musical?** Do not call the engine
"validated" until this has been run. Do not skip the consent step.

## 1. Consent (before any recording is made)
Each speaker must give informed, written, revocable consent that states: what is recorded; that it will be
processed locally and played to named listeners; that it will not be shared outside the study, trained on or
published; how long it is kept (suggest ≤ 30 days after the study); that they can withdraw and have it deleted
at any time. No minors without guardian consent. Collect no names with the audio: use a code (`spk01`).
Avoid asking for sensitive speech content: a neutral read sentence plus 20 s of free speech is enough.

## 2. Speakers and material
* ≥ 8 speakers; mix of voices (lower/higher), genders, ages, accents, **≥ 3 languages including one tonal language**
  (e.g. Mandarin, Yoruba, Vietnamese) and, if relevant, your launch-market languages (e.g. Swahili).
* Each speaker: one read sentence (3–8 s) and 15–30 s of free, expressive speech (including a laugh or an emotional line
  if they are comfortable). Record on a phone in a quiet room, plus one noisy/cheap-microphone sample.

## 3. Build the pack
```bash
cd services/voice-engine
.venv/bin/python eval/make_listening_pack.py ./consented ./pack --intensity 0.5
```
Produces randomly named MP3 trials (natural, melodic, rhythmic, harmonized per recording), a blank
`ratings_TEMPLATE.csv`, `SCALES.txt`, and `ANSWER_KEY_do_not_share_with_listeners.json`. Repeat with
`--intensity 1.0` to test the strong end. Natural is included on purpose as the control: if people rate
Natural lower than expected, the rating scale is being used badly.

## 4. Listeners
≥ 8, with **native speakers for each language tested** (essential for tonal languages and accent judgements),
plus some who also know the speaker (identity judgement). Headphones, quiet room, any device including the
phones real users have. Each listener rates trials in the shuffled order of the CSV; they must not see the key.
Ask them to **first type what they heard** (transcription) and then fill the 1–5 scales in `SCALES.txt`.

## 5. Analysis
1. Join ratings with the key. Per mode: mean and spread of each scale.
2. **Intelligibility:** word error of the listeners' transcripts vs the true text, per mode vs Natural.
3. **Identity:** a separate forced-choice task is better than a scale: play a processed clip plus clips of
   3 other speakers; can the listener pick the right person? Report accuracy per mode (chance = 25 %).
4. Always report per language; do not average away a tonal-language failure.

## 6. Suggested go / no-go thresholds (decide *before* looking at results; adjust deliberately)
* Intelligibility: processed word accuracy within 3 points of Natural for every language. Any language that
  fails → disable that mode for it.
* Identity: forced-choice accuracy ≥ 85 % (and not far below Natural).
* Naturalness and expressiveness: median ≥ 3.5 / 5.
* Musical: median ≥ 3 / 5 at the default intensity. If lower, the default is too subtle (the objective data
  already suggests this, see the assessment §4.4).
* Any recurring complaint ("robotic", "sounds like someone else", "words missing") outweighs the averages.

## 7. After the test
Delete the recordings and trials as promised in the consent. Keep only the anonymised ratings and a written
summary. Record outcome and decisions in `docs/adr/`.

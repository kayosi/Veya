# VEYA Musical Voice Engine (prototype)

A person records ordinary speech and can optionally turn it into expressive musical audio that is still their
own voice. It is not a filter, a karaoke tool or an audio editor.

**Read first:** [technical assessment](technical-assessment.md) (what was measured and what was not).
Also: [research](research.md) · [privacy](privacy.md) · [listening-test protocol](listening-protocol.md) ·
[ADR 0010](../adr/0010-musical-voice-engine.md).

## Modes
| Mode | What it does |
| --- | --- |
| Natural | Unchanged, bit-identical. The default and the control. |
| Melodic | Intonation eases onto a musical scale (Bright = major pentatonic, Warm = minor), shifts capped, consonants untouched. |
| Rhythmic | Syllables settle toward a detected beat (bounded timing change) with an optional ducked drum bed. |
| Harmonized | Melodic lead plus two soft backing voices of the speaker's own voice; optional pad (off by default). |

Each (except Natural) has a "How musical?" intensity. The UI also compares original vs processed at the same
position and loudness, lets you reject, and keeps only what you save.

## Run it
```bash
pnpm voice:setup      # once: Python venv + deps (needs Python >= 3.11 and ffmpeg)
pnpm voice:dev        # engine on http://localhost:4100
pnpm dev              # web on http://localhost:3000, open /voice
pnpm voice:test       # 44 tests
pnpm voice:eval       # objective evaluation -> services/voice-engine/eval/out/
```
CLI without the web app: `veya-voice modes`, `veya-voice process in.wav --mode melodic --intensity 0.6 -o out.mp3`.

## API (localhost, no auth)
`GET /health` · `GET /v1/stats` · `GET /v1/modes` · `POST /v1/recordings` (multipart `file`) ·
`GET /v1/recordings/{id}/audio.{mp3|m4a|wav}` · `POST /v1/recordings/{id}/process` `{mode, params}` ·
`GET /v1/recordings/{id}/results/{rid}/audio.{fmt}` · `POST …/reject` · `POST …/save` · `DELETE /v1/recordings/{id}` ·
`GET /v1/saved` · `GET|DELETE /v1/saved/{id}`.
Errors are `{error:{code,message}}` with codes `INVALID_AUDIO`, `AUDIO_TOO_SHORT`, `AUDIO_TOO_LONG`,
`NO_SPEECH_DETECTED`, `UNKNOWN_MODE`, `NOT_FOUND`, `BUSY`. Limits: 0.8–60 s, 12 MB.

## Configuration
`VOICE_ENGINE_HOST/PORT/DATA_DIR/TTL_MINUTES/CONCURRENCY/MAX_QUEUE/JOB_TIMEOUT_S`, `WEB_ORIGIN`,
`NEXT_PUBLIC_VOICE_ENGINE_URL` (see `.env.example`).

## Layout
`services/voice-engine/src/veya_voice/` — `analysis`, `psola`, `music`, `synth`, `mastering`, `metrics`,
`pipeline`, `store`, `server`, `transforms/`. `eval/` — `corpus.py`, `run_eval.py`,
`harmonized_ablation.py`, `make_listening_pack.py`. `tests/` — 44 tests including regressions for defects the evaluation found.

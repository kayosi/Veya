"""Build a blind listening-test pack from CONSENTED recordings.

    python eval/make_listening_pack.py ./consented_recordings ./listening_pack [--intensity 0.5]

For every recording and every musical mode it writes a processed file, then creates trial files whose names
carry no hint of the condition (random IDs) and a CSV the listener fills in. The answer key is written to
a separate file that listeners must not see. See docs/voice-engine/listening-protocol.md for the full
procedure, consent requirements and how to read the results.

Nothing here uploads anything: files stay on the machine running the script.
"""
from __future__ import annotations

import argparse
import csv
import json
import random
import secrets
import sys
import warnings
from pathlib import Path

warnings.filterwarnings("ignore")
from veya_voice import audio_io, pipeline  # noqa: E402

MODES = ("natural", "melodic", "rhythmic", "harmonized")
SCALES = {
    "words_clear": "I could understand every word (1 = not at all … 5 = perfectly)",
    "sounds_like_speaker": "It still sounds like the same person (1 = a different person … 5 = clearly them)",
    "natural": "It sounds natural / pleasant, not robotic (1 = robotic/unpleasant … 5 = natural)",
    "expressive": "It keeps the emotion of how it was said (1 = flat/lost … 5 = fully kept)",
    "musical": "It sounds musical (1 = not at all … 5 = clearly musical)",
}
EXTS = {".wav", ".mp3", ".m4a", ".ogg", ".webm", ".flac", ".aac"}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("src", type=Path)
    ap.add_argument("dst", type=Path)
    ap.add_argument("--intensity", type=float, default=0.5)
    ap.add_argument("--seed", type=int, default=None)
    args = ap.parse_args()
    rnd = random.Random(args.seed)
    files = sorted(p for p in args.src.iterdir() if p.suffix.lower() in EXTS)
    if not files:
        sys.exit(f"No audio files found in {args.src}")
    audio_dir = args.dst / "trials"
    audio_dir.mkdir(parents=True, exist_ok=True)
    key: list[dict] = []
    for f in files:
        speaker = f.stem
        try:
            prep = pipeline.prepare(audio_io.decode(f.read_bytes()))
        except Exception as e:  # noqa: BLE001
            print(f"skipped {f.name}: {e}")
            continue
        for mode in MODES:
            res = pipeline.process(prep, mode, {"intensity": args.intensity})
            tid = secrets.token_hex(4)
            (audio_dir / f"{tid}.mp3").write_bytes(audio_io.encode(res.audio, "mp3"))
            key.append({"trial": tid, "recording": speaker, "mode": mode, "intensity": args.intensity,
                        "softened": res.metrics.get("guard", {}).get("softened", False),
                        "timbre_drift_db": res.metrics.get("timbre_drift_db")})
    order = key[:]
    rnd.shuffle(order)
    with (args.dst / "ratings_TEMPLATE.csv").open("w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["listener_id", "trial", *SCALES.keys(), "transcript_of_what_you_heard", "comment"])
        for t in order:
            w.writerow(["", t["trial"], *[""] * len(SCALES), "", ""])
    (args.dst / "ANSWER_KEY_do_not_share_with_listeners.json").write_text(json.dumps(key, indent=1))
    (args.dst / "SCALES.txt").write_text("\n".join(f"{k}: {v}" for k, v in SCALES.items()) + "\n")
    print(f"{len(key)} trials from {len(files)} recordings -> {args.dst}")


if __name__ == "__main__":
    main()

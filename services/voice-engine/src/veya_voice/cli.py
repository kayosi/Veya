"""Command-line access: `veya-voice process in.wav --mode melodic --intensity 0.6 -o out.wav`."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .audio_io import decode, encode
from .errors import VoiceError
from .pipeline import prepare, process
from .transforms import all_transforms


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="veya-voice")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("modes", help="list available sound styles and their controls")
    pr = sub.add_parser("process", help="transform a recording")
    pr.add_argument("input")
    pr.add_argument("--mode", default="melodic", choices=[t.id for t in all_transforms()])
    pr.add_argument("--intensity", type=float, default=0.5)
    pr.add_argument("--feel", choices=["bright", "warm"], default="bright")
    pr.add_argument("--no-guard", action="store_true", help="disable the automatic quality guard")
    pr.add_argument("-o", "--output", required=True)
    args = p.parse_args(argv)
    if args.cmd == "modes":
        print(json.dumps([t.describe() for t in all_transforms()], indent=2))
        return 0
    try:
        audio = decode(Path(args.input).read_bytes())
        prep = prepare(audio)
        res = process(prep, args.mode, {"intensity": args.intensity, "feel": args.feel}, guard=not args.no_guard)
    except VoiceError as e:
        print(f"error: {e.message}", file=sys.stderr)
        return 2
    out = Path(args.output)
    fmt = out.suffix.lstrip(".") or "wav"
    out.write_bytes(encode(res.audio, fmt))
    print(json.dumps(res.metrics, indent=2))
    return 0


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())

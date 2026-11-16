"""Which part of the HARMONIZED mix costs intelligibility?  python eval/harmonized_ablation.py

Metric: STOI (short-time objective intelligibility, pystoi, MIT) between the original recording and the
processed mix. Language-independent, needs no ASR. HARMONIZED does not change timing, so the signals stay
aligned. STOI was designed for noisy/enhanced speech, not music, so treat it as a relative proxy for
"does the mix smear or mask the words", never an absolute intelligibility score.
"""
from __future__ import annotations

import sys
import warnings
from pathlib import Path

import numpy as np
from pystoi import stoi

sys.path.insert(0, str(Path(__file__).resolve().parent))
import corpus  # noqa: E402
from veya_voice import audio_io, pipeline  # noqa: E402
from veya_voice.transforms import harmonized as H  # noqa: E402

warnings.filterwarnings("ignore")

CONFIGS = {
    "melodic lead only (reference)": dict(backing_scale=None),
    "current design": {},
    "no pad": dict(pad=False),
    "no reverb": dict(reverb=0.0),
    "no pad, no reverb": dict(pad=False, reverb=0.0),
    "backing -6 dB quieter": dict(backing_shift=-6.0),
    "backing -12 dB quieter": dict(backing_shift=-12.0),
    "no delay (backing in sync)": dict(delays=(0.0, 0.0)),
    "no pad/reverb, backing -6": dict(pad=False, reverb=0.0, backing_shift=-6.0),
}


def run(prep, cfg):
    orig = (H.BACKING, H.REVERB_WET_BASE, H.REVERB_WET_PER_INTENSITY)
    try:
        b = H.BACKING
        if "backing_shift" in cfg:
            b = tuple((st, d, g + cfg["backing_shift"]) for st, d, g in b)
        if "delays" in cfg:
            b = tuple((st, dl, g) for (st, _, g), dl in zip(b, cfg["delays"]))
        if cfg.get("backing_scale", 1) is None:
            b = tuple((st, d, -80.0) for st, d, _ in b)
        H.BACKING = b
        if "reverb" in cfg:
            H.REVERB_WET_BASE, H.REVERB_WET_PER_INTENSITY = cfg["reverb"], 0.0
        r = pipeline.process(prep, "harmonized", {"intensity": 0.6, "pad": cfg.get("pad", True)}, guard=False)
        return r.audio
    finally:
        H.BACKING, H.REVERB_WET_BASE, H.REVERB_WET_PER_INTENSITY = orig


def main() -> None:
    items = {k: v for k, v in corpus.build().items() if v["kind"] in ("real", "tts") and v["bytes"]}
    preps = {k: pipeline.prepare(audio_io.decode(v["bytes"])) for k, v in items.items()}
    print(f"{'config':34s} {'mean STOI':>9s}  {'min':>6s}  real-clip")
    for name, cfg in CONFIGS.items():
        vals, real = [], None
        for k, p in preps.items():
            out = run(p, cfg)
            n = min(len(out.samples), len(p.audio.samples))
            v = float(stoi(p.audio.samples[:n].astype(np.float64), out.samples[:n].astype(np.float64), p.audio.sr, extended=False))
            vals.append(v)
            if k == "real_en_goforward":
                real = v
        print(f"{name:34s} {np.mean(vals):9.3f}  {np.min(vals):6.3f}  {real:.3f}")


if __name__ == "__main__":
    main()

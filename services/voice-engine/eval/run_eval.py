"""Objective evaluation of the VEYA voice engine.

    python eval/run_eval.py [--quick] [--out eval/out]

Measures, per (clip, mode, intensity): processing time / real-time factor, failure behaviour,
timbre drift (mel-cepstral distortion), how closely output pitch sits on the musical scale, duration change,
clipping, delivery-codec sanity, and (English clips only) ASR word agreement with the original.

What this CANNOT tell you (needs people, see docs/voice-engine/listening-protocol.md):
voice identity, naturalness, emotional expression, accent preservation, real-device playback.
A passing number here means "no measurable damage on this proxy", never "sounds good".
"""

from __future__ import annotations

import argparse
import json
import statistics
import subprocess
import sys
import time
import warnings
from pathlib import Path

import numpy as np
import pyworld as pw
from pystoi import stoi
from scipy.signal import resample_poly

sys.path.insert(0, str(Path(__file__).resolve().parent))
import corpus  # noqa: E402

from veya_voice import audio_io, metrics, music, pipeline  # noqa: E402
from veya_voice.analysis import F0_CEIL, F0_FLOOR, HOP_S  # noqa: E402
from veya_voice.errors import VoiceError  # noqa: E402

warnings.filterwarnings("ignore")
MODES = ("melodic", "rhythmic", "harmonized")
INTENSITIES = (0.3, 0.6, 1.0)


# ---------- ASR proxy (English only, weak, relative use only) ----------
def _to16k(samples: np.ndarray, sr: int) -> bytes:
    from math import gcd

    g = gcd(16000, sr)
    y = resample_poly(samples.astype(np.float64), 16000 // g, sr // g)
    return (np.clip(y, -1, 1) * 32767).astype("<i2").tobytes()


def asr(samples: np.ndarray, sr: int) -> str:
    from pocketsphinx import Decoder

    d = Decoder(loglevel="FATAL")
    d.start_utt()
    d.process_raw(_to16k(samples, sr), False, True)
    d.end_utt()
    return d.hyp().hypstr if d.hyp() else ""


def wer(ref: str, hyp: str) -> float:
    r, h = ref.lower().split(), hyp.lower().split()
    if not r:
        return 0.0 if not h else 1.0
    d = np.zeros((len(r) + 1, len(h) + 1), dtype=int)
    d[:, 0] = np.arange(len(r) + 1)
    d[0, :] = np.arange(len(h) + 1)
    for i in range(1, len(r) + 1):
        for j in range(1, len(h) + 1):
            d[i, j] = min(d[i - 1, j] + 1, d[i, j - 1] + 1, d[i - 1, j - 1] + (r[i - 1] != h[j - 1]))
    return float(d[-1, -1] / len(r))


# ---------- signal measurements ----------
def f0_of(x: np.ndarray, sr: int) -> np.ndarray:
    x = x.astype(np.float64)
    f0, t = pw.dio(x, sr, f0_floor=F0_FLOOR, f0_ceil=F0_CEIL, frame_period=HOP_S * 1000.0, speed=2)
    return pw.stonemask(x, f0, t, sr)


def scale_error_cents(f0: np.ndarray, tonic: float, feel: str = "bright") -> float:
    v = f0[f0 > 0]
    if v.size < 5:
        return float("nan")
    m = music.hz_to_midi(v)
    notes = music.scale_midi_notes(tonic, feel)
    return float(np.median(np.min(np.abs(m[:, None] - notes[None, :]), axis=1)) * 100)


def codec_check(audio: audio_io.Audio) -> dict:
    out = {}
    for fmt in ("mp3", "m4a"):
        blob = audio_io.encode(audio, fmt)
        tmp = Path(f"/tmp/_veya_eval.{fmt}")
        tmp.write_bytes(blob)
        pr = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels:format=duration",
             "-of", "json", str(tmp)], capture_output=True, text=True)
        info = json.loads(pr.stdout or "{}")
        dur = float(info.get("format", {}).get("duration", 0))
        out[fmt] = {
            "bytes": len(blob),
            "kbps": round(len(blob) * 8 / max(audio.seconds, 1e-9) / 1000, 1),
            "duration_ok": abs(dur - audio.seconds) < 0.15,
            "codec": (info.get("streams") or [{}])[0].get("codec_name"),
        }
        if fmt == "m4a":  # +faststart: moov atom must precede mdat so mobile browsers can start at once
            head = blob[:4096]
            out[fmt]["faststart"] = head.find(b"moov") != -1 and (head.find(b"mdat") == -1 or head.find(b"moov") < head.find(b"mdat"))
    return out


# ---------- the evaluation ----------
def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true", help="fewer intensities, skip the 55 s clip")
    ap.add_argument("--out", default=str(Path(__file__).parent / "out"))
    args = ap.parse_args()
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    intens = (0.6,) if args.quick else INTENSITIES

    items = corpus.build()
    rows: list[dict] = []
    failures: list[dict] = []
    intake: list[dict] = []

    for name, it in items.items():
        if not it["bytes"]:
            intake.append({"clip": name, "result": "skipped", "note": it["text"]})
            continue
        if args.quick and name == "fuzz_long_55s":
            continue
        # ---- intake behaviour (decode + prepare) ----
        t0 = time.perf_counter()
        try:
            audio = audio_io.decode(it["bytes"])
            prep = pipeline.prepare(audio)
            res = "accepted"
        except VoiceError as e:
            res, prep, audio = f"rejected:{e.code}", None, None
        except Exception as e:  # noqa: BLE001
            res, prep, audio = f"CRASH:{type(e).__name__}", None, None
        intake.append({"clip": name, "kind": it["kind"], "expect": it["expect"], "result": res,
                       "intake_ms": round((time.perf_counter() - t0) * 1000)})
        if prep is None:
            continue

        ref_text = it.get("text")
        orig_hyp = asr(audio.samples, audio.sr) if it["lang"] == "en" and it["kind"] in ("real", "tts") else None
        base_err = scale_error_cents(prep.analysis.f0, prep.analysis.tonic_midi)

        for mode in MODES:
            for s in intens:
                try:
                    r = pipeline.process(prep, mode, {"intensity": s})
                except Exception as e:  # noqa: BLE001
                    failures.append({"clip": name, "mode": mode, "intensity": s, "error": f"{type(e).__name__}: {e}"})
                    continue
                m = r.metrics
                row = {
                    "clip": name, "kind": it["kind"], "lang": it["lang"], "mode": mode, "intensity": s,
                    "audio_s": round(audio.seconds, 2),
                    "total_ms": round(m["processing_ms"] + m["analysis_ms"]),
                    "rtf": m["realtime_factor"],
                    "drift_db": m["timbre_drift_db"],
                    "softened": m["guard"]["softened"],
                    "applied_intensity": m["guard"]["applied_intensity"],
                    "duration_change_pct": m["duration_change_pct"],
                    "peak_dbfs": m["peak_dbfs"],
                    "clipped_fraction": m["clipped_fraction"],
                }
                f0o = f0_of(r.audio.samples, r.audio.sr)
                row["scale_err_cents_in"] = round(base_err, 1)
                row["scale_err_cents_out"] = round(scale_error_cents(f0o, prep.analysis.tonic_midi), 1)
                if orig_hyp is not None:
                    hyp = asr(r.audio.samples, r.audio.sr)
                    row["asr_hyp"] = hyp
                    row["asr_orig_hyp"] = orig_hyp
                    row["asr_agreement"] = round(1 - min(1.0, wer(orig_hyp, hyp)), 3)
                    if ref_text:
                        row["wer_vs_ref_orig"] = round(wer(ref_text, orig_hyp), 3)
                        row["wer_vs_ref_proc"] = round(wer(ref_text, hyp), 3)
                if mode != "rhythmic":  # rhythmic changes timing, so the signals no longer line up sample-for-sample
                    n = min(len(r.audio.samples), len(audio.samples))
                    row["stoi"] = round(float(stoi(audio.samples[:n].astype(np.float64), r.audio.samples[:n].astype(np.float64), audio.sr)), 3)
                rows.append(row)

        # delivery codecs on one processed output per clip
        if rows and rows[-1]["clip"] == name:
            rows[-1]["codec"] = codec_check(r.audio)

    # ---- metric sanity: does timbre drift actually respond to damage? ----
    sanity = {}
    base = items.get("tts_en_mid") or next(iter(items.values()))
    a0 = audio_io.decode(base["bytes"])
    p0 = pipeline.prepare(a0)
    sanity["identity"] = round(metrics.timbre_drift_db(a0, p0.analysis, a0), 2)
    for semis in (2, 4, 7):
        ratio = 2 ** (semis / 12)
        # naive resampling pitch shift: moves formants with pitch (the "chipmunk" failure we avoid)
        y = resample_poly(a0.samples, 1000, int(round(1000 * ratio)))
        y = np.interp(np.arange(len(a0.samples)), np.arange(len(y)), y).astype(np.float32)
        sanity[f"naive_resample_+{semis}st"] = round(metrics.timbre_drift_db(a0, p0.analysis, audio_io.Audio(y, a0.sr)), 2)

    (out_dir / "results.json").write_text(json.dumps(
        {"rows": rows, "failures": failures, "intake": intake, "metric_sanity": sanity}, indent=1, default=str))
    print(summarize(rows, failures, intake, sanity))


def _med(xs: list[float]) -> float:
    xs = [x for x in xs if x == x]
    return round(statistics.median(xs), 2) if xs else float("nan")


def summarize(rows, failures, intake, sanity) -> str:
    L: list[str] = []
    L.append("== INTAKE (hostile / unusual inputs) ==")
    for i in intake:
        L.append(f"  {i['clip']:24s} expect={i.get('expect', '-'):14s} -> {i['result']}")
    L.append(f"\n== FAILURES in processing: {len(failures)} of {len(rows) + len(failures)} runs ==")
    for f in failures:
        L.append(f"  {f}")
    L.append(f"\n== METRIC SANITY (drift dB; identity should be ~0, naive pitch shift should be high) ==\n  {sanity}")
    L.append("\n== PER MODE × INTENSITY (median over clips) ==")
    L.append("  mode        int   n   rtf   drift  soft%  scaleErr(in→out cents)  dur%   STOI(min)")
    for mode in MODES:
        for s in sorted({r["intensity"] for r in rows}):
            g = [r for r in rows if r["mode"] == mode and r["intensity"] == s and r["kind"] in ("real", "tts")]
            if not g:
                continue
            soft = 100 * sum(r["softened"] for r in g) / len(g)
            ag = [r["stoi"] for r in g if "stoi" in r]
            L.append(
                f"  {mode:11s} {s:.1f} {len(g):3d} {_med([r['rtf'] for r in g]):5.2f} {_med([r['drift_db'] for r in g]):6.2f} "
                f"{soft:5.0f}  {_med([r['scale_err_cents_in'] for r in g]):6.1f} → {_med([r['scale_err_cents_out'] for r in g]):6.1f}"
                f"        {_med([r['duration_change_pct'] for r in g]):5.1f}  {_med(ag) if ag else 'n/a'} ({min(ag) if ag else 'n/a'})")
    fz = [r for r in rows if r["kind"] == "fuzz"]
    L.append(f"\n  (table above: speech clips only. Fuzz clips: {len(fz)} runs, "
             f"guard softened {sum(r['softened'] for r in fz)}, median drift {_med([r['drift_db'] for r in fz])} dB)")
    L.append("\n== ASR word error vs reference text, English synthetic clips (pocketsphinx is weak even on the ORIGINAL; read deltas only) ==")
    for mode in MODES:
        g = [r for r in rows if r["mode"] == mode and r["kind"] == "tts" and "wer_vs_ref_proc" in r]
        if g:
            L.append(f"  {mode:11s} orig WER median {_med([r['wer_vs_ref_orig'] for r in g])}  processed {_med([r['wer_vs_ref_proc'] for r in g])}  (n={len(g)})")
    L.append("\n== REAL HUMAN CLIP (only one; ASR on 'go forward ten meters') ==")
    for r in rows:
        if r["kind"] == "real":
            L.append(f"  {r['mode']:11s} {r['intensity']:.1f} agree={r.get('asr_agreement')} hyp={r.get('asr_hyp')!r} (orig {r.get('asr_orig_hyp')!r}) drift={r['drift_db']}")
    L.append("\n== SLOWEST ==")
    for r in sorted(rows, key=lambda r: -r["rtf"])[:5]:
        L.append(f"  {r['clip']:24s} {r['mode']:11s} audio={r['audio_s']}s total={r['total_ms']}ms rtf={r['rtf']}")
    bad = [r for r in rows if r.get("codec") and not all(c["duration_ok"] for c in r["codec"].values())]
    L.append(f"\n== CODEC duration mismatches: {len(bad)}; faststart m4a: "
             f"{sum(1 for r in rows if r.get('codec', {}).get('m4a', {}).get('faststart'))}/{sum(1 for r in rows if r.get('codec'))}")
    return "\n".join(L)


if __name__ == "__main__":
    main()

"""
Objective, per-job measurements. These are PROXIES: they can detect damage, but cannot prove a result
sounds good. Human listening is still required (see docs/voice-engine/listening-protocol.md).
"""

from __future__ import annotations

import numpy as np
import pyworld as pw
from scipy import fft

from .analysis import F0_CEIL, F0_FLOOR, HOP_S, Analysis
from .audio_io import Audio
from .music import hz_to_midi

_MCD_CONST = 10.0 / np.log(10.0) * np.sqrt(2.0)
N_CEP = 24


def _cepstra(x: np.ndarray, sr: int, f0: np.ndarray, t: np.ndarray) -> np.ndarray:
    sp = pw.cheaptrick(x, f0, t, sr)
    coded = pw.code_spectral_envelope(sp, sr, N_CEP + 1)  # mel-warped log spectral envelope
    return fft.dct(coded, type=2, norm="ortho", axis=1)[:, 1:]  # drop c0 (overall gain)


NARROWBAND_HZ = 5000.0


def effective_bandwidth_hz(x: np.ndarray, sr: int, floor_db: float = -50.0) -> float:
    """Highest frequency whose long-term power is within `floor_db` of the spectral peak."""
    from scipy.signal import welch

    f, p = welch(x, sr, nperseg=2048)
    db = 10 * np.log10(p + 1e-20)
    above = np.flatnonzero(db > db.max() + floor_db)
    return float(f[above[-1]]) if above.size else float(sr / 2)


def timbre_drift_db(
    original: Audio,
    a_orig: Analysis,
    processed: Audio,
    time_in: np.ndarray | None = None,
    time_out: np.ndarray | None = None,
) -> float:
    """
    Mel-cepstral distortion (dB) between the original and processed speech on voiced frames, comparing
    each output frame with the input frame it was built from (via the time map).

    ≈0 dB: identical spectral envelope (same vowels, same vocal-tract timbre). Larger values mean the
    spectral envelope moved. A proxy for "did we damage the voice", not a measure of identity.
    """
    xo = original.samples.astype(np.float64)
    xp = processed.samples.astype(np.float64)
    sr = original.sr
    if effective_bandwidth_hz(xo, sr) < NARROWBAND_HZ:
        # Telephone-quality input has no information above ~4 kHz; comparing the noise floor up there would
        # report "drift" that is not damage. Measure both signals in the band that actually exists.
        from math import gcd

        from scipy.signal import resample_poly

        g = gcd(8000, sr)
        xo, xp, sr = resample_poly(xo, 8000 // g, sr // g), resample_poly(xp, 8000 // g, sr // g), 8000
    f0p, tp = pw.dio(xp, sr, f0_floor=F0_FLOOR, f0_ceil=F0_CEIL, frame_period=HOP_S * 1000.0, speed=2)
    f0p = pw.stonemask(xp, f0p, tp, sr)
    t_o = np.arange(len(a_orig.f0)) * HOP_S
    c_o = _cepstra(xo, sr, a_orig.f0.astype(np.float64), t_o)
    c_p = _cepstra(xp, sr, f0p, tp)
    if time_in is None or time_out is None:
        t_src = tp
    else:
        t_src = np.interp(tp, time_out, time_in)
    idx = np.clip(np.round(t_src / HOP_S).astype(int), 0, len(a_orig.f0) - 1)
    ok = (f0p > 0) & (a_orig.f0[idx] > 0)
    if ok.sum() < 5:
        return 0.0
    diff = c_p[ok] - c_o[idx[ok]]
    return float(_MCD_CONST * np.mean(np.sqrt(np.sum(diff**2, axis=1))))


def pitch_shift_stats(a: Analysis, ratio: np.ndarray) -> dict[str, float]:
    v = a.voiced
    if not v.any():
        return {"mean_abs_semitones": 0.0, "p95_abs_semitones": 0.0, "max_abs_semitones": 0.0}
    st = np.abs(12.0 * np.log2(ratio[v]))
    return {
        "mean_abs_semitones": round(float(st.mean()), 3),
        "p95_abs_semitones": round(float(np.percentile(st, 95)), 3),
        "max_abs_semitones": round(float(st.max()), 3),
    }


def signal_health(x: np.ndarray) -> dict[str, float]:
    peak = float(np.max(np.abs(x))) if len(x) else 0.0
    return {
        "peak_dbfs": round(20 * np.log10(peak + 1e-9), 2),
        "clipped_fraction": round(float(np.mean(np.abs(x) >= 0.999)), 6),
    }


def median_midi(a: Analysis) -> float:
    return float(hz_to_midi(a.median_f0))

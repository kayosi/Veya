"""
Time-domain pitch-synchronous overlap-add (TD-PSOLA).

Why PSOLA: it re-times the speaker's *own glottal cycles*, so the spectral envelope (formants, i.e. the
vowel identity and much of the timbre) stays where it was, and unvoiced sounds (s, f, t, k …) are copied
verbatim. That is what keeps words intelligible and the voice recognisable for the modest shifts
(± ~5 semitones) used here. It degrades for large shifts; the engine therefore caps them.

Original implementation (numpy only).
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

UNVOICED_PERIOD_S = 0.006


@dataclass
class Marks:
    positions: np.ndarray  # sample index of each analysis mark
    periods: np.ndarray  # local analysis period in samples


def _voiced_runs(voiced: np.ndarray) -> list[tuple[int, int]]:
    edges = np.flatnonzero(np.diff(np.concatenate([[0], voiced.astype(int), [0]])))
    return list(zip(edges[0::2], edges[1::2]))


def find_marks(x: np.ndarray, sr: int, f0: np.ndarray, hop_s: float) -> Marks:
    """Place one mark per glottal cycle in voiced speech, and fixed-spacing marks elsewhere."""
    n = len(x)
    hop = hop_s * sr
    voiced = f0 > 0
    # Polarity per voiced run: lock onto the stronger (positive or negative) waveform peaks.
    polarity = np.ones(len(f0))
    for s, e in _voiced_runs(voiced):
        seg = x[int(s * hop) : int(e * hop)]
        if len(seg) and np.sum(seg**3) < 0:
            polarity[s:e] = -1.0
    positions: list[int] = []
    periods: list[float] = []
    pos = 0.0
    while pos < n:
        k = min(int(pos / hop), len(f0) - 1)
        if f0[k] > 0:
            p = sr / f0[k]
            c = int(pos)
            lo = max(0, int(c - 0.35 * p))
            hi = min(n, int(c + 0.35 * p) + 1)
            if hi <= lo:
                m = min(c, n - 1)
            else:
                m = lo + int(np.argmax(polarity[k] * x[lo:hi]))
        else:
            p = UNVOICED_PERIOD_S * sr
            m = int(pos)
        if positions and m <= positions[-1]:
            m = positions[-1] + 1
        positions.append(m)
        periods.append(p)
        pos = m + p
    return Marks(np.array(positions, dtype=np.int64), np.array(periods, dtype=np.float64))


_WIN_CACHE: dict[int, np.ndarray] = {}


def _hann(length: int) -> np.ndarray:
    w = _WIN_CACHE.get(length)
    if w is None:
        w = np.hanning(length)
        _WIN_CACHE[length] = w
    return w


def synthesize(
    x: np.ndarray,
    sr: int,
    marks: Marks,
    f0: np.ndarray,
    hop_s: float,
    ratio: np.ndarray | None = None,
    time_in: np.ndarray | None = None,
    time_out: np.ndarray | None = None,
) -> np.ndarray:
    """
    Resynthesise `x`.

    ratio:   per-analysis-frame pitch multiplier (1 = unchanged). Applied to voiced frames only.
    time_in/time_out: monotone piecewise-linear time map (seconds, input → output); identity if omitted.
    """
    n = len(x)
    hop = hop_s * sr
    voiced = f0 > 0
    if ratio is None:
        ratio = np.ones(len(f0))
    if time_in is None or time_out is None:
        time_in = np.array([0.0, n / sr])
        time_out = np.array([0.0, n / sr])
    out_len = int(round(time_out[-1] * sr))
    max_p = int(marks.periods.max()) + 2
    pad = 2 * max_p
    out = np.zeros(out_len + 2 * pad)
    pos_arr = marks.positions
    per_arr = marks.periods
    ts = 0.0
    frame_idx = np.arange(len(f0))
    guard = 0
    while ts < out_len + pad and guard < 5_000_000:
        guard += 1
        tin = float(np.interp(ts / sr, time_out, time_in)) * sr
        j = int(np.searchsorted(pos_arr, tin))
        if j >= len(pos_arr):
            j = len(pos_arr) - 1
        elif j > 0 and (tin - pos_arr[j - 1]) < (pos_arr[j] - tin):
            j -= 1
        m = int(pos_arr[j])
        p = float(per_arr[j])
        kf = min(max(tin / hop, 0.0), len(f0) - 1)
        k0 = int(kf)
        if voiced[k0]:
            r = float(np.interp(kf, frame_idx, ratio))
        else:
            r = 1.0
        ts_step = p / max(r, 0.25)
        half = max(int(round(p)), 2)
        lo, hi = m - half, m + half + 1
        seg = np.zeros(2 * half + 1)
        a, b = max(lo, 0), min(hi, n)
        if b > a:
            seg[a - lo : b - lo] = x[a:b]
        center = int(round(ts)) + pad
        dst = center - half
        if dst >= 0 and dst + len(seg) <= len(out):
            out[dst : dst + len(seg)] += seg * _hann(len(seg)) * (ts_step / p)
        ts += ts_step
    return out[pad : pad + out_len].astype(np.float32)

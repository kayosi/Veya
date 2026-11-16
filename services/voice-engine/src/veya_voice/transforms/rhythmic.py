"""
RHYTHMIC: the person's own syllables are nudged onto a beat grid, over a soft original groove.

How it stays intelligible:
  * Timing moves are partial (never snapped fully), bounded per syllable (±90 ms at most) and each gap
    between syllables may change by at most -25% / +30%.
  * Whole-recording length may change by at most ~12%; if a plan exceeds that it is softened automatically.
  * Pitch is untouched; consonants are re-timed, never altered.
  * The groove is ducked under speech so it never masks words.
"""

from __future__ import annotations

from typing import Any

import numpy as np

from .. import psola, synth
from ..analysis import Analysis
from ..audio_io import Audio
from ..mastering import active_rms_db
from .base import INTENSITY, Context, Output, ParamSpec, Transform, register

BEAT = ParamSpec("beat", "Add a beat", "toggle", True)
MAX_SHIFT_S = 0.09
MAX_TOTAL_CHANGE = 0.12


def choose_grid(onsets: np.ndarray) -> tuple[float, float, int, float]:
    """Pick (bpm, phase_s, subdivision, cost) that best fits the speaker's own syllable rhythm."""
    iois = np.diff(onsets)
    med = float(np.median(iois)) if len(iois) else 0.2
    best = (92.0, 0.0, 4, np.inf)
    for bpm in range(70, 121):
        for sub in (2, 4):
            grid = 60.0 / bpm / sub
            if not (0.75 * med <= grid <= 1.35 * med):
                continue
            for phase in np.linspace(0.0, grid, 24, endpoint=False):
                rel = (onsets - phase) / grid
                dev = np.abs(rel - np.round(rel))  # in grid units, ≤ 0.5
                cost = float(np.mean(dev**2)) + 0.00002 * (bpm - 92) ** 2
                if cost < best[3]:
                    best = (float(bpm), float(phase), sub, cost)
    if not np.isfinite(best[3]):  # no grid matched the speaking rate: fall back to a gentle default
        bpm = 90.0
        return bpm, 0.0, 4, 1.0
    return best


def plan_timing(onsets: np.ndarray, total_s: float, strength: float, bpm: float, phase: float, sub: int):
    grid = 60.0 / bpm / sub
    targets = phase + np.round((onsets - phase) / grid) * grid
    s = float(strength)
    for _ in range(6):  # soften until the overall length change is acceptable
        shift = np.clip(s * (targets - onsets), -MAX_SHIFT_S, MAX_SHIFT_S)
        anchors = np.empty_like(onsets)
        anchors[0] = max(onsets[0] + shift[0], 0.02)
        for i in range(1, len(onsets)):
            orig_gap = onsets[i] - onsets[i - 1]
            gap = orig_gap + (shift[i] - shift[i - 1])
            anchors[i] = anchors[i - 1] + float(np.clip(gap, 0.75 * orig_gap, 1.30 * orig_gap))
        tail_shift = anchors[-1] - onsets[-1]
        if abs(tail_shift) <= MAX_TOTAL_CHANGE * total_s:
            break
        s *= 0.6
    time_in = np.concatenate([[0.0], onsets, [total_s]])
    time_out = np.concatenate([[0.0], anchors, [total_s + tail_shift]])
    time_out = np.maximum.accumulate(time_out + np.arange(len(time_out)) * 1e-6)
    return time_in, time_out


@register
class Rhythmic(Transform):
    id = "rhythmic"
    label = "Rhythmic"
    description = "Your words land on a groove: syllables settle onto a beat, with a soft drum bed."
    params = (INTENSITY, BEAT)

    def apply(self, ctx: Context, params: dict[str, Any]) -> Output:
        a: Analysis = ctx.analysis
        x = ctx.audio.samples.astype(np.float64)
        sr = ctx.audio.sr
        total = len(x) / sr
        s = params["intensity"]
        onsets = a.syllable_times
        info: dict[str, Any] = {"syllables_found": int(len(onsets))}
        time_in = time_out = None
        bpm, phase = 90.0, 0.0
        y = x
        if len(onsets) >= 4 and s > 0:
            bpm, phase, sub, cost = choose_grid(onsets)
            time_in, time_out = plan_timing(onsets, total, s, bpm, phase, sub)
            y = psola.synthesize(x, sr, ctx.marks, a.f0, a.hop_s, None, time_in, time_out).astype(np.float64)
            info.update(bpm=bpm, grid_fit_cost=round(cost, 4), timing_applied=True,
                        duration_change_pct=round(100 * (time_out[-1] - total) / total, 2))
        else:
            info.update(timing_applied=False, reason="too few syllables to find a rhythm" if len(onsets) < 4 else "intensity 0")
        lead = Audio(y.astype(np.float32), sr)
        mix = y.copy()
        if params["beat"] and s > 0:
            bed = synth.fit(synth.beat_track(len(y) / sr, sr, bpm, phase), len(y))
            bed *= synth.fit(synth.duck_envelope(y, sr), len(y))
            bed_db = active_rms_db(bed, sr)
            speech_db = active_rms_db(y, sr)
            level_db = -17.0 + 5.0 * (s - 0.5)  # bed sits ~17 dB under the voice
            gain = 10 ** ((speech_db + level_db - bed_db) / 20)
            mix = y + bed * gain
        return Output(audio=Audio(mix.astype(np.float32), sr), lead=lead, time_in=time_in, time_out=time_out, info=info)

"""
MELODIC: the speaker's own intonation is gently pulled onto a musical scale.

Design for intelligibility and identity:
  * Only voiced speech is moved; consonants are copied untouched.
  * Shifts are small (a pentatonic note is never more than ~1.5 semitones away) and hard-capped.
  * The key is chosen from the speaker's own median pitch, so their range and register stay put.
  * Original micro-intonation (the little rises that carry emphasis and emotion) is partly preserved.
  * Formants stay in place (PSOLA), so vowels and timbre are not warped.
"""

from __future__ import annotations

from typing import Any

import numpy as np
from scipy import signal

from .. import psola
from ..analysis import Analysis
from ..audio_io import Audio
from ..music import hz_to_midi, scale_midi_notes, snap_with_hysteresis
from .base import INTENSITY, Context, Output, ParamSpec, Transform, register

FEEL = ParamSpec(
    "feel", "Feel", "choice", "bright", choices=(("bright", "Bright"), ("warm", "Warm"))
)


def _smooth(m: np.ndarray, width: int) -> np.ndarray:
    if len(m) < 3:
        return m.copy()
    width = max(3, min(width | 1, len(m) | 1))
    k = np.ones(width) / width
    padded = np.pad(m, width // 2, mode="edge")
    return np.convolve(padded, k, mode="valid")[: len(m)]


def melodic_plan(a: Analysis, intensity: float, feel: str) -> tuple[np.ndarray, np.ndarray]:
    """
    Returns (shift_semitones per frame, snapped_note_midi per frame; 0 where unvoiced).
    intensity 0 → no change at all; 1 → strongest (still capped) melodic treatment.
    """
    s = float(np.clip(intensity, 0.0, 1.0))
    n = a.n_frames
    shift = np.zeros(n)
    note_track = np.zeros(n)
    if s <= 0.0 or not a.voiced.any():
        return shift, note_track
    notes = scale_midi_notes(a.tonic_midi, feel)
    cap = 1.5 + 2.5 * s  # max |shift| in semitones
    tau_frames = 24.0 - 17.0 * s  # glide time constant: 120 ms (soft) → 35 ms (tight)
    alpha = 1.0 - np.exp(-1.0 / tau_frames)
    runs = psola._voiced_runs(a.voiced)
    m_all = np.zeros(n)
    sm_all = np.zeros(n)
    for st, en in runs:
        m = hz_to_midi(a.f0[st:en])
        m_all[st:en] = m
        sm_all[st:en] = _smooth(m, 9)
    center = float(np.median(sm_all[a.voiced]))
    for st, en in runs:
        m = m_all[st:en]
        sm = sm_all[st:en]
        micro = m - sm
        if len(m) < 4:
            note_track[st:en] = notes[np.argmin(np.abs(notes - sm.mean()))]
            continue
        # A little more melodic range, applied BEFORE snapping so the notes we land on are still scale notes.
        widened = center + (sm - center) * (1.0 + 0.45 * s)
        snapped = snap_with_hysteresis(widened, notes)
        # zero-phase one-pole glide between notes (portamento)
        glide = signal.filtfilt([alpha], [1.0, -(1.0 - alpha)], snapped, padlen=min(len(snapped) - 1, 30))
        out = sm + s * (glide - sm)
        if len(m) > 40:  # sustained vowel: a hint of vibrato after the onset
            t = np.arange(len(m)) * a.hop_s
            ramp = np.clip((np.arange(len(m)) - 30) / 30.0, 0.0, 1.0)
            out = out + 0.22 * s * np.sin(2 * np.pi * 5.5 * t) * ramp
        out = out + micro * (1.0 - 0.7 * s)
        sh = np.clip(out - m, -cap, cap)
        shift[st:en] = sh
        note_track[st:en] = glide
    return shift, note_track


@register
class Melodic(Transform):
    id = "melodic"
    label = "Melodic"
    description = "Your words, gently sung: your natural intonation eases onto a musical scale."
    params = (INTENSITY, FEEL)

    def apply(self, ctx: Context, params: dict[str, Any]) -> Output:
        a = ctx.analysis
        shift, notes = melodic_plan(a, params["intensity"], params["feel"])
        ratio = 2.0 ** (shift / 12.0)
        y = psola.synthesize(
            ctx.audio.samples.astype(np.float64), ctx.audio.sr, ctx.marks, a.f0, a.hop_s, ratio
        )
        out = Audio(y, ctx.audio.sr)
        return Output(audio=out, lead=out, info={"shift_semitones": shift, "note_track": notes, "ratio": ratio})

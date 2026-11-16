"""Small, dependency-free music-theory helpers."""

from __future__ import annotations

import numpy as np

SCALES: dict[str, tuple[int, ...]] = {
    # Pentatonic scales contain no semitone clashes, so snapping speech to them rarely sounds "wrong".
    "bright": (0, 2, 4, 7, 9),  # major pentatonic
    "warm": (0, 3, 5, 7, 10),  # minor pentatonic
}


def hz_to_midi(hz: np.ndarray | float) -> np.ndarray:
    return 69.0 + 12.0 * np.log2(np.asarray(hz, dtype=np.float64) / 440.0)


def midi_to_hz(m: np.ndarray | float) -> np.ndarray:
    return 440.0 * 2.0 ** ((np.asarray(m, dtype=np.float64) - 69.0) / 12.0)


def scale_midi_notes(tonic_midi: float, feel: str, lo: float = 20.0, hi: float = 110.0) -> np.ndarray:
    """Every note of the scale (MIDI float) between lo and hi, ascending."""
    degrees = SCALES[feel]
    tonic_pc = tonic_midi % 12.0
    notes = [
        octave * 12.0 + tonic_pc + d
        for octave in range(int(lo // 12) - 1, int(hi // 12) + 2)
        for d in degrees
    ]
    arr = np.array(sorted(notes))
    return arr[(arr >= lo) & (arr <= hi)]


def snap_with_hysteresis(m: np.ndarray, notes: np.ndarray, stickiness: float = 0.62) -> np.ndarray:
    """
    Snap a pitch contour (MIDI floats) to scale notes. The held note only changes once the contour is
    clearly nearer another note (stickiness × half the gap), which stops flicker between two notes and
    gives steady "sung" plateaus instead of jitter.
    """
    out = np.empty_like(m)
    cur = int(np.argmin(np.abs(notes - m[0])))
    for i, v in enumerate(m):
        nearest = int(np.argmin(np.abs(notes - v)))
        if nearest != cur:
            gap = abs(notes[nearest] - notes[cur])
            # switch only when we've travelled past `stickiness` of the way to the other note
            if abs(v - notes[cur]) > stickiness * gap:
                cur = nearest
        out[i] = notes[cur]
    return out


def step_in_scale(note: float, notes: np.ndarray, steps: int) -> float:
    """Move `steps` scale degrees from `note` (positive = up). Clamps at the ends of `notes`."""
    idx = int(np.argmin(np.abs(notes - note)))
    idx = int(np.clip(idx + steps, 0, len(notes) - 1))
    return float(notes[idx])

"""
Light-touch loudness matching and peak safety.

NOT broadcast mastering: there is no LUFS measurement and no multiband dynamics. The goal is only that
the original and the processed version are comparable in loudness (so people judge the music, not the
volume) and that nothing clips on phone speakers.
"""

from __future__ import annotations

import numpy as np

from .analysis import frame_energy_db

PEAK_CEILING = 0.89  # ≈ -1 dBFS


def active_rms_db(x: np.ndarray, sr: int) -> float:
    """RMS (dBFS) of the louder frames only, so silences and pauses don't skew the measurement."""
    e = frame_energy_db(x, sr)
    if e.max() < -80:
        return -80.0
    active = e > (e.max() - 25.0)
    return float(10 * np.log10(np.mean(10 ** (e[active] / 10)) + 1e-12))


def match_loudness(x: np.ndarray, sr: int, reference_db: float, max_gain_db: float = 12.0) -> np.ndarray:
    gain_db = float(np.clip(reference_db - active_rms_db(x, sr), -max_gain_db, max_gain_db))
    return x * (10 ** (gain_db / 20))


def limit(x: np.ndarray) -> np.ndarray:
    """Soft-knee peak limiter: transparent below ~-6 dBFS, smoothly compresses overs to the ceiling."""
    knee = 0.5
    ax = np.abs(x)
    over = ax > knee
    y = x.copy()
    span = PEAK_CEILING - knee
    y[over] = np.sign(x[over]) * (knee + span * np.tanh((ax[over] - knee) / span))
    return y

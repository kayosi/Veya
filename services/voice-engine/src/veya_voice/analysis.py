"""Speech analysis: F0 contour, voicing, loudness envelope, syllable nuclei, tonic."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
import pyworld as pw
from scipy import signal

from .audio_io import Audio
from .errors import NoSpeechDetected
from .music import hz_to_midi

HOP_S = 0.005  # analysis frame period (5 ms)
F0_FLOOR = 65.0
F0_CEIL = 600.0


@dataclass
class Analysis:
    sr: int
    hop_s: float
    f0: np.ndarray  # Hz per frame, 0 where unvoiced
    energy_db: np.ndarray  # per frame, dBFS RMS (25 ms window)
    voiced_seconds: float
    median_f0: float
    tonic_midi: float  # nearest note to the speaker's median pitch (keeps shifts small)
    syllable_times: np.ndarray  # seconds, estimated syllable nuclei (voiced energy peaks)

    @property
    def voiced(self) -> np.ndarray:
        return self.f0 > 0

    @property
    def n_frames(self) -> int:
        return len(self.f0)


def frame_energy_db(x: np.ndarray, sr: int, hop_s: float = HOP_S, win_s: float = 0.025) -> np.ndarray:
    hop = int(round(hop_s * sr))
    win = int(round(win_s * sr))
    n_frames = 1 + len(x) // hop
    pad = np.pad(x.astype(np.float64), (win // 2, win))
    csum = np.concatenate([[0.0], np.cumsum(pad**2)])
    starts = np.arange(n_frames) * hop
    ms = (csum[starts + win] - csum[starts]) / win
    return 10.0 * np.log10(ms + 1e-12)


def _clean_f0(f0: np.ndarray, energy_db: np.ndarray) -> np.ndarray:
    f0 = f0.copy()
    n = min(len(f0), len(energy_db))
    f0, energy_db = f0[:n], energy_db[:n]
    # Frames far below the loudest speech are noise, not voice.
    f0[energy_db < (energy_db.max() - 38.0)] = 0.0
    # Octave errors: compare each voiced frame with the median of its voiced neighbours.
    voiced_idx = np.flatnonzero(f0 > 0)
    if len(voiced_idx) > 8:
        med = signal.medfilt(np.where(f0 > 0, f0, np.nan_to_num(np.median(f0[f0 > 0]))), 9)
        ratio = f0 / np.where(med > 0, med, 1.0)
        bad = (f0 > 0) & ((ratio > 1.6) | (ratio < 0.62))
        f0[bad] = 0.0
    # Remove voiced islands shorter than 4 frames (20 ms).
    v = f0 > 0
    edges = np.flatnonzero(np.diff(np.concatenate([[0], v.astype(int), [0]])))
    for s, e in zip(edges[0::2], edges[1::2]):
        if e - s < 4:
            f0[s:e] = 0.0
    # Fill unvoiced gaps ≤ 2 frames between voiced frames.
    v = f0 > 0
    idx = np.arange(n)
    if v.sum() > 1:
        interp = np.interp(idx, idx[v], f0[v])
        gaps = ~v
        edges = np.flatnonzero(np.diff(np.concatenate([[0], gaps.astype(int), [0]])))
        for s, e in zip(edges[0::2], edges[1::2]):
            if e - s <= 2 and s > 0 and e < n:
                f0[s:e] = interp[s:e]
    # Light smoothing of the voiced contour (in log domain) to remove tracker jitter.
    v = f0 > 0
    if v.sum() > 5:
        lg = np.log(np.where(v, f0, 1.0))
        sm = signal.medfilt(lg, 3)
        f0 = np.where(v, np.exp(sm), 0.0)
    return f0


def detect_syllables(energy_db: np.ndarray, voiced: np.ndarray, hop_s: float = HOP_S) -> np.ndarray:
    """Syllable nuclei ≈ peaks of the smoothed loudness envelope inside voiced regions."""
    if voiced.sum() < 4:
        return np.array([])
    win = signal.windows.hann(11)  # ~55 ms
    env = np.convolve(energy_db, win / win.sum(), mode="same")
    env = np.where(voiced, env, env.min())
    peaks, _ = signal.find_peaks(env, prominence=2.5, distance=int(0.11 / hop_s))
    peaks = peaks[voiced[peaks]]
    return peaks * hop_s


def analyze(audio: Audio, *, require_speech: bool = True) -> Analysis:
    x = audio.samples.astype(np.float64)
    sr = audio.sr
    energy = frame_energy_db(x, sr)
    if energy.max() < -55.0:
        if require_speech:
            raise NoSpeechDetected("That recording is almost silent. Try again closer to the microphone.")
    f0_raw, t = pw.dio(x, sr, f0_floor=F0_FLOOR, f0_ceil=F0_CEIL, frame_period=HOP_S * 1000.0, speed=2)
    f0_raw = pw.stonemask(x, f0_raw, t, sr)
    n = min(len(f0_raw), len(energy))
    f0 = _clean_f0(f0_raw[:n], energy[:n])
    voiced = f0 > 0
    voiced_seconds = float(voiced.sum() * HOP_S)
    if require_speech and voiced_seconds < 0.25:
        raise NoSpeechDetected(
            "We couldn't find a clear voice in that recording. Try again in a quieter place."
        )
    median_f0 = float(np.median(f0[voiced])) if voiced.any() else 150.0
    tonic = float(np.round(hz_to_midi(median_f0)))
    return Analysis(
        sr=sr,
        hop_s=HOP_S,
        f0=f0,
        energy_db=energy[:n],
        voiced_seconds=voiced_seconds,
        median_f0=median_f0,
        tonic_midi=tonic,
        syllable_times=detect_syllables(energy[:n], voiced),
    )

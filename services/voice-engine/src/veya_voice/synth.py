"""
Original synthesised accompaniment: drums, a soft chord pad, and a small reverb.
Everything here is generated from scratch by code in this repository (no samples, no third-party audio),
so there is no licensing exposure.
"""

from __future__ import annotations

import numpy as np
from scipy import signal

from .music import midi_to_hz


def fit(x: np.ndarray, n: int) -> np.ndarray:
    """Trim or zero-pad to exactly n samples (generated beds can be off by one sample from the voice)."""
    if len(x) >= n:
        return x[:n]
    return np.concatenate([x, np.zeros(n - len(x), dtype=x.dtype)])


def _env_exp(n: int, sr: int, decay_s: float) -> np.ndarray:
    return np.exp(-np.arange(n) / (decay_s * sr))


def kick(sr: int) -> np.ndarray:
    n = int(0.22 * sr)
    t = np.arange(n) / sr
    freq = 45.0 + 85.0 * np.exp(-t / 0.035)  # pitch drops from ~130 Hz to 45 Hz
    phase = 2 * np.pi * np.cumsum(freq) / sr
    return np.sin(phase) * _env_exp(n, sr, 0.09)


def snare(sr: int, rng: np.random.Generator) -> np.ndarray:
    n = int(0.16 * sr)
    t = np.arange(n) / sr
    noise = rng.standard_normal(n)
    b, a = signal.butter(2, [1200 / (sr / 2), 7000 / (sr / 2)], btype="band")
    body = np.sin(2 * np.pi * 190 * t) * _env_exp(n, sr, 0.05)
    return 0.7 * signal.lfilter(b, a, noise) * _env_exp(n, sr, 0.055) + 0.5 * body


def hat(sr: int, rng: np.random.Generator) -> np.ndarray:
    n = int(0.05 * sr)
    b, a = signal.butter(2, 6500 / (sr / 2), btype="high")
    return signal.lfilter(b, a, rng.standard_normal(n)) * _env_exp(n, sr, 0.012)


def beat_track(seconds: float, sr: int, bpm: float, phase_s: float, seed: int = 7) -> np.ndarray:
    """A simple, unobtrusive 16-step groove (kick on 1 and the 'and' of 2, snare on 2 and 4, steady hats)."""
    rng = np.random.default_rng(seed)
    out = np.zeros(int(seconds * sr) + sr)
    step = 60.0 / bpm / 4.0
    pattern = {
        "kick": {0, 6, 8, 14},
        "snare": {4, 12},
        "hat": {0, 2, 4, 6, 8, 10, 12, 14},
    }
    voices = {"kick": (kick(sr), 0.9), "snare": (snare(sr, rng), 0.55), "hat": (hat(sr, rng), 0.25)}
    k = -int(np.ceil(phase_s / step))
    while True:
        t = phase_s + k * step
        if t >= seconds:
            break
        if t >= 0:
            s = k % 16
            for name, steps in pattern.items():
                if s in steps:
                    wav, g = voices[name]
                    i = int(t * sr)
                    out[i : i + len(wav)] += wav[: len(out) - i] * g
        k += 1
    return out[: int(seconds * sr)]


def chord_pad(seconds: float, sr: int, root_midi: float, feel: str) -> np.ndarray:
    """A slow, soft triad pad below the voice. Warm = minor, bright = major."""
    third = 3 if feel == "warm" else 4
    # Keep the pad an octave or two below speech so it supports rather than masks the voice.
    base = root_midi
    while base > 55:
        base -= 12
    n = int(seconds * sr)
    t = np.arange(n) / sr
    pad = np.zeros(n)
    for interval in (0, third, 7):
        f = midi_to_hz(base + interval)
        for h, amp in ((1, 1.0), (2, 0.5), (3, 0.25), (4, 0.12)):
            detune = 1.0 + 0.0015 * (h % 2 * 2 - 1)
            pad += amp * np.sin(2 * np.pi * f * h * detune * t + h)
    swell = 0.85 + 0.15 * np.sin(2 * np.pi * 0.18 * t)  # slow breathing
    attack = np.minimum(1.0, t / 0.9) * np.minimum(1.0, (seconds - t) / 0.9)
    b, a = signal.butter(2, 2400 / (sr / 2), btype="low")
    pad = signal.lfilter(b, a, pad) * swell * attack
    return pad / (np.max(np.abs(pad)) + 1e-9)


def reverb_ir(sr: int, rt60_s: float = 0.55, seed: int = 11) -> np.ndarray:
    rng = np.random.default_rng(seed)
    n = int(rt60_s * sr)
    t = np.arange(n) / sr
    ir = rng.standard_normal(n) * np.exp(-6.9 * t / rt60_s)
    b, a = signal.butter(1, 5000 / (sr / 2), btype="low")
    ir = signal.lfilter(b, a, ir)
    ir[0] = 0.0
    return ir / (np.sqrt(np.sum(ir**2)) + 1e-9)


def add_reverb(x: np.ndarray, sr: int, wet: float = 0.12) -> np.ndarray:
    tail = signal.fftconvolve(x, reverb_ir(sr))[: len(x)]
    return x + wet * tail


def duck_envelope(speech: np.ndarray, sr: int, depth: float = 0.75, release_s: float = 0.18) -> np.ndarray:
    """Gain curve (≤1) that lowers accompaniment while the person is speaking (a sidechain duck)."""
    rect = np.abs(speech)
    b, a = signal.butter(1, 12.0 / (sr / 2))
    env = signal.filtfilt(b, a, rect)
    env = env / (np.percentile(env, 95) + 1e-9)
    env = np.clip(env, 0.0, 1.0)
    # one-pole release so the bed fades back in gently
    alpha = np.exp(-1.0 / (release_s * sr / 64))
    dec = env[::64]
    sm = np.empty_like(dec)
    acc = 0.0
    for i, v in enumerate(dec):
        acc = v if v > acc else alpha * acc + (1 - alpha) * v
        sm[i] = acc
    full = np.interp(np.arange(len(env)), np.arange(len(dec)) * 64, sm)
    return 1.0 - depth * full

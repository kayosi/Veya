import warnings

import numpy as np
import pytest
from scipy import signal

warnings.filterwarnings("ignore", category=UserWarning)

from veya_voice.audio_io import Audio, encode  # noqa: E402

SR = 24_000


def _resonate(x, formants):
    for fc, bw in formants:
        r = np.exp(-np.pi * bw / SR)
        th = 2 * np.pi * fc / SR
        x = signal.lfilter([1 - r], [1, -2 * r * np.cos(th), r * r], x)
    return x


def speech_like(seconds: float = 4.0, base_f0: float = 120.0, seed: int = 3) -> np.ndarray:
    """Syllable-like test signal: voiced vowels with gliding pitch + fricative bursts + short pauses."""
    rng = np.random.default_rng(seed)
    vowels = [[(700, 90), (1200, 110), (2500, 150)], [(300, 70), (2300, 130), (3000, 170)],
              [(450, 80), (800, 100), (2600, 150)], [(550, 85), (1800, 120), (2700, 160)]]
    parts = []
    t_total = 0.0
    i = 0
    while t_total < seconds:
        d = 0.19 + 0.05 * rng.random()
        n = int(d * SR)
        t = np.arange(n) / SR
        f0 = base_f0 * (1 + 0.12 * np.sin(2 * np.pi * (0.6 + 0.2 * i) * t + i))
        phase = np.cumsum(f0 / SR)
        pulses = np.zeros(n)
        pulses[np.flatnonzero(np.diff(np.floor(phase)) > 0)] = 1.0
        v = _resonate(pulses, vowels[i % 4])
        env = np.hanning(n) ** 0.7
        v = v / (np.abs(v).max() + 1e-9) * env * 0.5
        # fricative (consonant) before the vowel
        nf = int(0.055 * SR)
        b, a = signal.butter(2, 4500 / (SR / 2), btype="high")
        fric = signal.lfilter(b, a, rng.standard_normal(nf)) * np.hanning(nf) * 0.08
        gap = np.zeros(int(0.03 * SR))
        parts += [fric, v, gap]
        t_total += d + 0.055 + 0.03
        i += 1
    x = np.concatenate(parts)[: int(seconds * SR)]
    return x.astype(np.float32)


@pytest.fixture(scope="session")
def speech() -> Audio:
    return Audio(speech_like(4.0), SR)


@pytest.fixture(scope="session")
def speech_wav(speech) -> bytes:
    return encode(speech, "wav", out_sr=SR)

import numpy as np
import pyworld as pw

from veya_voice import psola
from veya_voice.analysis import analyze
from veya_voice.audio_io import Audio
from conftest import SR, speech_like


def _median_f0(y):
    a = analyze(Audio(y.astype(np.float32), SR))
    return a.median_f0


def test_pitch_shift_is_accurate():
    x = speech_like(3.0)
    a = analyze(Audio(x, SR))
    marks = psola.find_marks(x.astype(np.float64), SR, a.f0, a.hop_s)
    for st in (-4, -2, 2, 4):
        y = psola.synthesize(x.astype(np.float64), SR, marks, a.f0, a.hop_s, np.full(len(a.f0), 2 ** (st / 12)))
        got = _median_f0(y) / a.median_f0
        assert abs(12 * np.log2(got) - st) < 0.25, (st, got)


def test_length_preserved_without_time_map():
    x = speech_like(2.0)
    a = analyze(Audio(x, SR))
    marks = psola.find_marks(x.astype(np.float64), SR, a.f0, a.hop_s)
    y = psola.synthesize(x.astype(np.float64), SR, marks, a.f0, a.hop_s)
    assert abs(len(y) - len(x)) <= 2


def test_time_map_changes_length():
    x = speech_like(2.0)
    a = analyze(Audio(x, SR))
    marks = psola.find_marks(x.astype(np.float64), SR, a.f0, a.hop_s)
    d = len(x) / SR
    y = psola.synthesize(x.astype(np.float64), SR, marks, a.f0, a.hop_s, None,
                         np.array([0, d]), np.array([0, d * 1.1]))
    assert abs(len(y) / SR - d * 1.1) < 0.01


def test_unvoiced_noise_is_preserved_when_pitch_changes():
    # A pure noise burst has no pitch; shifting "pitch" must leave its energy (essentially) alone.
    rng = np.random.default_rng(0)
    x = (0.1 * rng.standard_normal(SR)).astype(np.float64)
    f0 = np.zeros(int(1.0 / 0.005) + 1)
    marks = psola.find_marks(x, SR, f0, 0.005)
    y = psola.synthesize(x, SR, marks, f0, 0.005, np.full(len(f0), 2.0))
    assert abs(10 * np.log10(np.mean(y**2) / np.mean(x**2))) < 1.0


def test_output_is_finite_and_not_louder_than_expected():
    x = speech_like(2.0)
    a = analyze(Audio(x, SR))
    marks = psola.find_marks(x.astype(np.float64), SR, a.f0, a.hop_s)
    y = psola.synthesize(x.astype(np.float64), SR, marks, a.f0, a.hop_s, np.full(len(a.f0), 2 ** (5 / 12)))
    assert np.all(np.isfinite(y))
    assert np.abs(y).max() < 2.0 * np.abs(x).max()

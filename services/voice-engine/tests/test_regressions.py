"""Regressions for defects found by the objective evaluation (eval/run_eval.py)."""

import numpy as np
import pytest
from scipy.signal import resample_poly

from conftest import SR, speech_like
from veya_voice import metrics, music, pipeline, synth
from veya_voice.audio_io import Audio


def test_fit_trims_and_pads_to_exact_length():
    x = np.ones(10)
    assert len(synth.fit(x, 8)) == 8
    y = synth.fit(x, 13)
    assert len(y) == 13 and y[10:].sum() == 0


@pytest.mark.parametrize("mode", ["rhythmic", "harmonized"])
def test_generated_beds_one_sample_off_do_not_crash(mode, monkeypatch):
    """Swahili TTS once crashed Rhythmic: the drum bed came out one sample shorter than the voice."""
    real_beat, real_pad = synth.beat_track, synth.chord_pad
    monkeypatch.setattr(synth, "beat_track", lambda *a, **k: real_beat(*a, **k)[:-1])
    monkeypatch.setattr(synth, "chord_pad", lambda *a, **k: real_pad(*a, **k)[:-1])
    prep = pipeline.prepare(Audio(speech_like(3.0).astype(np.float32), SR))
    out = pipeline.process(prep, mode, {"intensity": 0.7, "pad": True, "beat": True})
    assert np.isfinite(out.audio.samples).all()


def _fake_analysis(tonic=48.0, seed=5):
    """A speaker wandering ±6 semitones around the tonic in 300 ms vowels: wide enough that widening matters."""
    from veya_voice.analysis import Analysis

    rng = np.random.default_rng(seed)
    midi = np.concatenate([np.full(60, tonic + rng.uniform(-6, 6)) for _ in range(12)])
    midi = midi + rng.normal(0, 0.15, midi.size)
    f0 = music.midi_to_hz(midi)
    return Analysis(SR, 0.005, f0, np.full(f0.size, -30.0), f0.size * 0.005, float(np.median(f0)), tonic, np.array([]))


def test_melodic_full_intensity_lands_on_scale():
    """Range widening used to run after snapping and pushed the snapped notes off the scale."""
    from veya_voice.transforms.melodic import melodic_plan

    a = _fake_analysis()
    shift, _ = melodic_plan(a, 1.0, "bright")
    notes = music.scale_midi_notes(a.tonic_midi, "bright")
    planned = music.hz_to_midi(a.f0) + shift
    err = np.median(np.min(np.abs(planned[:, None] - notes[None]), axis=1)) * 100
    assert err < 30, f"median distance from scale {err:.0f} cents"


def test_narrowband_input_is_not_reported_as_damage():
    """Telephone-band speech has nothing above 4 kHz; the drift metric must not count that as drift."""
    x = speech_like(4.0)
    tel = resample_poly(resample_poly(x, 1, 3), 3, 1)[: len(x)]  # 24 kHz -> 8 kHz -> 24 kHz
    audio = Audio(tel.astype(np.float32), SR)
    assert metrics.effective_bandwidth_hz(tel, SR) < metrics.NARROWBAND_HZ
    prep = pipeline.prepare(audio)
    res = pipeline.process(prep, "melodic", {"intensity": 0.6})
    assert not res.metrics["guard"]["softened"]

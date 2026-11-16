import numpy as np
import pytest

from veya_voice import pipeline
from veya_voice.errors import NoSpeechDetected, UnknownMode
from veya_voice.audio_io import Audio
from veya_voice.transforms import all_transforms, get_transform
from conftest import SR


@pytest.fixture(scope="module")
def prep(speech):
    return pipeline.prepare(speech)


def test_registry_exposes_the_four_modes_with_params():
    ids = [t.id for t in all_transforms()]
    assert ids == ["natural", "melodic", "rhythmic", "harmonized"]
    for t in all_transforms():
        d = t.describe()
        assert d["label"] and d["description"]


def test_unknown_mode_rejected():
    with pytest.raises(UnknownMode):
        get_transform("dubstep")


def test_params_are_coerced_and_clamped():
    t = get_transform("melodic")
    p = t.resolve_params({"intensity": 9, "feel": "evil"})
    assert p == {"intensity": 1.0, "feel": "bright"}


def test_natural_is_bit_identical(prep):
    r = pipeline.process(prep, "natural")
    assert np.array_equal(r.audio.samples, prep.audio.samples)


@pytest.mark.parametrize("mode", ["melodic", "rhythmic", "harmonized"])
@pytest.mark.parametrize("intensity", [0.0, 0.5, 1.0])
def test_modes_are_safe_for_every_intensity(prep, mode, intensity):
    before = prep.audio.samples.copy()
    r = pipeline.process(prep, mode, {"intensity": intensity})
    y = r.audio.samples
    assert np.array_equal(prep.audio.samples, before), "input must not be mutated"
    assert np.all(np.isfinite(y))
    assert np.abs(y).max() <= 0.9 + 1e-6, "limiter ceiling"
    assert abs(r.audio.seconds - prep.audio.seconds) / prep.audio.seconds <= 0.15
    assert r.audio.sr == SR


def test_melodic_shift_is_capped_and_zero_at_zero_intensity(prep):
    r0 = pipeline.process(prep, "melodic", {"intensity": 0.0})
    assert r0.metrics["pitch_shift"]["max_abs_semitones"] == 0.0
    r1 = pipeline.process(prep, "melodic", {"intensity": 1.0}, guard=False)
    assert r1.metrics["pitch_shift"]["max_abs_semitones"] <= 4.0 + 1e-6


def test_melodic_changes_pitch_but_keeps_timbre(prep):
    r = pipeline.process(prep, "melodic", {"intensity": 0.8}, guard=False)
    assert r.metrics["pitch_shift"]["mean_abs_semitones"] > 0.1
    assert r.metrics["timbre_drift_db"] < 6.0


def test_rhythmic_bounds_timing_change(prep):
    r = pipeline.process(prep, "rhythmic", {"intensity": 1.0}, guard=False)
    assert abs(r.metrics["duration_change_pct"]) <= 13.0


def test_guard_softens_when_quality_limit_is_exceeded(prep, monkeypatch):
    monkeypatch.setattr(pipeline, "TIMBRE_DRIFT_LIMIT_DB", 0.0001)
    r = pipeline.process(prep, "melodic", {"intensity": 1.0})
    g = r.metrics["guard"]
    assert g["softened"] is True and len(g["attempts"]) == 3
    assert g["applied_intensity"] < 1.0


def test_silence_and_noise_are_rejected():
    with pytest.raises(NoSpeechDetected):
        pipeline.prepare(Audio(np.zeros(SR * 2, dtype=np.float32), SR))
    noise = (0.05 * np.random.default_rng(1).standard_normal(SR * 2)).astype(np.float32)
    with pytest.raises(NoSpeechDetected):
        pipeline.prepare(Audio(noise, SR))

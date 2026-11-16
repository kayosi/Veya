import numpy as np

from veya_voice.music import hz_to_midi, midi_to_hz, scale_midi_notes, snap_with_hysteresis, step_in_scale


def test_hz_midi_roundtrip():
    assert abs(hz_to_midi(440.0) - 69.0) < 1e-9
    assert abs(midi_to_hz(hz_to_midi(123.4)) - 123.4) < 1e-6


def test_scale_contains_expected_degrees():
    notes = scale_midi_notes(60, "bright", 55, 75)
    assert [int(n) for n in notes] == [55, 57, 60, 62, 64, 67, 69, 72, 74]
    warm = scale_midi_notes(60, "warm", 55, 75)
    assert 63 in warm and 64 not in warm


def test_max_distance_to_pentatonic_note_is_small():
    # The guarantee behind the "small shifts" design: no pitch is more than 1.5 semitones from a note.
    notes = scale_midi_notes(57, "bright")
    probe = np.linspace(45, 70, 2000)
    dist = np.min(np.abs(probe[:, None] - notes[None, :]), axis=1)
    assert dist.max() <= 1.5 + 1e-9


def test_hysteresis_prevents_flicker():
    notes = scale_midi_notes(60, "bright", 50, 80)
    # wobble around the midpoint between 62 and 64: a plain rounder would flip constantly
    m = 63.0 + 0.15 * np.sin(np.linspace(0, 40, 400))
    out = snap_with_hysteresis(m, notes)
    changes = np.sum(np.diff(out) != 0)
    assert changes <= 1


def test_step_in_scale_and_clamping():
    notes = scale_midi_notes(60, "bright", 55, 75)
    assert step_in_scale(60, notes, 2) == 64
    assert step_in_scale(60, notes, -2) == 55
    assert step_in_scale(74, notes, 5) == notes[-1]
    assert step_in_scale(57, notes, -5) == notes[0]

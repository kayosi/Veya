"""
HARMONIZED: a gently sung lead plus two soft backing voices (diatonic third above, a lower voice below),
optional light pad and a touch of room.

Backing voices are built from the *same speaker's* syllables (PSOLA), so they sound like the person, not a
different singer. They are limited to voiced vowels so consonants are never doubled/smeared, are
low-passed and tucked ~10-18 dB under the lead, and are kept within ±6 semitones to protect timbre.
No voice cloning or voice conversion is involved.
"""

from __future__ import annotations

from typing import Any

import numpy as np
from scipy import signal

from .. import psola, synth
from ..audio_io import Audio
from ..mastering import active_rms_db
from ..music import hz_to_midi, scale_midi_notes, step_in_scale
from .base import INTENSITY, Context, Output, ParamSpec, Transform, register
from .melodic import FEEL, melodic_plan

ACCOMPANY = ParamSpec("pad", "Add a soft pad", "toggle", False)
MAX_UP, MAX_DOWN = 6.0, -6.0

# Mix design. Module-level so eval/harmonized_ablation.py can measure each part's cost to intelligibility.
# (scale steps, delay ms, level dB under the lead at full intensity)
BACKING = ((2, 19.0, -14.0), (-2, 31.0, -16.0))
BACKING_SOFTEN_DB = 8.0  # extra attenuation at intensity 0
PAD_DB_UNDER_LEAD = 24.0
REVERB_WET_BASE, REVERB_WET_PER_INTENSITY = 0.03, 0.05


def _voiced_mask(a, n_samples: int, sr: int) -> np.ndarray:
    v = np.convolve(a.voiced.astype(float), np.hanning(9) / np.hanning(9).sum(), mode="same")
    return np.interp(np.arange(n_samples) / sr, np.arange(len(v)) * a.hop_s, v)


@register
class Harmonized(Transform):
    id = "harmonized"
    label = "Harmonized"
    description = "Your voice with two soft backing voices of your own, and an optional gentle pad."
    params = (INTENSITY, FEEL, ACCOMPANY)

    def apply(self, ctx: Context, params: dict[str, Any]) -> Output:
        a = ctx.analysis
        x = ctx.audio.samples.astype(np.float64)
        sr = ctx.audio.sr
        s = params["intensity"]
        feel = params["feel"]
        # The lead is deliberately a lighter melodic treatment so the harmonies carry the "musical" part.
        lead_shift, note_track = melodic_plan(a, 0.55 * s + 0.1 if s > 0 else 0.0, feel)
        lead = psola.synthesize(x, sr, ctx.marks, a.f0, a.hop_s, 2.0 ** (lead_shift / 12.0)).astype(np.float64)
        info: dict[str, Any] = {}
        if s <= 0 or not a.voiced.any():
            out = Audio(lead.astype(np.float32), sr)
            return Output(audio=out, lead=out, info={"shift_semitones": lead_shift})
        notes = scale_midi_notes(a.tonic_midi, feel)
        voices = []
        mask = _voiced_mask(a, len(lead), sr)
        lp_b, lp_a = signal.butter(2, 5500 / (sr / 2), btype="low")
        for steps, delay_ms, base_db in BACKING:
            gain_db = base_db - BACKING_SOFTEN_DB * (1 - s)
            interval = np.zeros(a.n_frames)
            for i in np.flatnonzero(a.voiced):
                note = note_track[i] if note_track[i] > 0 else hz_to_midi(a.f0[i])
                interval[i] = step_in_scale(note, notes, steps) - note
            total = np.clip(lead_shift + interval, MAX_DOWN, MAX_UP)
            v = psola.synthesize(x, sr, ctx.marks, a.f0, a.hop_s, 2.0 ** (total / 12.0)).astype(np.float64)
            v = synth.fit(signal.lfilter(lp_b, lp_a, v), len(lead)) * mask
            d = int(delay_ms / 1000 * sr)
            v = np.concatenate([np.zeros(d), v])[: len(lead)]
            voices.append(v * 10 ** (gain_db / 20))
            info[f"voice_{'above' if steps > 0 else 'below'}_mean_abs_shift"] = round(float(np.mean(np.abs(total[a.voiced]))), 2)
        mix = lead + voices[0] + voices[1]
        if params["pad"]:
            pad = synth.fit(synth.chord_pad(len(mix) / sr, sr, a.tonic_midi, feel), len(mix))
            pad *= synth.fit(synth.duck_envelope(lead, sr, depth=0.6), len(pad))
            gain = 10 ** ((active_rms_db(lead, sr) - PAD_DB_UNDER_LEAD - active_rms_db(pad, sr)) / 20)
            mix = mix + pad * gain
        mix = synth.add_reverb(mix, sr, wet=REVERB_WET_BASE + REVERB_WET_PER_INTENSITY * s)
        return Output(audio=Audio(mix.astype(np.float32), sr), lead=Audio(lead.astype(np.float32), sr), info=info)

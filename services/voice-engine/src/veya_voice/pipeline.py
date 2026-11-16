"""End-to-end processing: analysis → transform → quality guard → loudness match → delivery formats."""

from __future__ import annotations

import time
from dataclasses import dataclass, field
from typing import Any

import numpy as np

from . import mastering, metrics, psola
from .analysis import Analysis, analyze
from .audio_io import Audio
from .transforms import Context, Output, get_transform

# Quality guard: if the spectral envelope (vowel colour / timbre) drifts further than this, the engine
# re-runs with softer settings. Evidence for the number (docs/voice-engine/technical-assessment.md): on the
# evaluation corpus our output measures 2.5-5.8 dB while naive resampling pitch-shift (the "chipmunk"
# failure) measures 27-33 dB, so 6.0 catches gross damage. It is NOT calibrated against human perception
# (no consented listening data yet) and never fired on the corpus: a safety net, not a quality dial.
TIMBRE_DRIFT_LIMIT_DB = 6.0
GUARD_STEPS = (1.0, 0.75, 0.55)  # intensity multipliers tried in order


@dataclass
class Prepared:
    """Everything derived from a recording once, then reused for every style/intensity tried."""

    audio: Audio
    analysis: Analysis
    marks: psola.Marks
    analysis_ms: float


@dataclass
class Result:
    audio: Audio
    mode: str
    params: dict[str, Any]
    metrics: dict[str, Any] = field(default_factory=dict)


def prepare(audio: Audio) -> Prepared:
    t0 = time.perf_counter()
    a = analyze(audio)
    marks = psola.find_marks(audio.samples.astype(np.float64), audio.sr, a.f0, a.hop_s)
    return Prepared(audio, a, marks, (time.perf_counter() - t0) * 1000)


def process(prep: Prepared, mode: str, raw_params: dict[str, Any] | None = None, *, guard: bool = True) -> Result:
    tf = get_transform(mode)
    params = tf.resolve_params(raw_params)
    t0 = time.perf_counter()
    ctx = Context(prep.audio, prep.analysis, prep.marks)
    sr = prep.audio.sr
    ref_db = mastering.active_rms_db(prep.audio.samples, sr)
    if not tf.guarded:
        out = tf.apply(ctx, params)
        return Result(
            audio=out.audio, mode=mode, params=params,
            metrics={"processing_ms": round((time.perf_counter() - t0) * 1000, 1), "processed": False},
        )
    attempts: list[dict[str, Any]] = []
    requested = params.get("intensity", 0.5)
    chosen: Output | None = None
    drift = 0.0
    used_params = params
    for mult in (GUARD_STEPS if guard else (1.0,)):
        trial = dict(params)
        trial["intensity"] = round(requested * mult, 3)
        out = tf.apply(ctx, trial)
        drift = metrics.timbre_drift_db(prep.audio, prep.analysis, out.lead, out.time_in, out.time_out)
        attempts.append({"intensity": trial["intensity"], "timbre_drift_db": round(drift, 2)})
        chosen, used_params = out, trial
        if drift <= TIMBRE_DRIFT_LIMIT_DB:
            break
    assert chosen is not None
    mixed = mastering.limit(mastering.match_loudness(chosen.audio.samples.astype(np.float64), sr, ref_db))
    final = Audio(mixed.astype(np.float32), sr)
    ms = (time.perf_counter() - t0) * 1000
    m: dict[str, Any] = {
        "processed": True,
        "processing_ms": round(ms, 1),
        "analysis_ms": round(prep.analysis_ms, 1),
        "audio_seconds": round(prep.audio.seconds, 2),
        "realtime_factor": round((ms + prep.analysis_ms) / 1000 / prep.audio.seconds, 3),
        "timbre_drift_db": round(drift, 2),
        "guard": {
            "limit_db": TIMBRE_DRIFT_LIMIT_DB,
            "attempts": attempts,
            "softened": used_params["intensity"] < requested - 1e-6,
            "requested_intensity": requested,
            "applied_intensity": used_params["intensity"],
        },
        "duration_change_pct": round(100 * (final.seconds - prep.audio.seconds) / prep.audio.seconds, 2),
        **metrics.signal_health(mixed),
    }
    shift = chosen.info.get("shift_semitones")
    if isinstance(shift, np.ndarray):
        m["pitch_shift"] = metrics.pitch_shift_stats(prep.analysis, 2.0 ** (shift / 12.0))
    for k, v in chosen.info.items():
        if not isinstance(v, np.ndarray):
            m.setdefault("details", {})[k] = v
    return Result(audio=final, mode=mode, params=used_params, metrics=m)

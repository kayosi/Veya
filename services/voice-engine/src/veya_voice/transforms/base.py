"""
Extension point for musical transformations.

To add a mode: subclass `Transform`, declare `id`, `label`, `description` and `params`, implement `apply`,
and decorate with `@register`. The API (`GET /v1/modes`) and the UI controls are generated from `params`,
so a new mode needs no changes elsewhere.

Rules every transform must follow (enforced by tests):
  * Never mutate the input audio.
  * Return audio with the same sample rate, finite values, and a bounded duration change.
  * Prefer small, speech-preserving changes; unvoiced consonants must survive.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Literal

import numpy as np

from ..analysis import Analysis
from ..audio_io import Audio
from ..errors import UnknownMode
from ..psola import Marks


@dataclass(frozen=True)
class ParamSpec:
    name: str
    label: str
    kind: Literal["slider", "choice", "toggle"]
    default: Any
    min: float | None = None
    max: float | None = None
    choices: tuple[tuple[str, str], ...] = ()  # (value, label)

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"name": self.name, "label": self.label, "kind": self.kind, "default": self.default}
        if self.kind == "slider":
            d.update(min=self.min, max=self.max)
        if self.kind == "choice":
            d["choices"] = [{"value": v, "label": lbl} for v, lbl in self.choices]
        return d

    def coerce(self, value: Any) -> Any:
        if value is None:
            return self.default
        if self.kind == "slider":
            return float(np.clip(float(value), self.min if self.min is not None else -np.inf,
                                 self.max if self.max is not None else np.inf))
        if self.kind == "toggle":
            return bool(value)
        if self.kind == "choice":
            allowed = {v for v, _ in self.choices}
            return value if value in allowed else self.default
        return value


@dataclass
class Context:
    audio: Audio
    analysis: Analysis
    marks: Marks


@dataclass
class Output:
    audio: Audio  # final, ready-to-deliver audio
    lead: Audio  # the processed *speech only* (used for quality measurement)
    time_in: np.ndarray | None = None  # time map from input to output, if timing changed
    time_out: np.ndarray | None = None
    info: dict[str, Any] = field(default_factory=dict)


INTENSITY = ParamSpec("intensity", "Intensity", "slider", 0.5, 0.0, 1.0)


class Transform(ABC):
    id: str
    label: str
    description: str
    params: tuple[ParamSpec, ...] = (INTENSITY,)
    # Does the UI need the guard loop (re-run with softer settings if quality drops)?
    guarded: bool = True

    @abstractmethod
    def apply(self, ctx: Context, params: dict[str, Any]) -> Output: ...

    def resolve_params(self, raw: dict[str, Any] | None) -> dict[str, Any]:
        raw = raw or {}
        return {p.name: p.coerce(raw.get(p.name)) for p in self.params}

    def describe(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "label": self.label,
            "description": self.description,
            "params": [p.to_dict() for p in self.params],
            "processed": self.guarded,
        }


_REGISTRY: dict[str, Transform] = {}


def register(cls: type[Transform]) -> type[Transform]:
    _REGISTRY[cls.id] = cls()
    return cls


def get_transform(mode: str) -> Transform:
    try:
        return _REGISTRY[mode]
    except KeyError:
        raise UnknownMode(f"Unknown sound style '{mode}'.") from None


# Presentation order in the UI. Unlisted (newly added) transforms follow, in registration order.
PRESENTATION_ORDER = ("natural", "melodic", "rhythmic", "harmonized")


def all_transforms() -> list[Transform]:
    rank = {mode: i for i, mode in enumerate(PRESENTATION_ORDER)}
    return sorted(_REGISTRY.values(), key=lambda t: rank.get(t.id, len(rank)))

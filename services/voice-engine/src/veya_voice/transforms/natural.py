from __future__ import annotations

from typing import Any

from .base import Context, Output, Transform, register


@register
class Natural(Transform):
    id = "natural"
    label = "Natural"
    description = "Your voice exactly as you recorded it."
    params = ()
    guarded = False

    def apply(self, ctx: Context, params: dict[str, Any]) -> Output:
        # Unchanged by design: no processing, no re-synthesis.
        return Output(audio=ctx.audio, lead=ctx.audio)

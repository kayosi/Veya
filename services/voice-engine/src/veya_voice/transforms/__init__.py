"""Importing this package registers every built-in transform."""

from . import harmonized, melodic, natural, rhythmic  # noqa: F401
from .base import Context, Output, ParamSpec, Transform, all_transforms, get_transform, register

__all__ = ["Context", "Output", "ParamSpec", "Transform", "all_transforms", "get_transform", "register"]

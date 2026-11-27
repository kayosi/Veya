"""
Local on-disk store for the prototype.

Privacy model (prototype):
  * Audio never leaves this machine: no third-party processor, no network calls.
  * Unsaved recordings and their results are deleted automatically after a TTL (default 60 min).
  * Anything can be deleted on request (DELETE endpoints), and deletion removes every derived file.
  * Only recordings the person explicitly *keeps* are retained, in `saved/`.
  * Logs contain ids, timings and metrics only — never audio content.
Production would replace this with object storage + per-user access control (see docs).
"""

from __future__ import annotations

import json
import re
import shutil
import time
import uuid
from pathlib import Path
from typing import Any

import numpy as np

from .audio_io import SAMPLE_RATE, Audio
from .errors import NotFound

ID_RE = re.compile(r"^[0-9a-f]{32}$")


def new_id() -> str:
    return uuid.uuid4().hex


def check_id(value: str) -> str:
    if not ID_RE.match(value):
        raise NotFound("Not found.")
    return value


class Store:
    def __init__(self, root: Path, ttl_minutes: float = 60.0):
        self.root = root
        self.ttl_s = ttl_minutes * 60.0
        (root / "recordings").mkdir(parents=True, exist_ok=True)
        (root / "saved").mkdir(parents=True, exist_ok=True)

    # ── recordings ──
    @staticmethod
    def _owned(d: Path, owner: str) -> bool:
        """Anything without an owner on record belongs to "local" (made before ownership existed)."""
        try:
            return json.loads((d / "meta.json").read_text()).get("owner", "local") == owner
        except (OSError, ValueError):
            return False

    def rec_dir(self, rec_id: str, owner: str = "local") -> Path:
        d = self.root / "recordings" / check_id(rec_id)
        # Someone else's recording answers exactly like one that does not exist.
        if not d.is_dir() or not self._owned(d, owner):
            raise NotFound("That recording is no longer available.")
        return d

    def create_recording(self, audio: Audio, meta: dict[str, Any], owner: str = "local") -> str:
        rec_id = new_id()
        d = self.root / "recordings" / rec_id
        (d / "results").mkdir(parents=True)
        np.save(d / "audio.npy", audio.samples.astype(np.float32))
        (d / "meta.json").write_text(json.dumps({**meta, "owner": owner, "created": time.time()}))
        return rec_id

    def load_audio(self, rec_id: str, owner: str = "local") -> Audio:
        d = self.rec_dir(rec_id, owner)
        return Audio(np.load(d / "audio.npy"), SAMPLE_RATE)

    def delete_recording(self, rec_id: str, owner: str = "local") -> None:
        shutil.rmtree(self.rec_dir(rec_id, owner), ignore_errors=True)

    # ── results ──
    def result_dir(self, rec_id: str, res_id: str, owner: str = "local") -> Path:
        d = self.rec_dir(rec_id, owner) / "results" / check_id(res_id)
        if not d.is_dir():
            raise NotFound("That result is no longer available.")
        return d

    def create_result(self, rec_id: str, files: dict[str, bytes], meta: dict[str, Any], owner: str = "local") -> str:
        res_id = new_id()
        d = self.rec_dir(rec_id, owner) / "results" / res_id
        d.mkdir(parents=True)
        for name, data in files.items():
            (d / name).write_bytes(data)
        (d / "meta.json").write_text(json.dumps({**meta, "created": time.time()}))
        return res_id

    def delete_result(self, rec_id: str, res_id: str, owner: str = "local") -> None:
        shutil.rmtree(self.result_dir(rec_id, res_id, owner), ignore_errors=True)

    # ── saved ──
    def save_result(self, rec_id: str, res_id: str, owner: str = "local") -> str:
        src = self.result_dir(rec_id, res_id, owner)
        saved_id = new_id()
        dst = self.root / "saved" / saved_id
        shutil.copytree(src, dst)
        meta = json.loads((dst / "meta.json").read_text())
        meta["saved_at"] = time.time()
        meta["owner"] = owner
        (dst / "meta.json").write_text(json.dumps(meta))
        return saved_id

    def saved_dir(self, saved_id: str, owner: str = "local") -> Path:
        d = self.root / "saved" / check_id(saved_id)
        if not d.is_dir() or not self._owned(d, owner):
            raise NotFound("That saved message does not exist.")
        return d

    def list_saved(self, owner: str = "local") -> list[tuple[str, dict[str, Any]]]:
        out = []
        for d in sorted((self.root / "saved").iterdir(), key=lambda p: p.stat().st_mtime, reverse=True):
            if d.is_dir() and ID_RE.match(d.name):
                meta = json.loads((d / "meta.json").read_text())
                if meta.get("owner", "local") == owner:
                    out.append((d.name, meta))
        return out

    def delete_saved(self, saved_id: str, owner: str = "local") -> None:
        shutil.rmtree(self.saved_dir(saved_id, owner), ignore_errors=True)

    # ── retention ──
    def purge_expired(self, now: float | None = None) -> int:
        """Delete unsaved recordings older than the TTL. Returns how many were removed."""
        now = now or time.time()
        removed = 0
        for d in (self.root / "recordings").iterdir():
            if d.is_dir() and now - d.stat().st_mtime > self.ttl_s:
                shutil.rmtree(d, ignore_errors=True)
                removed += 1
        return removed

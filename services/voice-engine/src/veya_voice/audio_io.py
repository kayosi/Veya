"""Decoding, validation and encoding. ffmpeg does the format work (browsers record webm/opus or mp4/aac)."""

from __future__ import annotations

import subprocess
from dataclasses import dataclass

import numpy as np

from .errors import AudioTooLong, AudioTooShort, InvalidAudio

SAMPLE_RATE = 24_000  # Internal processing rate: speech bandwidth to 12 kHz, cheap to process.
MIN_SECONDS = 0.8
MAX_SECONDS = 60.0
MAX_UPLOAD_BYTES = 12 * 1024 * 1024
DECODE_TIMEOUT_S = 30


@dataclass
class Audio:
    samples: np.ndarray  # float32, mono, [-1, 1]
    sr: int

    @property
    def seconds(self) -> float:
        return len(self.samples) / self.sr


def _run(cmd: list[str], data: bytes | None, timeout: float) -> bytes:
    try:
        p = subprocess.run(cmd, input=data, capture_output=True, timeout=timeout, check=False)
    except FileNotFoundError as e:  # pragma: no cover - environment problem
        raise RuntimeError("ffmpeg is not installed or not on PATH") from e
    except subprocess.TimeoutExpired as e:
        raise InvalidAudio("Decoding took too long; the file may be corrupt.") from e
    if p.returncode != 0:
        raise InvalidAudio("That doesn't look like a playable audio recording.")
    return p.stdout


def decode(data: bytes, *, sr: int = SAMPLE_RATE) -> Audio:
    """Any audio container → mono float32 at `sr`. Enforces size and duration limits."""
    if not data:
        raise InvalidAudio("The recording is empty.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise AudioTooLong("The recording file is too large.")
    raw = _run(
        [
            "ffmpeg", "-v", "error", "-nostdin", "-i", "pipe:0",
            "-vn", "-ac", "1", "-ar", str(sr), "-f", "f32le", "pipe:1",
        ],
        data,
        DECODE_TIMEOUT_S,
    )
    x = np.frombuffer(raw, dtype="<f4").copy()
    if not np.all(np.isfinite(x)):
        raise InvalidAudio("The recording contains invalid samples.")
    audio = Audio(x, sr)
    if audio.seconds < MIN_SECONDS:
        raise AudioTooShort(f"Recordings need to be at least {MIN_SECONDS:.1f} seconds.")
    if audio.seconds > MAX_SECONDS:
        raise AudioTooLong(f"Recordings can be at most {int(MAX_SECONDS)} seconds.")
    return audio


def encode(audio: Audio, fmt: str, *, out_sr: int = 44_100) -> bytes:
    """Encode for delivery. `mp3` plays everywhere; `m4a` (AAC-LC) is the best on Apple devices."""
    codecs = {
        "mp3": ["-c:a", "libmp3lame", "-b:a", "128k", "-f", "mp3"],
        # +faststart puts the index first so mobile browsers can start playback immediately.
        "m4a": ["-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", "-f", "ipod"],
        "wav": ["-c:a", "pcm_s16le", "-f", "wav"],
    }
    if fmt not in codecs:
        raise ValueError(f"unsupported format {fmt}")
    pcm = np.clip(audio.samples, -1.0, 1.0).astype("<f4").tobytes()
    if fmt == "m4a":
        # The mp4 muxer needs a seekable output; use a temp file instead of a pipe.
        import os
        import tempfile

        fd, path = tempfile.mkstemp(suffix=".m4a")
        os.close(fd)
        try:
            _run(
                ["ffmpeg", "-v", "error", "-nostdin", "-y", "-f", "f32le", "-ar", str(audio.sr), "-ac", "1",
                 "-i", "pipe:0", "-ar", str(out_sr), *codecs[fmt][:-2], path],
                pcm, 60,
            )
            with open(path, "rb") as fh:
                return fh.read()
        finally:
            os.unlink(path)
    return _run(
        ["ffmpeg", "-v", "error", "-nostdin", "-f", "f32le", "-ar", str(audio.sr), "-ac", "1", "-i", "pipe:0",
         "-ar", str(out_sr), *codecs[fmt], "pipe:1"],
        pcm, 60,
    )

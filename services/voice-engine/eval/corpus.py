"""Evaluation corpus builder.

What is in the corpus, and what is NOT:

* ``real_en_goforward``: one real human utterance (CMU PocketSphinx test clip, BSD-style licence).
* ``tts_*``: synthetic speech from eSpeak NG (GPLv3, used only here at evaluation time, never shipped).
  Synthetic speech has unnaturally regular pitch and no breath/room noise, so it is a smoke
  corpus for failure rates and multilingual behaviour, NOT evidence about real voices.
* ``fuzz_*``: deliberately hostile inputs (silence, noise, clipping, tiny, telephone-band…).

There are no consented recordings from real VEYA users here. See docs/voice-engine/listening-protocol.md.
"""

from __future__ import annotations

import ctypes
import io
import os
import struct
import subprocess
import wave
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
OUT = HERE / "corpus"
# Not bundled (keep the repo free of third-party audio). Get `goforward.raw` (16 kHz s16le mono) from the CMU
# PocketSphinx test data (pocketsphinx/test/data/goforward.raw, BSD-style licence) and point VEYA_REAL_CLIP at it.
# Without it the corpus still builds, just without the real-human clip.
REAL_CLIP = Path(os.environ.get("VEYA_REAL_CLIP", HERE / "real" / "goforward.raw"))

# Short, everyday sentences. Translations are plain greetings/statements; eSpeak voices are rule-based,
# so quality varies by language and none of it should be read as a statement about native speech.
SENTENCES: dict[str, tuple[str, str]] = {
    "en": ("en-us", "Hello, it is really nice to meet you. Tell me about your day and what you love to do."),
    "sw": ("sw", "Habari yako, ninafurahi sana kukutana nawe. Niambie kuhusu siku yako na unachopenda kufanya."),
    "es": ("es", "Hola, me alegra mucho conocerte. Cuéntame cómo ha sido tu día y qué te gusta hacer."),
    "fr": ("fr", "Bonjour, je suis vraiment ravi de te rencontrer. Raconte-moi ta journée et ce que tu aimes faire."),
    "zh": ("cmn", "你好，很高兴认识你。给我讲讲你今天过得怎么样，还有你喜欢做什么。"),
    "ar": ("ar", "مرحبا، يسعدني جدا أن أتعرف عليك. أخبرني عن يومك وعما تحب أن تفعله."),
    "hi": ("hi", "नमस्ते, आपसे मिलकर बहुत अच्छा लगा। मुझे अपने दिन के बारे में बताइए और आपको क्या करना पसंद है।"),
}


def _espeak(voice: str, text: str, pitch: int = 50, rng: int = 50, speed: int = 150) -> tuple[np.ndarray, int]:
    import espeakng_loader

    lib = ctypes.CDLL(espeakng_loader.get_library_path())
    chunks: list[bytes] = []
    cb_t = ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)

    def cb(wav, n, _ev):  # noqa: ANN001
        if wav and n > 0:
            chunks.append(ctypes.string_at(wav, n * 2))
        return 0

    cb_ref = cb_t(cb)
    lib.espeak_Initialize.restype = ctypes.c_int
    sr = lib.espeak_Initialize(2, 0, espeakng_loader.get_data_path().encode(), 0)
    lib.espeak_SetSynthCallback(cb_ref)
    if lib.espeak_SetVoiceByName(voice.encode()) != 0:
        raise RuntimeError(f"eSpeak voice {voice!r} unavailable")
    lib.espeak_SetParameter(1, speed, 0)  # rate
    lib.espeak_SetParameter(3, pitch, 0)
    lib.espeak_SetParameter(4, rng, 0)
    data = text.encode("utf-8")
    lib.espeak_Synth(data, len(data) + 1, 0, 1, 0, 1, None, None)
    lib.espeak_Synchronize()
    lib.espeak_Terminate()
    pcm = np.frombuffer(b"".join(chunks), dtype="<i2").astype(np.float32) / 32768.0
    return pcm, int(sr)


def _wav_bytes(x: np.ndarray, sr: int) -> bytes:
    pcm = (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm)
    return buf.getvalue()


def _ffmpeg(args: list[str], data: bytes) -> bytes:
    return subprocess.run(["ffmpeg", "-v", "error", *args], input=data, capture_output=True, check=True).stdout


def build() -> dict[str, dict]:
    """Return {name: {"bytes": container bytes, "kind": ..., "lang": ..., "text": ..., "expect": "ok"|"reject"}}."""
    items: dict[str, dict] = {}
    rng = np.random.default_rng(7)

    if REAL_CLIP.exists():
        raw = np.frombuffer(REAL_CLIP.read_bytes(), dtype="<i2").astype(np.float32) / 32768.0
        items["real_en_goforward"] = dict(
            bytes=_wav_bytes(raw, 16000), kind="real", lang="en", text="go forward ten meters", expect="ok"
        )

    for lang, (voice, text) in SENTENCES.items():
        try:
            for tag, pitch in (("mid", 50), ("low", 25), ("high", 75)):
                if lang != "en" and tag != "mid":
                    continue
                x, sr = _espeak(voice, text, pitch=pitch, rng=70)
                items[f"tts_{lang}_{tag}"] = dict(
                    bytes=_wav_bytes(x, sr), kind="tts", lang=lang, text=text if lang == "en" else None, expect="ok"
                )
        except Exception as e:  # noqa: BLE001 - missing voices are reported, not fatal
            items[f"tts_{lang}_unavailable"] = dict(bytes=b"", kind="skip", lang=lang, text=str(e), expect="skip")

    base = items.get("tts_en_mid")
    if base:
        x = np.frombuffer(base["bytes"][44:], dtype="<i2").astype(np.float32) / 32768.0
        sr = 22050
        items["fuzz_noisy_10dB"] = dict(
            bytes=_wav_bytes(x + rng.normal(0, np.sqrt(np.mean(x**2) / 10), x.size).astype(np.float32) * 1.0, sr),
            kind="fuzz", lang="en", text=None, expect="ok")
        items["fuzz_clipped"] = dict(bytes=_wav_bytes(np.clip(x * 8, -1, 1), sr), kind="fuzz", lang="en", text=None, expect="ok")
        items["fuzz_telephone_8k"] = dict(
            bytes=_ffmpeg(["-f", "wav", "-i", "pipe:0", "-ar", "8000", "-f", "wav", "pipe:1"], base["bytes"]),
            kind="fuzz", lang="en", text=None, expect="ok")
        items["fuzz_mp3_64k"] = dict(
            bytes=_ffmpeg(["-f", "wav", "-i", "pipe:0", "-b:a", "64k", "-f", "mp3", "pipe:1"], base["bytes"]),
            kind="fuzz", lang="en", text=None, expect="ok")
        items["fuzz_stereo_48k"] = dict(
            bytes=_ffmpeg(["-f", "wav", "-i", "pipe:0", "-ac", "2", "-ar", "48000", "-f", "wav", "pipe:1"], base["bytes"]),
            kind="fuzz", lang="en", text=None, expect="ok")
        items["fuzz_long_55s"] = dict(
            bytes=_wav_bytes(np.tile(x, int(55 * sr / x.size) + 1)[: 55 * sr], sr), kind="fuzz", lang="en", text=None, expect="ok")
        items["fuzz_too_long_70s"] = dict(
            bytes=_wav_bytes(np.tile(x, int(70 * sr / x.size) + 1)[: 70 * sr], sr), kind="fuzz", lang="en", text=None, expect="reject")
        items["fuzz_truncated"] = dict(bytes=base["bytes"][: len(base["bytes"]) // 2][:3001], kind="fuzz", lang="en", text=None, expect="any")
        items["fuzz_corrupt_bytes"] = dict(bytes=bytes(rng.integers(0, 256, 5000, dtype=np.uint8)), kind="fuzz", lang="en", text=None, expect="reject")

    items["fuzz_silence"] = dict(bytes=_wav_bytes(np.zeros(24000 * 3, np.float32), 24000), kind="fuzz", lang="-", text=None, expect="reject")
    items["fuzz_white_noise"] = dict(
        bytes=_wav_bytes((rng.normal(0, 0.1, 24000 * 3)).astype(np.float32), 24000), kind="fuzz", lang="-", text=None, expect="reject_or_ok")
    items["fuzz_too_short_0.3s"] = dict(
        bytes=_wav_bytes((rng.normal(0, 0.1, 7200)).astype(np.float32), 24000), kind="fuzz", lang="-", text=None, expect="reject")
    items["fuzz_pure_tone"] = dict(
        bytes=_wav_bytes((0.3 * np.sin(2 * np.pi * 220 * np.arange(72000) / 24000)).astype(np.float32), 24000),
        kind="fuzz", lang="-", text=None, expect="reject_or_ok")
    return items


def main() -> None:
    OUT.mkdir(exist_ok=True)
    for name, it in build().items():
        if it["bytes"]:
            (OUT / f"{name}.bin").write_bytes(it["bytes"])
    print(f"wrote corpus to {OUT}")


if __name__ == "__main__":
    main()

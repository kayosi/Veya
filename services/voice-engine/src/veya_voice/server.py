"""HTTP API for the Musical Voice Engine prototype."""

from __future__ import annotations

import asyncio
import logging
import os
import time
import uuid
from collections import OrderedDict
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import FastAPI, File, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field

from . import __version__
from .audio_io import MAX_UPLOAD_BYTES, decode, encode
from .auth import LOCAL_OWNER, verify
from .errors import AudioTooLong, Busy, NotFound, Unauthorized, VoiceError
from .pipeline import Prepared, prepare, process
from .store import Store, check_id
from .transforms import all_transforms, get_transform

log = logging.getLogger("veya.voice")
MEDIA = {"mp3": "audio/mpeg", "m4a": "audio/mp4"}


class Settings:
    def __init__(self, env: dict[str, str] | None = None):
        e = env if env is not None else os.environ
        self.host = e.get("VOICE_ENGINE_HOST", "127.0.0.1")
        self.port = int(e.get("VOICE_ENGINE_PORT", "4100"))
        self.data_dir = Path(e.get("VOICE_ENGINE_DATA_DIR", ".data")).resolve()
        self.ttl_minutes = float(e.get("VOICE_ENGINE_TTL_MINUTES", "60"))
        self.concurrency = max(1, int(e.get("VOICE_ENGINE_CONCURRENCY", "2")))
        self.max_waiting = max(1, int(e.get("VOICE_ENGINE_MAX_QUEUE", "4")))
        self.job_timeout_s = float(e.get("VOICE_ENGINE_JOB_TIMEOUT_S", "60"))
        self.auth_secret = e.get("VOICE_ENGINE_AUTH_SECRET", "")
        self.require_auth = e.get("VOICE_ENGINE_REQUIRE_AUTH", "false").lower() in ("1", "true", "yes")
        self.origins = [o.strip() for o in e.get("WEB_ORIGIN", "http://localhost:3000").split(",") if o.strip()]


class ProcessRequest(BaseModel):
    mode: str = Field(max_length=32)
    params: dict[str, Any] = Field(default_factory=dict)


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or Settings()
    if cfg.require_auth and len(cfg.auth_secret) < 32:
        raise RuntimeError("VOICE_ENGINE_REQUIRE_AUTH is on but VOICE_ENGINE_AUTH_SECRET is missing or shorter than 32 characters.")
    if not cfg.auth_secret:
        log.warning("VOICE_ENGINE_AUTH_SECRET is not set: single-user development mode, every recording belongs to 'local'. Never expose this to the internet.")
    store = Store(cfg.data_dir, cfg.ttl_minutes)
    prepared: OrderedDict[str, Prepared] = OrderedDict()  # small LRU of analysed recordings
    sem = asyncio.Semaphore(cfg.concurrency)
    waiting = 0
    stats = {"uploads": 0, "processed": 0, "failures": 0, "rejected": 0, "saved": 0, "softened": 0}

    async def janitor():
        while True:
            await asyncio.sleep(300)
            try:
                n = store.purge_expired()
                if n:
                    log.info("purged %d expired recordings", n)
            except Exception:  # pragma: no cover
                log.exception("janitor failed")

    @asynccontextmanager
    async def lifespan(_: FastAPI):
        store.purge_expired()
        task = asyncio.create_task(janitor())
        yield
        task.cancel()

    app = FastAPI(title="VEYA Musical Voice Engine", version=__version__, lifespan=lifespan)
    app.add_middleware(
        CORSMiddleware, allow_origins=cfg.origins, allow_methods=["GET", "POST", "DELETE"],
        allow_headers=["content-type", "authorization"], expose_headers=["x-request-id", "content-range", "accept-ranges"],
    )

    @app.middleware("http")
    async def request_meta(request: Request, call_next):
        rid = uuid.uuid4().hex[:12]
        request.state.rid = rid
        t0 = time.perf_counter()
        resp = await call_next(request)
        resp.headers["x-request-id"] = rid
        resp.headers["x-content-type-options"] = "nosniff"
        resp.headers["cache-control"] = "private, no-store"
        log.info("%s %s -> %s %.0fms rid=%s", request.method, request.url.path, resp.status_code,
                 (time.perf_counter() - t0) * 1000, rid)
        return resp

    def error(request: Request, status: int, code: str, message: str) -> JSONResponse:
        return JSONResponse(
            status_code=status,
            content={"error": {"code": code, "message": message, "requestId": getattr(request.state, "rid", "")}},
        )

    @app.exception_handler(VoiceError)
    async def voice_error(request: Request, exc: VoiceError):
        return error(request, exc.http_status, exc.code, exc.message)

    @app.exception_handler(Exception)
    async def unexpected(request: Request, exc: Exception):
        stats["failures"] += 1
        log.exception("unhandled error rid=%s", getattr(request.state, "rid", ""))
        return error(request, 500, "INTERNAL_ERROR", "Something went wrong while processing your voice.")

    def owner_of(request: Request) -> str:
        """Whose recordings this request may touch. 401 without a valid token when auth is on."""
        if not cfg.auth_secret:
            return LOCAL_OWNER
        header = request.headers.get("authorization", "")
        token = header[7:] if header.lower().startswith("bearer ") else None
        # <audio> elements cannot send headers, so GET media may carry the short-lived token in the query.
        if token is None and request.method == "GET":
            token = request.query_params.get("token")
        owner = verify(token, cfg.auth_secret)
        if owner is None:
            raise Unauthorized("Please sign in again to use the studio.")
        return owner

    def urls(prefix: str) -> dict[str, str]:
        return {"mp3": f"{prefix}/audio.mp3", "m4a": f"{prefix}/audio.m4a"}

    def get_prepared(rec_id: str, owner: str) -> Prepared:
        store.rec_dir(rec_id, owner)  # ownership first: the cache must never serve someone else's recording
        if rec_id in prepared:
            prepared.move_to_end(rec_id)
            return prepared[rec_id]
        prep = prepare(store.load_audio(rec_id, owner))
        prepared[rec_id] = prep
        while len(prepared) > 8:
            prepared.popitem(last=False)
        return prep

    async def run_job(fn, *args):
        nonlocal waiting
        if waiting >= cfg.max_waiting:
            raise Busy("We're busy right now. Please try again in a moment.")
        waiting += 1
        try:
            async with sem:
                return await asyncio.wait_for(asyncio.to_thread(fn, *args), cfg.job_timeout_s)
        except asyncio.TimeoutError:
            stats["failures"] += 1
            raise Busy("That took too long. Try a shorter recording.") from None
        finally:
            waiting -= 1

    @app.get("/health")
    async def health():
        return {"status": "ok", "service": "veya-voice-engine", "version": __version__}

    @app.get("/v1/stats")
    async def get_stats(request: Request):
        owner_of(request)
        return stats

    @app.get("/v1/modes")
    async def modes():
        return {"modes": [t.describe() for t in all_transforms()]}

    @app.post("/v1/recordings", status_code=201)
    async def upload(request: Request, file: UploadFile = File(...)):
        owner = owner_of(request)
        data = await file.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise AudioTooLong("The recording file is too large.")
        audio = await run_job(decode, data)
        prep = await run_job(prepare, audio)
        a = prep.analysis
        rec_id = store.create_recording(audio, {"seconds": audio.seconds}, owner)
        prepared[rec_id] = prep
        files = {fmt: encode(audio, fmt) for fmt in ("mp3", "m4a")}
        for fmt, blob in files.items():
            (store.rec_dir(rec_id, owner) / f"original.{fmt}").write_bytes(blob)
        stats["uploads"] += 1
        return {
            "id": rec_id,
            "seconds": round(audio.seconds, 2),
            "audio": urls(f"/v1/recordings/{rec_id}"),
            "analysis": {
                "medianPitchHz": round(a.median_f0, 1),
                "voicedSeconds": round(a.voiced_seconds, 2),
                "syllables": int(len(a.syllable_times)),
            },
        }

    @app.get("/v1/recordings/{rec_id}/audio.{fmt}")
    async def original_audio(request: Request, rec_id: str, fmt: str):
        owner = owner_of(request)
        if fmt not in MEDIA:
            raise NotFound("Not found.")
        return FileResponse(store.rec_dir(rec_id, owner) / f"original.{fmt}", media_type=MEDIA[fmt])

    @app.post("/v1/recordings/{rec_id}/process")
    async def process_recording(request: Request, rec_id: str, body: ProcessRequest):
        owner = owner_of(request)
        check_id(rec_id)
        tf = get_transform(body.mode)  # validates the mode early
        prep = await run_job(get_prepared, rec_id, owner)
        try:
            result = await run_job(process, prep, tf.id, body.params)
        except VoiceError:
            raise
        except Exception:
            stats["failures"] += 1
            raise
        files = {f"audio.{fmt}": encode(result.audio, fmt) for fmt in ("mp3", "m4a")}
        res_id = store.create_result(
            rec_id, files, {"mode": result.mode, "params": result.params, "metrics": result.metrics,
                            "seconds": round(result.audio.seconds, 2)}, owner,
        )
        stats["processed"] += 1
        if result.metrics.get("guard", {}).get("softened"):
            stats["softened"] += 1
        return {
            "resultId": res_id,
            "mode": result.mode,
            "params": result.params,
            "seconds": round(result.audio.seconds, 2),
            "metrics": result.metrics,
            "audio": urls(f"/v1/recordings/{rec_id}/results/{res_id}"),
        }

    @app.get("/v1/recordings/{rec_id}/results/{res_id}/audio.{fmt}")
    async def result_audio(request: Request, rec_id: str, res_id: str, fmt: str):
        owner = owner_of(request)
        if fmt not in MEDIA:
            raise NotFound("Not found.")
        return FileResponse(store.result_dir(rec_id, res_id, owner) / f"audio.{fmt}", media_type=MEDIA[fmt])

    @app.post("/v1/recordings/{rec_id}/results/{res_id}/reject", status_code=204)
    async def reject(request: Request, rec_id: str, res_id: str):
        store.delete_result(rec_id, res_id, owner_of(request))
        stats["rejected"] += 1

    @app.post("/v1/recordings/{rec_id}/results/{res_id}/save", status_code=201)
    async def save(request: Request, rec_id: str, res_id: str):
        saved_id = store.save_result(rec_id, res_id, owner_of(request))
        stats["saved"] += 1
        return {"savedId": saved_id, "audio": urls(f"/v1/saved/{saved_id}")}

    @app.delete("/v1/recordings/{rec_id}", status_code=204)
    async def delete_recording(request: Request, rec_id: str):
        store.delete_recording(rec_id, owner_of(request))
        prepared.pop(rec_id, None)

    @app.get("/v1/saved")
    async def list_saved(request: Request):
        owner = owner_of(request)
        return {
            "items": [
                {"id": sid, "mode": m["mode"], "params": m["params"], "seconds": m.get("seconds"),
                 "savedAt": m.get("saved_at"), "audio": urls(f"/v1/saved/{sid}")}
                for sid, m in store.list_saved(owner)
            ]
        }

    @app.get("/v1/saved/{saved_id}/audio.{fmt}")
    async def saved_audio(request: Request, saved_id: str, fmt: str):
        owner = owner_of(request)
        if fmt not in MEDIA:
            raise NotFound("Not found.")
        return FileResponse(store.saved_dir(saved_id, owner) / f"audio.{fmt}", media_type=MEDIA[fmt])

    @app.delete("/v1/saved/{saved_id}", status_code=204)
    async def delete_saved(request: Request, saved_id: str):
        store.delete_saved(saved_id, owner_of(request))

    return app


def _load_dotenv() -> None:
    """Read the repo-root .env (KEY=VALUE lines) for local development. Real environment variables win."""
    path = Path(__file__).resolve().parents[4] / ".env"
    if not path.is_file():
        return
    for line in path.read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            key, _, value = line.partition("=")
            os.environ.setdefault(key.strip(), value.strip())


def main() -> None:  # pragma: no cover
    import uvicorn

    _load_dotenv()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    cfg = Settings()
    uvicorn.run(create_app(cfg), host=cfg.host, port=cfg.port, log_level="warning")




if __name__ == "__main__":  # pragma: no cover
    main()

import numpy as np
import pytest
from fastapi.testclient import TestClient

from veya_voice.server import Settings, create_app
from conftest import SR


@pytest.fixture()
def client(tmp_path):
    app = create_app(Settings({"VOICE_ENGINE_DATA_DIR": str(tmp_path), "VOICE_ENGINE_TTL_MINUTES": "60"}))
    with TestClient(app) as c:
        yield c


def upload(client, wav):
    r = client.post("/v1/recordings", files={"file": ("rec.wav", wav, "audio/wav")})
    assert r.status_code == 201, r.text
    return r.json()


def test_modes_endpoint(client):
    modes = client.get("/v1/modes").json()["modes"]
    assert [m["id"] for m in modes] == ["natural", "melodic", "rhythmic", "harmonized"]


def test_full_flow_record_process_compare_save_delete(client, speech_wav):
    rec = upload(client, speech_wav)
    assert rec["analysis"]["voicedSeconds"] > 1
    # original is playable in both delivery formats
    for fmt in ("mp3", "m4a"):
        assert client.get(rec["audio"][fmt]).status_code == 200
    res = client.post(f"/v1/recordings/{rec['id']}/process", json={"mode": "melodic", "params": {"intensity": 0.6}})
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["metrics"]["realtime_factor"] > 0
    for fmt, mime in (("mp3", "audio/mpeg"), ("m4a", "audio/mp4")):
        a = client.get(body["audio"][fmt])
        assert a.status_code == 200 and a.headers["content-type"] == mime and len(a.content) > 1000
    # iOS Safari requires HTTP range support to play audio at all
    part = client.get(body["audio"]["mp3"], headers={"Range": "bytes=0-99"})
    assert part.status_code == 206 and len(part.content) == 100
    saved = client.post(f"/v1/recordings/{rec['id']}/results/{body['resultId']}/save").json()
    assert client.get(saved["audio"]["mp3"]).status_code == 200
    assert [i["id"] for i in client.get("/v1/saved").json()["items"]] == [saved["savedId"]]
    # deleting the recording must not delete what the person chose to keep
    assert client.delete(f"/v1/recordings/{rec['id']}").status_code == 204
    assert client.get(rec["audio"]["mp3"]).status_code == 404
    assert client.get(saved["audio"]["mp3"]).status_code == 200
    assert client.delete(f"/v1/saved/{saved['savedId']}").status_code == 204
    assert client.get("/v1/saved").json()["items"] == []


def test_reject_removes_the_result(client, speech_wav):
    rec = upload(client, speech_wav)
    body = client.post(f"/v1/recordings/{rec['id']}/process", json={"mode": "rhythmic"}).json()
    assert client.post(f"/v1/recordings/{rec['id']}/results/{body['resultId']}/reject").status_code == 204
    assert client.get(body["audio"]["mp3"]).status_code == 404
    assert client.get("/v1/stats").json()["rejected"] == 1


@pytest.mark.parametrize("mode", ["natural", "melodic", "rhythmic", "harmonized"])
def test_every_mode_through_the_api(client, speech_wav, mode):
    rec = upload(client, speech_wav)
    r = client.post(f"/v1/recordings/{rec['id']}/process", json={"mode": mode, "params": {"intensity": 0.5}})
    assert r.status_code == 200, r.text


def test_bad_inputs_get_clear_errors(client, speech_wav):
    def code(r):
        return r.json()["error"]["code"]

    assert code(client.post("/v1/recordings", files={"file": ("x.wav", b"", "audio/wav")})) == "INVALID_AUDIO"
    assert code(client.post("/v1/recordings", files={"file": ("x.wav", b"not audio at all" * 50, "audio/wav")})) == "INVALID_AUDIO"
    corrupt = bytearray(speech_wav)
    corrupt[44:2000] = np.random.default_rng(0).integers(0, 255, 1956, dtype=np.uint8).tobytes()
    r = client.post("/v1/recordings", files={"file": ("x.wav", bytes(corrupt), "audio/wav")})
    assert r.status_code in (201, 422)  # corrupted payload is either decodable noise or cleanly rejected
    short = (np.zeros(int(SR * 0.3), dtype=np.float32) + 0.1).tobytes()
    import io, wave
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes((np.frombuffer(short, np.float32) * 32767).astype("<i2").tobytes())
    assert code(client.post("/v1/recordings", files={"file": ("x.wav", buf.getvalue(), "audio/wav")})) == "AUDIO_TOO_SHORT"
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(np.zeros(SR * 3, dtype="<i2").tobytes())
    assert code(client.post("/v1/recordings", files={"file": ("x.wav", buf.getvalue(), "audio/wav")})) == "NO_SPEECH_DETECTED"
    rec = upload(client, speech_wav)
    assert code(client.post(f"/v1/recordings/{rec['id']}/process", json={"mode": "dubstep"})) == "UNKNOWN_MODE"
    assert client.get("/v1/recordings/../../etc/passwd/audio.mp3").status_code == 404
    assert client.get("/v1/recordings/" + "z" * 32 + "/audio.mp3").status_code == 404
    assert client.get(f"/v1/recordings/{rec['id']}/audio.exe").status_code == 404


def test_too_long_recording_is_rejected(client):
    import io, wave
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(8000); w.writeframes(np.zeros(8000 * 61, dtype="<i2").tobytes())
    r = client.post("/v1/recordings", files={"file": ("x.wav", buf.getvalue(), "audio/wav")})
    assert r.json()["error"]["code"] == "AUDIO_TOO_LONG"


def test_expired_recordings_are_purged(tmp_path, speech_wav):
    app = create_app(Settings({"VOICE_ENGINE_DATA_DIR": str(tmp_path), "VOICE_ENGINE_TTL_MINUTES": "1"}))
    with TestClient(app) as c:
        rec = upload(c, speech_wav)
        import time
        from veya_voice.store import Store
        removed = Store(tmp_path, 1).purge_expired(now=time.time() + 120)
        assert removed == 1
        assert c.get(rec["audio"]["mp3"]).status_code == 404


def test_errors_include_request_id_and_hide_internals(tmp_path, speech_wav, monkeypatch):
    app = create_app(Settings({"VOICE_ENGINE_DATA_DIR": str(tmp_path)}))
    # TestClient re-raises server errors by default; turn that off to exercise the real error handler.
    client = TestClient(app, raise_server_exceptions=False)
    rec = upload(client, speech_wav)
    import veya_voice.server as srv
    monkeypatch.setattr(srv, "process", lambda *a, **k: (_ for _ in ()).throw(RuntimeError("secret path /etc/x")))
    r = client.post(f"/v1/recordings/{rec['id']}/process", json={"mode": "melodic"})
    assert r.status_code == 500
    assert "secret" not in r.text and r.json()["error"]["requestId"]

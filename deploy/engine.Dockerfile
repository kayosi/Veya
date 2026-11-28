# VEYA voice engine (Python). Build context = repository root:
#   docker build -f deploy/engine.Dockerfile -t veya-voice-engine .
# The engine refuses to start without VOICE_ENGINE_AUTH_SECRET (32+ chars) because REQUIRE_AUTH is on by default here.
FROM python:3.13-slim-bookworm AS build
RUN apt-get update && apt-get install -y --no-install-recommends build-essential \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY services/voice-engine/pyproject.toml ./
COPY services/voice-engine/src ./src
RUN python -m venv /opt/venv && /opt/venv/bin/pip install --no-cache-dir .

FROM python:3.13-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --create-home --uid 10001 veya && mkdir /data && chown veya /data
COPY --from=build /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" PYTHONUNBUFFERED=1 \
    VOICE_ENGINE_HOST=0.0.0.0 VOICE_ENGINE_PORT=10000 VOICE_ENGINE_DATA_DIR=/data \
    VOICE_ENGINE_REQUIRE_AUTH=true
USER veya
EXPOSE 10000
CMD ["python", "-m", "veya_voice.server"]

"""Errors with stable codes, so the API and UI can react without parsing messages."""


class VoiceError(Exception):
    code = "VOICE_ERROR"
    http_status = 400

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class InvalidAudio(VoiceError):
    code = "INVALID_AUDIO"
    http_status = 422


class AudioTooLong(VoiceError):
    code = "AUDIO_TOO_LONG"
    http_status = 413


class AudioTooShort(VoiceError):
    code = "AUDIO_TOO_SHORT"
    http_status = 422


class NoSpeechDetected(VoiceError):
    """Silence, noise or non-voiced audio: there is nothing to make musical."""

    code = "NO_SPEECH_DETECTED"
    http_status = 422


class UnknownMode(VoiceError):
    code = "UNKNOWN_MODE"
    http_status = 400


class NotFound(VoiceError):
    code = "NOT_FOUND"
    http_status = 404


class Busy(VoiceError):
    code = "BUSY"
    http_status = 503


class Unauthorized(VoiceError):
    code = "UNAUTHENTICATED"
    http_status = 401

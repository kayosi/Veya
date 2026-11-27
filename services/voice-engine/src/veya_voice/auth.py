"""Who is calling the engine, and whose recordings may they touch.

The engine has no user database. The VEYA API vouches for a person by minting a short-lived signed token that
names them (`<owner>.<expiry>.<hmac>`); the engine verifies it with the shared secret and keeps every recording
under that owner. Without VOICE_ENGINE_AUTH_SECRET the engine runs in single-user development mode (everything
belongs to "local"), which must never face the internet: set VOICE_ENGINE_REQUIRE_AUTH=true in production and
the engine refuses to start without a secret.
"""

from __future__ import annotations

import hashlib
import hmac
import re
import time

OWNER_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
LOCAL_OWNER = "local"


def sign(owner: str, secret: str, ttl_s: int = 1800, now: float | None = None) -> str:
    if not OWNER_RE.match(owner):
        raise ValueError("bad owner")
    exp = int((now if now is not None else time.time()) + ttl_s)
    body = f"{owner}.{exp}"
    return f"{body}.{hmac.new(secret.encode(), body.encode(), hashlib.sha256).hexdigest()}"


def verify(token: str | None, secret: str, now: float | None = None) -> str | None:
    """The owner the token names, or None if it is missing, malformed, forged or expired."""
    if not token or len(token) > 200:
        return None
    parts = token.split(".")
    if len(parts) != 3:
        return None
    owner, exp, sig = parts
    if not OWNER_RE.match(owner) or not exp.isdigit():
        return None
    expected = hmac.new(secret.encode(), f"{owner}.{exp}".encode(), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, sig):
        return None
    if int(exp) < (now if now is not None else time.time()):
        return None
    return owner

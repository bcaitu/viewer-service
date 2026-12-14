import base64
import hashlib
import hmac
import json
import time


def _encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()


def _decode(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def _sign(secret: bytes, payload: str) -> str:
    return _encode(hmac.new(secret, payload.encode(), hashlib.sha256).digest())


def issue(secret: bytes, claims: dict, ttl_seconds: int) -> tuple[str, int]:
    expires = int(time.time()) + ttl_seconds
    payload = _encode(json.dumps({**claims, "exp": expires}, separators=(",", ":")).encode())
    return f"{payload}.{_sign(secret, payload)}", expires


def verify(secret: bytes, token: str) -> dict | None:
    payload, _, signature = token.partition(".")
    if not signature or not hmac.compare_digest(_sign(secret, payload), signature):
        return None
    try:
        claims = json.loads(_decode(payload))
    except ValueError:
        return None
    return claims if claims.get("exp", 0) > time.time() else None

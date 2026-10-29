import hmac
from collections.abc import AsyncIterator

from fastapi import Header, HTTPException, Request

from . import db, tokens

STUDY_ID_PATTERN = r"^[A-Za-z0-9_.:-]{1,128}$"


async def conn(request: Request) -> AsyncIterator:
    async for c in db.connect(request.app.state.settings.database_url):
        yield c


def require_api_key(request: Request, x_api_key: str = Header(default="")) -> None:
    if not hmac.compare_digest(x_api_key.encode(), request.app.state.settings.api_key.encode()):
        raise HTTPException(401, "missing or wrong X-API-Key")


def viewer_claims(request: Request, authorization: str = Header(default="")) -> dict:
    scheme, _, token = authorization.partition(" ")
    claims = tokens.verify(request.app.state.settings.token_secret, token) if scheme.lower() == "bearer" else None
    if not claims:
        raise HTTPException(401, "viewer session missing or expired; open the study again from the platform")
    return claims

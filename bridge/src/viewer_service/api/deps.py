import hmac
from collections.abc import AsyncIterator

from fastapi import Depends, HTTPException, Request
from fastapi.security import APIKeyHeader, HTTPAuthorizationCredentials, HTTPBearer

from ..db import schema
from . import tokens

STUDY_ID_PATTERN = r"^[A-Za-z0-9_.:-]{1,128}$"
API_KEY = APIKeyHeader(name="X-API-Key", auto_error=False, description="BRIDGE_API_KEY, for the .NET back-end")
VIEWER_TOKEN = HTTPBearer(auto_error=False, description="the token after # in viewer_url")


async def conn(request: Request) -> AsyncIterator:
    async for c in schema.connect(request.app.state.settings.database_url):
        yield c


def require_api_key(request: Request, x_api_key: str | None = Depends(API_KEY)) -> None:
    if not hmac.compare_digest((x_api_key or "").encode(), request.app.state.settings.api_key.encode()):
        raise HTTPException(401, "missing or wrong X-API-Key")


def viewer_claims(request: Request, bearer: HTTPAuthorizationCredentials | None = Depends(VIEWER_TOKEN)) -> dict:
    claims = tokens.verify(request.app.state.settings.token_secret, bearer.credentials) if bearer else None
    if not claims:
        raise HTTPException(401, "viewer session missing or expired; open the study again from the platform")
    return claims

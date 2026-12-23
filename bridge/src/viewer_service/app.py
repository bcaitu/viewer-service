import asyncio
import contextlib
import time
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import psycopg
from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.exceptions import RequestValidationError
from starlette.middleware.gzip import GZipMiddleware
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException

from .api import dicomweb, errors, platform, slides, viewer
from .api.deps import require_api_key
from .db import schema
from .images import slide
from .ops.backup import backup_loop, run_backup
from .ops.metrics import alerts, metrics
from .settings import load
from .storage.cache import ByteCache
from .storage.objstore import ObjectStore, ObjectStoreError

NO_CACHE = {"Cache-Control": "no-cache"}
IMMUTABLE = {"Cache-Control": "public, max-age=31536000, immutable"}


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = load()
    await schema.create_schema(settings.database_url)
    app.state.settings = settings
    app.state.store = ObjectStore(settings.object_store_url, settings.object_store_access_key,
                                  settings.object_store_secret_key, settings.object_store_region)
    app.state.cache = ByteCache(settings.cache_bytes)
    slide.configure(app.state.store, app.state.cache)
    alerts.configure(settings.alert_telegram_token, settings.alert_telegram_chat)
    task = asyncio.create_task(backup_loop(settings)) if settings.backup_bucket else None
    yield
    if task:
        task.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await task
    app.state.store.close()


app = FastAPI(title="Viewer service", version="1.0.0", lifespan=lifespan)
app.include_router(platform.router)
app.include_router(viewer.router, include_in_schema=False)
app.include_router(slides.router, include_in_schema=False)
app.include_router(dicomweb.router, include_in_schema=False)
app.add_exception_handler(StarletteHTTPException, errors.http_error)
app.add_exception_handler(RequestValidationError, errors.validation_error)
app.add_middleware(GZipMiddleware, minimum_size=1024, compresslevel=1)


@app.middleware("http")
async def frame_ancestors(request: Request, call_next):
    response = await call_next(request)
    allowed = request.app.state.settings.frame_ancestors if hasattr(request.app.state, "settings") else ""
    if allowed and request.url.path.startswith("/viewer"):
        response.headers["Content-Security-Policy"] = f"frame-ancestors {allowed}"
    return response


@app.middleware("http")
async def measure(request: Request, call_next):
    start = time.perf_counter()
    response = await call_next(request)
    route = request.scope.get("route")
    path = getattr(route, "path", "unmatched")
    metrics.count("viewer_requests_total", route=path, status=str(response.status_code))
    metrics.count("viewer_request_seconds_sum", value=time.perf_counter() - start, route=path)
    return response


@app.get("/api/v1/health", tags=["platform (server to server)"])
async def health():
    return {"status": "ok"}


@app.get("/api/v1/ready", tags=["platform (server to server)"])
async def ready(request: Request):
    s = request.app.state.settings
    problems = []
    try:
        async with await psycopg.AsyncConnection.connect(s.database_url, connect_timeout=5) as conn:
            await conn.execute("select 1")
    except psycopg.Error as e:
        problems.append(f"database: {e}")
    store = request.app.state.store
    try:
        await run_in_threadpool(store.client.get, store.base + "/minio/health/live", timeout=5)
    except httpx.HTTPError as e:
        problems.append(f"object store: {e}")
    if problems:
        raise HTTPException(503, {"ready": False, "problems": problems})
    return {"ready": True}


@app.get("/metrics", include_in_schema=False)
async def prometheus(request: Request):
    cache = request.app.state.cache
    return PlainTextResponse(metrics.render({
        "viewer_cache_bytes": cache.size, "viewer_cache_hits": cache.hits, "viewer_cache_misses": cache.misses,
    }))


@app.post("/api/v1/admin/backup", dependencies=[Depends(require_api_key)], tags=["platform (server to server)"],
          summary="Copy every bridge table to the backup bucket now")
async def backup_now(request: Request):
    s = request.app.state.settings
    if not s.backup_bucket:
        raise HTTPException(409, "BACKUP_BUCKET is not set")
    try:
        return {"backup": await run_backup(s)}
    except (psycopg.Error, ObjectStoreError, OSError) as e:
        metrics.count("viewer_backup_failures_total")
        alerts.send("backup failed", str(e))
        raise HTTPException(502, f"backup failed: {e}") from e


@app.get("/viewer/{path:path}", include_in_schema=False)
async def viewer(path: str):
    root = Path(app.state.settings.viewer_dist).resolve()
    target = (root / path).resolve()
    if not target.is_relative_to(root):
        raise HTTPException(404)
    if target.is_file():
        hashed = ".bundle." in target.name or target.suffix in (".wasm", ".woff2")
        return FileResponse(target, headers=IMMUTABLE if hashed else NO_CACHE)
    return FileResponse(root / "index.html", headers=NO_CACHE)

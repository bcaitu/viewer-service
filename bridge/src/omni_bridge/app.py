from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

from . import api_platform, api_slides, api_viewer, db
from .orthanc import Orthanc
from .settings import load

NO_CACHE = {"Cache-Control": "no-cache"}
IMMUTABLE = {"Cache-Control": "public, max-age=31536000, immutable"}


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = load()
    await db.create_schema(settings.database_url)
    app.state.settings = settings
    app.state.orthanc = Orthanc(settings.orthanc_url, settings.orthanc_user, settings.orthanc_password)
    yield
    await app.state.orthanc.close()


app = FastAPI(title="OmniMammo viewer bridge", version="0.1.0", lifespan=lifespan)
app.include_router(api_platform.router)
app.include_router(api_viewer.router)
app.include_router(api_slides.router)


@app.get("/api/v1/health", tags=["platform (server to server)"])
async def health():
    return {"status": "ok"}


@app.get("/viewer/{path:path}", include_in_schema=False)
async def viewer(path: str):
    root = Path(app.state.settings.viewer_dist).resolve()
    target = (root / path).resolve()
    if not target.is_relative_to(root):
        raise HTTPException(404)
    if target.is_file():
        hashed = ".bundle." in target.name or target.suffix in (".wasm", ".woff2")
        return FileResponse(target, headers=IMMUTABLE if hashed else NO_CACHE)
    # client-side routes such as /viewer/omni are answered by the app itself
    return FileResponse(root / "index.html", headers=NO_CACHE)

from fastapi import APIRouter, Depends, HTTPException, Path, Query
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from . import db, slide
from .deps import conn, viewer_claims
from .metrics import alerts
from .objstore import ObjectStoreError

router = APIRouter(prefix="/api/v1/viewer/slides", tags=["viewer (browser)"])
# a tile never changes once the slide is stored, so the browser may keep it for the length of a session
TILE_HEADERS = {"Cache-Control": "private, max-age=28800"}


async def _slides(c, claims: dict) -> dict[str, dict]:
    files = await db.files_by_id(c, claims["s"])
    return {f["sop_instance_uid"]: f for f in files.values() if f.get("kind") == "slide" or f.get("slide_path")}


# a slide registered from the object store is read there; older rows still name a file on the server
def _where(f: dict) -> str:
    loc = f.get("location")
    return f"s3://{loc['bucket']}/{loc['key']}" if loc else f["slide_path"]


async def _path(c, claims: dict, sop: str) -> str:
    f = (await _slides(c, claims)).get(sop)
    if f is None:
        raise HTTPException(404, "no such slide in this study")
    return _where(f)


async def _bytes(fn, *args) -> bytes:
    try:
        return await run_in_threadpool(fn, *args)
    except slide.SlideError as e:
        raise HTTPException(404, str(e)) from e
    except OSError as e:
        raise HTTPException(410, "the slide file is no longer on the server") from e
    except ObjectStoreError as e:
        alerts.send("object store", str(e))
        raise HTTPException(502, "the slide store did not answer; try again in a moment") from e


@router.get("")
async def slides(claims=Depends(viewer_claims), c=Depends(conn)):
    out = []
    for sop, f in (await _slides(c, claims)).items():
        try:
            info = (await run_in_threadpool(slide.open_slide, _where(f))).describe()
        except (slide.SlideError, OSError, ObjectStoreError):
            continue
        out.append({"sop_instance_uid": sop, "name": f["file_name"], **info})
    return out


@router.get("/{sop}/tiles/{level}/{col}/{row}")
async def tile(sop: str, level: int = Path(ge=0), col: int = Path(ge=0), row: int = Path(ge=0),
               claims=Depends(viewer_claims), c=Depends(conn)):
    data = await _bytes(slide.tile, await _path(c, claims, sop), level, col, row)
    return Response(data, media_type="image/jpeg", headers=TILE_HEADERS)


@router.get("/{sop}/overview")
async def overview(sop: str, size: int = Query(default=1024, ge=64, le=2048), claims=Depends(viewer_claims), c=Depends(conn)):
    data = await _bytes(slide.overview, await _path(c, claims, sop), size)
    return Response(data, media_type="image/jpeg", headers=TILE_HEADERS)

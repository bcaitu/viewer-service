from fastapi import APIRouter, Depends, HTTPException, Path, Query
from fastapi.responses import Response
from starlette.concurrency import run_in_threadpool

from ..db import results, studies
from ..images import slide
from .deps import conn, viewer_claims
from ..ops.metrics import report_problem
from ..storage.objstore import ObjectStoreError

router = APIRouter(prefix="/api/v1/viewer/slides", tags=["viewer (browser)"])
TILE_HEADERS = {"Cache-Control": "private, max-age=28800"}


async def _slides(c, claims: dict) -> dict[str, dict]:
    files = await studies.files_by_id(c, claims["s"])
    return {f["sop_instance_uid"]: f for f in files.values() if f.get("kind") == "slide"}


async def _path(c, claims: dict, sop: str) -> str:
    f = (await _slides(c, claims)).get(sop)
    if f is None:
        raise HTTPException(404, "no such slide in this study")
    return slide.where_of(f)


async def _bytes(fn, *args) -> bytes:
    try:
        return await run_in_threadpool(fn, *args)
    except slide.SlideError as e:
        raise HTTPException(404, str(e)) from e
    except ObjectStoreError as e:
        report_problem("object store", str(e))
        raise HTTPException(502, "the slide store did not answer; try again in a moment") from e


@router.get("")
async def slides(claims=Depends(viewer_claims), c=Depends(conn)):
    out = []
    for sop, f in (await _slides(c, claims)).items():
        try:
            info = (await run_in_threadpool(slide.open_slide, slide.where_of(f))).describe()
        except (slide.SlideError, ObjectStoreError):
            continue
        out.append({"sop_instance_uid": sop, "name": f["file_name"], **info})
    return out


@router.get("/{sop}/tiles/{level}/{col}/{row}")
async def tile(sop: str, level: int = Path(ge=0), col: int = Path(ge=0), row: int = Path(ge=0),
               claims=Depends(viewer_claims), c=Depends(conn)):
    data = await _bytes(slide.tile, await _path(c, claims, sop), level, col, row)
    return Response(data, media_type="image/jpeg", headers=TILE_HEADERS)


@router.get("/{sop}/heatmaps/{key}")
async def heatmap_layer(sop: str, key: str, claims=Depends(viewer_claims), c=Depends(conn)):
    png = await results.heatmap_png(c, claims["s"], key, sop)
    if png is None:
        raise HTTPException(404, "no such heatmap on this slide")
    return Response(png, media_type="image/png", headers=TILE_HEADERS)


@router.get("/{sop}/overview")
async def overview(sop: str, size: int = Query(default=1024, ge=64, le=2048), claims=Depends(viewer_claims), c=Depends(conn)):
    data = await _bytes(slide.overview, await _path(c, claims, sop), size)
    return Response(data, media_type="image/jpeg", headers=TILE_HEADERS)

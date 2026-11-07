import secrets

from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, Response
from starlette.concurrency import run_in_threadpool

from . import db, pixels
from .deps import conn, viewer_claims
from .metrics import alerts, metrics
from .objstore import ObjectStoreError

# the part of DICOMweb the viewer uses, answered from the bridge's index and the platform's object store
router = APIRouter(prefix="/dicom-web/studies/{study}", tags=["viewer (browser)"])
DICOM_JSON = "application/dicom+json"
IMAGE_HEADERS = {"Cache-Control": "private, max-age=28800"}
SERIES_TAGS = ("0020000D", "0020000E", "00080060", "00200011", "0008103E")


def _scoped(study: str, claims: dict) -> None:
    if study not in claims["uids"]:
        raise HTTPException(403, "this viewer session is limited to its own study")


async def _rows(c, claims: dict, study: str, series: str | None = None, sop: str | None = None) -> list[dict]:
    _scoped(study, claims)
    rows = await db.images(c, claims["s"], study, series, sop)
    if not rows:
        raise HTTPException(404, "no such series or image in this study")
    return rows


async def _pixels(fn, *args):
    try:
        return await run_in_threadpool(fn, *args)
    except pixels.PixelError as e:
        raise HTTPException(404, str(e)) from e
    except ObjectStoreError as e:
        metrics.count("omni_objectstore_errors_total")
        alerts.send("object store", str(e))
        raise HTTPException(502, "the image store did not answer; try again in a moment") from e


def _multipart(parts: list[tuple[bytes, str]]) -> Response:
    boundary = secrets.token_hex(16)
    body = b"".join(f"--{boundary}\r\nContent-Type: {kind}\r\n\r\n".encode() + data + b"\r\n" for data, kind in parts)
    first = parts[0][1].split(";")[0]
    return Response(body + f"--{boundary}--\r\n".encode(), headers=IMAGE_HEADERS,
                    media_type=f'multipart/related; type="{first}"; boundary={boundary}')


@router.get("/series")
async def series(study: str, claims=Depends(viewer_claims), c=Depends(conn)):
    rows = await _rows(c, claims, study)
    found: dict[str, dict] = {}
    for row in rows:
        meta = row["metadata"]
        entry = found.setdefault(row["series_uid"], {t: meta[t] for t in SERIES_TAGS if t in meta})
        entry["00201209"] = {"vr": "IS", "Value": [entry.get("00201209", {"Value": [0]})["Value"][0] + 1]}
    return JSONResponse(list(found.values()), media_type=DICOM_JSON)


@router.get("/series/{series}/metadata")
async def series_metadata(study: str, series: str, claims=Depends(viewer_claims), c=Depends(conn)):
    return JSONResponse([r["metadata"] for r in await _rows(c, claims, study, series)], media_type=DICOM_JSON)


@router.get("/series/{series}/instances/{sop}/frames/{numbers}")
async def frames(study: str, series: str, sop: str, numbers: str, request: Request, claims=Depends(viewer_claims), c=Depends(conn)):
    row = (await _rows(c, claims, study, series, sop))[0]
    try:
        wanted = [int(n) for n in numbers.split(",")]
    except ValueError as e:
        raise HTTPException(400, "frame numbers are whole numbers") from e
    store, cache = request.app.state.store, request.app.state.cache
    parts = []
    for n in wanted:
        data, ts = await _pixels(pixels.frame, store, cache, row, n)
        parts.append((data, f"application/octet-stream; transfer-syntax={ts}"))
    metrics.count("omni_frames_total", value=len(parts))
    return _multipart(parts)


@router.get("/series/{series}/instances/{sop}")
async def instance(study: str, series: str, sop: str, request: Request, claims=Depends(viewer_claims), c=Depends(conn)):
    row = (await _rows(c, claims, study, series, sop))[0]
    data = await _pixels(pixels.instance, request.app.state.store, request.app.state.cache, row)
    return _multipart([(data, "application/dicom")])


@router.get("/series/{series}/instances/{sop}/rendered")
async def rendered(study: str, series: str, sop: str, request: Request, viewport: str = Query(default="96,96"),
                   claims=Depends(viewer_claims), c=Depends(conn)):
    row = (await _rows(c, claims, study, series, sop))[0]
    try:
        size = max(16, min(512, max(int(v) for v in viewport.split(","))))
    except ValueError as e:
        raise HTTPException(400, "viewport is width,height in pixels") from e
    data = await _pixels(pixels.thumbnail, request.app.state.store, request.app.state.cache, row, size)
    return Response(data, media_type="image/jpeg", headers=IMAGE_HEADERS)

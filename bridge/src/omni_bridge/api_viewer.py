import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field, model_validator
from starlette.background import BackgroundTask

from . import db, masks
from .deps import conn, viewer_claims

router = APIRouter(tags=["viewer (browser)"])
PASS_HEADERS = ("content-type", "content-length", "content-encoding", "etag", "last-modified")
REASONS = {"normal-tissue", "vessel", "lymph-node", "benign", "artefact", "implant", "outside-breast",
           "duplicate", "wrong-location", "inflammation", "other"}
# IASLC lymph node map; the doctor can correct the station the AI gave
STATIONS = {"1R", "1L", "2R", "2L", "3a", "3p", "4R", "4L", "5", "6", "7", "8", "9", "10R", "10L", "11R", "11L",
            "12R", "12L", "13R", "13L", "14R", "14L"}
# an image box is [x1, y1, x2, y2] in pixels; a 3-D box is [low x, y, z, high x, y, z] in patient millimetres (LPS)
Box = list[float]


def _box_problem(box: list[float], three_d: bool) -> str | None:
    size = 6 if three_d else 4
    if len(box) != size:
        return f"a {'3-D' if three_d else 'image'} box has {size} numbers"
    half = size // 2
    if any(box[i] >= box[i + half] for i in range(half)):
        return "each high corner of the box must be above its low corner"
    return None


class DecisionIn(BaseModel):
    decision: Literal["accept", "reject", "adjust", "uncertain", "added", "undecided"]
    reason: str | None = Field(default=None, max_length=64)
    comment: str | None = Field(default=None, max_length=2000)
    box: Box | None = Field(default=None, min_length=4, max_length=6)
    mask: masks.MaskIn | None = None
    station: str | None = Field(default=None, max_length=8)
    # what the doctor saw when deciding, so reader-study results can be checked for it later
    overlay_visible: bool | None = None
    reading_ms: int | None = Field(default=None, ge=0)
    case_ms: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def complete(self):
        if self.station is not None and self.station not in STATIONS:
            raise ValueError(f"the station must be one of the IASLC stations: {sorted(STATIONS)}")
        if self.decision == "reject" and self.reason not in REASONS:
            raise ValueError(f"a rejection needs one of these reasons: {sorted(REASONS)}")
        if self.decision in ("adjust", "added") and not (self.box or self.mask):
            raise ValueError("an adjusted or added finding needs its box or, for CT and MRI, its painted lesion")
        return self


class ReaderFindingIn(BaseModel):
    sop_instance_uid: str = Field(min_length=1, max_length=64)
    frame: int = Field(default=1, ge=1)
    box: Box | None = Field(default=None, min_length=4, max_length=4)
    mask: masks.MaskIn | None = None
    comment: str | None = Field(default=None, max_length=2000)

    @model_validator(mode="after")
    def drawn(self):
        if (self.box is None) == (self.mask is None):
            raise ValueError("a new finding is either an image box or, for CT and MRI, a painted lesion")
        return self


def _reviewer(claims: dict) -> dict:
    return {"id": claims["u"], "name": claims.get("n")}


async def _items(c, claims: dict) -> list[dict]:
    mine = {d["finding_key"]: d for d in await db.latest_decisions(c, claims["s"], claims["u"])}
    items = []
    for f in await db.current_findings(c, claims["s"]):
        d = mine.get(f["key"])
        decided = d is not None and d["decision"] != "undecided"
        items.append({
            "key": f["key"], "source": "ai", "sop_instance_uid": f["sop_instance_uid"], "frame": f["frame"],
            "box": f["box"], "label": f["label"], "class_id": f["class_id"],
            "kind": f["kind"], "geometry": f["geometry"],
            "decision": d["decision"] if decided else None, "reason": d and d["reason"],
            "comment": d and d["comment"], "adjusted_box": d and d["decision"] == "adjust" and not d["mask"] and d["box"],
            "adjusted_mask": d and d["decision"] == "adjust" and d["mask"],
            "station": d and d["station"],
            "confidence": f["confidence"] if decided else None,
            "confidence_hidden": not decided and f["confidence"] is not None,
            "logged": d and {k: d[k] for k in ("overlay_visible", "reading_ms", "case_ms")},
        })
    for key, d in mine.items():
        if key.startswith("R") and d["decision"] == "added":
            kind = "mask3d" if d["mask"] else "box3d" if len(d["box"] or []) == 6 else "box2d"
            items.append({"key": key, "source": "reader", "kind": kind, "sop_instance_uid": d["sop_instance_uid"],
                          "frame": d["frame"], "box": d["box"], "label": "added by reader", "decision": "added",
                          "mask": d["mask"], "geometry": d["mask"] and masks.geometry_of(d["mask"]), "station": d["station"],
                          "comment": d["comment"], "confidence": None, "confidence_hidden": False})
    return items


# a CT or MRI lesion is corrected by painting its segmentation; an image finding by its box
async def _drawing(c, claims: dict, body, volume: bool) -> dict:
    if body.mask is None and body.box is None:
        return {}
    if volume and body.box is not None:
        raise HTTPException(422, "a CT or MRI lesion is corrected by painting its segmentation, not by a box")
    if not volume and body.mask is not None:
        raise HTTPException(422, "a painted lesion belongs to a CT or MRI scan")
    if body.mask is None:
        if problem := _box_problem(body.box, False):
            raise HTTPException(422, problem)
        return {}
    if problem := masks.problem(body.mask, await db.files_by_id(c, claims["s"])):
        raise HTTPException(422, problem)
    return {"box": masks.box_of(body.mask), "mask": body.mask.model_dump()}


@router.get("/api/v1/viewer/context")
async def context(claims=Depends(viewer_claims), c=Depends(conn)):
    study = await db.get_study(c, claims["s"])
    ai = await db.latest_ai_result(c, claims["s"])
    return {
        "study_uids": claims["uids"], "modality": study and study["modality"], "reviewer": _reviewer(claims),
        "ai": ai and {"model": ai["model_name"], "version": ai["model_version"], "details": ai["model_info"] or {},
                      "received_at": ai["received_at"], "warnings": ai["warnings"]},
    }


@router.get("/api/v1/viewer/findings")
async def findings(claims=Depends(viewer_claims), c=Depends(conn)):
    return await _items(c, claims)


@router.put("/api/v1/viewer/findings/{key}/decision")
async def decide(key: str, body: DecisionIn, claims=Depends(viewer_claims), c=Depends(conn)):
    items = {i["key"]: i for i in await _items(c, claims)}
    item = items.get(key)
    if item is None:
        raise HTTPException(404, "no such finding in this study")
    if (item["source"] == "reader") != (body.decision == "added"):
        raise HTTPException(422, "AI findings take accept / reject / adjust; added findings take a new box")
    row = await _drawing(c, claims, body, item["kind"] in ("mask3d", "box3d"))
    await db.add_decision(c, claims["s"], _reviewer(claims), key, {
        **body.model_dump(), **row, "sop_instance_uid": item["sop_instance_uid"], "frame": item["frame"]})
    await c.commit()
    return {i["key"]: i for i in await _items(c, claims)}[key]


@router.post("/api/v1/viewer/findings")
async def add_reader_finding(body: ReaderFindingIn, claims=Depends(viewer_claims), c=Depends(conn)):
    files = await db.files_by_id(c, claims["s"])
    if body.sop_instance_uid not in {f["sop_instance_uid"] for f in files.values()}:
        raise HTTPException(422, "that image is not part of this study")
    row = await _drawing(c, claims, body, body.mask is not None)
    key = f"R{uuid.uuid4().hex[:10]}"
    await db.add_decision(c, claims["s"], _reviewer(claims), key, {**body.model_dump(), **row, "decision": "added"})
    await c.commit()
    return {i["key"]: i for i in await _items(c, claims)}[key]


@router.delete("/api/v1/viewer/findings/{key}")
async def remove_reader_finding(key: str, claims=Depends(viewer_claims), c=Depends(conn)):
    item = {i["key"]: i for i in await _items(c, claims)}.get(key)
    if item is None or item["source"] != "reader":
        raise HTTPException(404, "only findings you added yourself can be removed")
    await db.add_decision(c, claims["s"], _reviewer(claims), key, {"decision": "removed"})
    await c.commit()
    return {"removed": key}


def _scoped(path: str, query, uids: list[str]):
    parts = path.split("/")
    if parts[0] != "studies":
        return None
    if len(parts) > 1:
        return query if parts[1] in uids else None
    asked = [u for v in query.getlist("StudyInstanceUID") for u in v.split(",") if u]
    if asked:
        return query if all(u in uids for u in asked) else None
    # a search by patient may only ever list the studies this session opened
    return [*query.multi_items(), ("StudyInstanceUID", ",".join(uids))]


@router.get("/dicom-web/{path:path}")
async def dicomweb(path: str, request: Request, claims=Depends(viewer_claims)):
    params = _scoped(path, request.query_params, claims["uids"])
    if params is None:
        raise HTTPException(403, "this viewer session is limited to its own study")
    headers = {k: v for k, v in request.headers.items() if k.lower() in ("accept", "accept-encoding")}
    upstream = await request.app.state.orthanc.forward("GET", f"/dicom-web/{path}", params, headers)
    return StreamingResponse(
        upstream.aiter_raw(), status_code=upstream.status_code,
        headers={k: v for k, v in upstream.headers.items() if k.lower() in PASS_HEADERS},
        background=BackgroundTask(upstream.aclose),
    )

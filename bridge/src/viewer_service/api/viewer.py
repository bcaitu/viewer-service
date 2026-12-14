import uuid
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator

from ..db import decisions, results, studies
from ..ops.metrics import metrics
from ..registration import classification
from ..review import findings, masks
from .deps import conn, viewer_claims

router = APIRouter(tags=["viewer (browser)"])
REASONS = {"normal-tissue", "vessel", "lymph-node", "benign", "artefact", "implant", "outside-breast",
           "duplicate", "wrong-location", "inflammation", "other"}
STATIONS = {"1R", "1L", "2R", "2L", "3a", "3p", "4R", "4L", "5", "6", "7", "8", "9", "10R", "10L", "11R", "11L",
            "12R", "12L", "13R", "13L", "14R", "14L"}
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
    if problem := masks.problem(body.mask, await studies.files_by_id(c, claims["s"])):
        raise HTTPException(422, problem)
    return {"box": masks.box_of(body.mask), "mask": body.mask.model_dump()}


@router.get("/api/v1/viewer/context")
async def context(claims=Depends(viewer_claims), c=Depends(conn)):
    study = await studies.get_study(c, claims["s"])
    ai = await results.latest_ai_result(c, claims["s"])
    return {
        "study_uids": claims["uids"], "modality": study and study["modality"], "reviewer": findings.reviewer(claims),
        "ai": ai and {"model": ai["model_name"], "version": ai["model_version"], "details": ai["model_info"] or {},
                      "received_at": ai["received_at"], "warnings": ai["warnings"],
                      "classification": await _classification(c, claims["s"], ai)},
    }


async def _classification(c, study_id: str, ai: dict) -> list[dict]:
    if not classification.of_answer(ai["raw"] or {}):
        return []
    boxes = [f["sop_instance_uid"] for f in await results.current_findings(c, study_id)
             if f["ai_result_id"] == ai["id"] and f["kind"] == "box2d"]
    return classification.summary(ai["raw"], list((await studies.files_by_id(c, study_id)).values()), boxes)


@router.get("/api/v1/viewer/findings")
async def list_findings(claims=Depends(viewer_claims), c=Depends(conn)):
    return await findings.for_doctor(c, claims)


@router.put("/api/v1/viewer/findings/{key}/decision")
async def decide(key: str, body: DecisionIn, claims=Depends(viewer_claims), c=Depends(conn)):
    items = {i["key"]: i for i in await findings.for_doctor(c, claims)}
    item = items.get(key)
    if item is None:
        raise HTTPException(404, "no such finding in this study")
    if (item["source"] == "reader") != (body.decision == "added"):
        raise HTTPException(422, "AI findings take accept / reject / adjust; added findings take a new box")
    if item["kind"] == "heatmap" and body.decision == "adjust":
        raise HTTPException(422, "a heatmap is accepted, rejected or marked uncertain; it has no outline to correct")
    row = await _drawing(c, claims, body, item["kind"] in ("mask3d", "box3d"))
    await decisions.add_decision(c, claims["s"], findings.reviewer(claims), key, {
        **body.model_dump(), **row, "sop_instance_uid": item["sop_instance_uid"], "frame": item["frame"]})
    await c.commit()
    metrics.count("viewer_decisions_total", decision=body.decision)
    return {i["key"]: i for i in await findings.for_doctor(c, claims)}[key]


@router.post("/api/v1/viewer/findings")
async def add_reader_finding(body: ReaderFindingIn, claims=Depends(viewer_claims), c=Depends(conn)):
    files = await studies.files_by_id(c, claims["s"])
    if body.sop_instance_uid not in {f["sop_instance_uid"] for f in files.values()}:
        raise HTTPException(422, "that image is not part of this study")
    row = await _drawing(c, claims, body, body.mask is not None)
    key = f"R{uuid.uuid4().hex[:10]}"
    await decisions.add_decision(c, claims["s"], findings.reviewer(claims), key, {**body.model_dump(), **row, "decision": "added"})
    await c.commit()
    return {i["key"]: i for i in await findings.for_doctor(c, claims)}[key]


@router.delete("/api/v1/viewer/findings/{key}")
async def remove_reader_finding(key: str, claims=Depends(viewer_claims), c=Depends(conn)):
    item = {i["key"]: i for i in await findings.for_doctor(c, claims)}.get(key)
    if item is None or item["source"] != "reader":
        raise HTTPException(404, "only findings you added yourself can be removed")
    await decisions.add_decision(c, claims["s"], findings.reviewer(claims), key, {"decision": "removed"})
    await c.commit()
    return {"removed": key}

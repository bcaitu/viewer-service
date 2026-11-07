import hashlib
import json
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, Field, field_validator, model_validator
from starlette.concurrency import run_in_threadpool

from . import db, ingest, pipeline, seg, tokens
from .deps import STUDY_ID_PATTERN, conn, require_api_key
from .findings import normalize
from .metrics import metrics

router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_key)], tags=["platform (server to server)"])
StudyId = Path(pattern=STUDY_ID_PATTERN)


# a file in the platform's object store: a link to it (presigned or plain), or its bucket and key
class FileRef(BaseModel):
    file_id: str = Field(min_length=1, max_length=128)
    url: str | None = Field(default=None, min_length=8, max_length=4096)
    bucket: str | None = Field(default=None, min_length=3, max_length=63)
    key: str | None = Field(default=None, min_length=1, max_length=1024)
    name: str | None = Field(default=None, max_length=512)

    @model_validator(mode="after")
    def where(self):
        if not self.url and not (self.bucket and self.key):
            raise ValueError("a file needs its url, or its bucket and key")
        return self


class Patient(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=256)


class FilesIn(BaseModel):
    modality: Literal["MG", "US", "CT", "MR", "SM"]
    patient: Patient = Patient()
    files: list[FileRef] = Field(min_length=1, max_length=5000)


UNKNOWN = {"", "unknown", "none", "null", "n/a", "-"}


class AIResultIn(BaseModel):
    model: dict[str, str]
    labels: dict[str, str] = {}
    result: dict

    # every doctor's decision must trace back to the exact model that made the finding
    @field_validator("model")
    @classmethod
    def traceable(cls, model: dict[str, str]) -> dict[str, str]:
        missing = [k for k in ("name", "version") if model.get(k, "").strip().lower() in UNKNOWN]
        if missing:
            raise ValueError(f"the AI result must name its model: {', '.join(missing)} missing "
                             "(also send preprocessing and thresholds as extra model fields if you have them)")
        return model


class User(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    name: str | None = Field(default=None, max_length=256)


class SessionIn(BaseModel):
    platform_study_id: str = Field(pattern=STUDY_ID_PATTERN)
    user: User


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


async def _store_segmentations(c, study_id: str, segmentations: list, metadata: dict | None, modality: str) -> dict:
    findings, specks, paired = [], 0, 0
    for lesions, n_specks, meta in segmentations:
        specks += n_specks
        paired += pipeline.enrich(lesions, metadata)
        for lesion in lesions:
            keys = ("volume_cm3", "extent_mm", "box_lps", "focus_lps", "slices", "voxels", "long_axis_mm", "short_axis_mm")
            geometry = {k: lesion[k] for k in keys}
            if lesion.get("pipeline"):
                geometry["pipeline"] = lesion["pipeline"]
            geometry["flags"] = pipeline.flags(lesion, modality)
            findings.append({
                "n": len(findings) + 1, "sop_instance_uid": lesion["source_sop"] or meta["seg_sop_instance_uid"],
                "frame": 1, "label": lesion["label"], "class_id": lesion["segment"], "confidence": None,
                "kind": "mask3d", "geometry": {**geometry, "seg_series_uid": meta["seg_series_uid"]},
            })
    model = pipeline.model_of(metadata, segmentations[0][2]["model"])
    warnings = [f"{specks} specks smaller than {seg.MIN_VOXELS} voxels are counted but not listed"] if specks else []
    if not model.get("version"):
        warnings.append("The AI result does not record its model version, so decisions cannot be traced to a model")
    if metadata and paired < len(findings):
        warnings.append(f"Only {paired} of {len(findings)} lesions matched the pipeline's node list")
    raw = {"segmentations": [meta for _, _, meta in segmentations], "lesions": len(findings), "specks": specks,
           "pipeline_nodes": paired}
    result_id, created = await db.store_ai_result(c, study_id, model, raw, findings, warnings, _digest(raw))
    return {"ai_result_id": result_id, "lesions": len(findings), "specks": specks, "new": created,
            "pipeline_nodes": paired}


@router.post("/studies/{study_id}/files",
             summary="Register a study's files from the object store (DICOM, zip of DICOM, PNG, JPEG, or SVS / pyramidal TIFF slides for SM)")
async def add_files(body: FilesIn, request: Request, study_id: str = StudyId, c=Depends(conn)):
    s, store = request.app.state.settings, request.app.state.store
    await db.upsert_study(c, study_id, body.modality)
    stored, segmentations, parts = [], [], []
    for number, f in enumerate(body.files, start=1):
        try:
            loc = ingest.locate(store, f.url, f.bucket, f.key)
            if body.modality == "SM":
                entries = [await run_in_threadpool(ingest.index_slide, store, loc, study_id, f.file_id)]
                segs, skipped = [], 0
            else:
                entries, segs, found, skipped = await run_in_threadpool(
                    lambda: ingest.index_file(store, loc, limit=s.max_file_bytes, study_id=study_id, file_id=f.file_id,
                                              modality=body.modality, patient=body.patient.model_dump(), number=number))
                parts += found
            for entry in entries:
                await db.add_file(c, study_id, {**entry, "name": f.name if len(entries) == 1 and f.name else entry["name"]})
            segmentations += [seg.lesions(blob) for blob in segs]
            metrics.count("omni_ingest_files_total", outcome="ok", modality=body.modality)
        except (ingest.IngestError, seg.SegError) as e:
            metrics.count("omni_ingest_files_total", outcome="rejected", modality=body.modality)
            raise HTTPException(422, f"file {f.file_id}: {e}") from e
        if len(entries) == 1:
            e1 = entries[0]
            stored.append({"file_id": f.file_id, "sop_instance_uid": e1["sop_uid"], "modality": e1["modality"] or body.modality,
                           "rows": e1["rows"], "columns": e1["columns"], "repaired_uids": e1["repaired_uids"]})
        else:
            stored.append({"file_id": f.file_id, "archive": True, "instances": len(entries), "skipped_non_dicom": skipped})
    metadata = ingest.pipeline_metadata(parts)
    segmentation = (await _store_segmentations(c, study_id, segmentations, metadata, body.modality)
                    if segmentations else None)
    await c.commit()
    return {"study_uids": await db.study_uids(c, study_id), "files": stored, "segmentation": segmentation}


@router.post("/studies/{study_id}/ai-results", summary="Attach the AI output; boxes are checked against the images")
async def add_ai_result(body: AIResultIn, study_id: str = StudyId, c=Depends(conn)):
    if not await db.get_study(c, study_id):
        raise HTTPException(404, "upload the study's files before its AI result")
    findings, problems, warnings = normalize(body.result, await db.files_by_id(c, study_id), body.labels)
    if problems:
        raise HTTPException(422, {"message": "AI result rejected, nothing was stored", "problems": problems})
    result_id, created = await db.store_ai_result(c, study_id, body.model, body.result, findings, warnings,
                                                  _digest(body.model_dump()))
    await c.commit()
    return {"ai_result_id": result_id, "findings": len(findings), "warnings": warnings, "new": created}


@router.post("/sessions", summary="Open the viewer for one doctor and one study")
async def open_session(body: SessionIn, request: Request, c=Depends(conn)):
    s = request.app.state.settings
    uids = await db.study_uids(c, body.platform_study_id)
    if not uids:
        raise HTTPException(404, "this study has no stored images yet")
    claims = {"s": body.platform_study_id, "u": body.user.id, "n": body.user.name or body.user.id, "uids": uids}
    token, expires = tokens.issue(s.token_secret, claims, s.token_ttl_seconds)
    # after the "#" the token never reaches a server: not ours, not a proxy log, not a Referer header
    url = f"{s.public_url}/viewer/omni?StudyInstanceUIDs={','.join(uids)}#token={token}"
    return {"viewer_url": url, "expires_at": expires}


@router.get("/studies/{study_id}/reviews", summary="Every doctor's latest decisions for a study")
async def reviews(study_id: str = StudyId, c=Depends(conn)):
    if not await db.get_study(c, study_id):
        raise HTTPException(404, "unknown study")
    findings = await db.current_findings(c, study_id)
    by_reviewer: dict[str, dict] = {}
    for d in await db.latest_decisions(c, study_id):
        entry = by_reviewer.setdefault(d["reviewer_id"], {"name": d["reviewer_name"], "decisions": []})
        entry["decisions"].append({k: d[k] for k in ("finding_key", "decision", "reason", "comment", "sop_instance_uid",
                                                      "frame", "box", "mask", "station", "overlay_visible", "reading_ms",
                                                      "case_ms", "decided_at")})
    return {"findings": findings, "reviewers": by_reviewer}

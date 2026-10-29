from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from pydantic import BaseModel, Field

from . import db, ingest, tokens
from .deps import STUDY_ID_PATTERN, conn, require_api_key
from .findings import normalize
from .orthanc import OrthancError

router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_key)], tags=["platform (server to server)"])
StudyId = Path(pattern=STUDY_ID_PATTERN)


class FileRef(BaseModel):
    file_id: str = Field(min_length=1, max_length=128)
    url: str = Field(min_length=8, max_length=4096)
    name: str | None = Field(default=None, max_length=512)


class Patient(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=256)


class FilesIn(BaseModel):
    modality: Literal["MG", "US", "CT", "MR"]
    patient: Patient = Patient()
    files: list[FileRef] = Field(min_length=1, max_length=5000)


class AIResultIn(BaseModel):
    model: dict[str, str] = {}
    labels: dict[str, str] = {}
    result: dict


class User(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    name: str | None = Field(default=None, max_length=256)


class SessionIn(BaseModel):
    platform_study_id: str = Field(pattern=STUDY_ID_PATTERN)
    user: User


@router.post("/studies/{study_id}/files", summary="Store a study's files (DICOM, PNG or JPEG) for the viewer")
async def add_files(body: FilesIn, request: Request, study_id: str = StudyId, c=Depends(conn)):
    s, orthanc = request.app.state.settings, request.app.state.orthanc
    await db.upsert_study(c, study_id, body.modality)
    stored = []
    for number, f in enumerate(body.files, start=1):
        try:
            data = await ingest.download(f.url, s.allowed_file_hosts, s.max_file_bytes)
            info = await ingest.store(orthanc, data, study_id=study_id, file_id=f.file_id, modality=body.modality,
                                      patient=body.patient.model_dump(), number=number)
        except ingest.IngestError as e:
            raise HTTPException(422, f"file {f.file_id}: {e}") from e
        except OrthancError as e:
            raise HTTPException(502, f"file {f.file_id}: {e}") from e
        await db.add_file(c, study_id, {**info, "file_id": f.file_id, "name": f.name})
        stored.append({"file_id": f.file_id, "sop_instance_uid": info["sop_uid"], "modality": info["modality"],
                       "rows": info["rows"], "columns": info["columns"], "repaired_uids": info["repaired_uids"]})
    await c.commit()
    return {"study_uids": await db.study_uids(c, study_id), "files": stored}


@router.post("/studies/{study_id}/ai-results", summary="Attach the AI output; boxes are checked against the images")
async def add_ai_result(body: AIResultIn, study_id: str = StudyId, c=Depends(conn)):
    if not await db.get_study(c, study_id):
        raise HTTPException(404, "upload the study's files before its AI result")
    findings, problems, warnings = normalize(body.result, await db.files_by_id(c, study_id), body.labels)
    if problems:
        raise HTTPException(422, {"message": "AI result rejected, nothing was stored", "problems": problems})
    result_id = await db.store_ai_result(c, study_id, body.model, body.result, findings, warnings)
    await c.commit()
    return {"ai_result_id": result_id, "findings": len(findings), "warnings": warnings}


@router.post("/sessions", summary="Open the viewer for one doctor and one study")
async def open_session(body: SessionIn, request: Request, c=Depends(conn)):
    s = request.app.state.settings
    uids = await db.study_uids(c, body.platform_study_id)
    if not uids:
        raise HTTPException(404, "this study has no stored images yet")
    claims = {"s": body.platform_study_id, "u": body.user.id, "n": body.user.name or body.user.id, "uids": uids}
    token, expires = tokens.issue(s.token_secret, claims, s.token_ttl_seconds)
    url = f"{s.public_url}/viewer/omni?StudyInstanceUIDs={','.join(uids)}&token={token}"
    return {"viewer_url": url, "expires_at": expires}


@router.get("/studies/{study_id}/reviews", summary="Every doctor's latest decisions for a study")
async def reviews(study_id: str = StudyId, c=Depends(conn)):
    if not await db.get_study(c, study_id):
        raise HTTPException(404, "unknown study")
    findings = await db.current_findings(c, study_id)
    by_reviewer: dict[str, dict] = {}
    for d in await db.latest_decisions(c, study_id):
        entry = by_reviewer.setdefault(d["reviewer_id"], {"name": d["reviewer_name"], "decisions": []})
        entry["decisions"].append({k: d[k] for k in ("finding_key", "decision", "reason", "comment",
                                                      "sop_instance_uid", "frame", "box", "decided_at")})
    return {"findings": findings, "reviewers": by_reviewer}

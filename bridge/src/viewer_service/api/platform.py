from datetime import UTC, datetime
import json
from pathlib import Path as FilePath
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Body, Depends, HTTPException, Path, Request
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel, ConfigDict, Discriminator, Field, Tag, field_validator, model_validator

from ..db import studies
from ..registration import findings_json, study
from ..review import findings
from ..storage.objstore import ObjectStoreError
from . import tokens
from .deps import STUDY_ID_PATTERN, conn, require_api_key

router = APIRouter(prefix="/api/v1", dependencies=[Depends(require_api_key)], tags=["platform (server to server)"])
StudyId = Path(pattern=STUDY_ID_PATTERN)


class FileRef(BaseModel):
    file_id: str = Field(min_length=1, max_length=128, description="Files.Id")
    key: str | None = Field(default=None, min_length=1, max_length=1024, description="Files.Path, the object key in MinIO")
    name: str | None = Field(default=None, max_length=512, description="Files.Name")
    bucket: str | None = Field(default=None, min_length=3, max_length=63,
                               description="only when it differs from the viewer's OBJECT_STORE_BUCKET")
    url: str | None = Field(default=None, min_length=8, max_length=4096, description="instead of key: a link into MinIO")

    @model_validator(mode="after")
    def where(self):
        if not self.url and not self.key:
            raise ValueError("a file needs its key (Files.Path), or a url")
        if self.key and (self.key.lower().startswith(("http://", "https://")) or "X-Amz-" in self.key):
            raise ValueError("key is the object path in MinIO (Files.Path, like C02-A3-26-0019-C/<examination>/CT.zip), "
                             "not a link; send a link in url instead")
        return self


class OutputRef(FileRef):
    name: str = Field(min_length=1, max_length=128, description="exactly the name findings.json lists in its files")


class Patient(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    name: str | None = Field(default=None, max_length=256)


UNKNOWN = {"", "unknown", "none", "null", "n/a", "-"}


def traceable(model: dict) -> dict:
    missing = [k for k in ("name", "version") if str(model.get(k, "")).strip().lower() in UNKNOWN]
    if missing:
        raise ValueError(f"the AI result must name its model: {', '.join(missing)} missing "
                         "(also send preprocessing and thresholds as extra model fields if you have them)")
    return model


class AIResultIn(BaseModel):
    model: dict[str, str]
    labels: dict[str, str] = {}
    result: dict

    @field_validator("model")
    @classmethod
    def named(cls, model: dict) -> dict:
        return traceable(model)


class OutputFileIn(BaseModel):
    name: str = Field(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
    media_type: str


class HeatmapIn(BaseModel):
    file: str
    file_id: str
    scale_to_level0: tuple[float, float]


class FindingsJsonIn(BaseModel):
    model_config = ConfigDict(extra="allow")
    format_version: str = Field(pattern=r"^1\.[0-9]+$")
    model: dict[str, Any]
    findings: list[dict] = []
    classification: dict = {}
    warnings: list[dict] = []
    files: list[OutputFileIn] = []
    heatmap: HeatmapIn | None = None

    @field_validator("model")
    @classmethod
    def named(cls, model: dict) -> dict:
        return traceable(model)

    @model_validator(mode="after")
    def consistent(self):
        if self.heatmap and self.heatmap.file not in {f.name for f in self.files}:
            raise ValueError(f"the heatmap file {self.heatmap.file} is not among findings.json files")
        return self


class PredictionIn(BaseModel):
    result: FindingsJsonIn = Field(description="GET /v2/jobs/{id}/result, unchanged")
    files: list[OutputRef] = Field(default=[], max_length=16, description="seg.dcm (CT, MRI) or heatmap.png (histology); "
                                                                         "none for MG and US")

    @model_validator(mode="after")
    def outputs_match(self):
        listed = findings_json.output_names(self.result.model_dump(exclude_none=True))
        sent = {f.name for f in self.files}
        if listed - sent:
            raise ValueError(f"ai.result lists {', '.join(sorted(listed - sent))}: store each in MinIO and send it in ai.files")
        if sent - listed:
            raise ValueError(f"ai.files has {', '.join(sorted(sent - listed))}, which ai.result does not list")
        return self


def _ai_shape(value) -> str:
    if isinstance(value, BaseModel):
        return {PredictionIn: "v2", AIResultIn: "legacy"}.get(type(value), "findings_json")
    if not isinstance(value, dict) or ("result" in value and "model" not in value):
        return "v2"
    return "legacy" if "result" in value else "findings_json"


AI_SHAPES = Annotated[Annotated[PredictionIn, Tag("v2")] | Annotated[FindingsJsonIn, Tag("findings_json")]
                      | Annotated[AIResultIn, Tag("legacy")], Discriminator(_ai_shape)]


class StudyIn(BaseModel):
    modality: Literal["MG", "US", "CT", "MR", "SM"] = Field(description="from Examinations.Type")
    patient: Patient = Field(default=Patient(), description="US only: PNG images carry no patient data")
    scan: list[FileRef] = Field(default=[], max_length=5000, description="the original images of the examination")
    ai: AI_SHAPES | None = Field(default=None, description="the AI prediction; omit it to "
                                                                  "show the images with no findings")
    files: list[FileRef] = Field(default=[], max_length=5000, description="older shape: originals and AI outputs together")

    @model_validator(mode="after")
    def complete(self):
        if self.scan and self.files:
            raise ValueError("send the original images in scan (or, in the older shape, files), not both")
        if isinstance(self.ai, PredictionIn) and self.files:
            raise ValueError("with ai.result and ai.files, send the original images in scan")
        if not self.images() and not self.ai:
            raise ValueError("send the study's images in scan, its AI prediction in ai, or both")
        if isinstance(self.ai, AIResultIn) and self.modality in ("CT", "MR"):
            raise ValueError("CT and MRI results arrive as the DICOM SEG inside the files: send no ai part for them, "
                             "or send the AI API v2 findings.json with seg.dcm among the files")
        if isinstance(self.ai, FindingsJsonIn):
            sent = {f.name for f in self.files}
            missing = sorted(n for n in findings_json.output_names(self.v2()) if n not in sent)
            if missing and self.scan:
                raise ValueError(f"the AI answer lists {', '.join(missing)}: put the whole answer in ai.result and "
                                 f"{', '.join(missing)} in ai.files, as in {{\"ai\": {{\"result\": {{...}}, \"files\": [...]}}}}")
            if missing:
                raise ValueError(f"findings.json lists {', '.join(missing)}: store each in the object store and send it "
                                 "among the files with that name")
        return self

    def v2(self) -> dict | None:
        if isinstance(self.ai, PredictionIn):
            return self.ai.result.model_dump(exclude_none=True)
        return self.ai.model_dump(exclude_none=True) if isinstance(self.ai, FindingsJsonIn) else None

    def images(self) -> list[FileRef]:
        return [*self.scan, *(self.ai.files if isinstance(self.ai, PredictionIn) else [])] if self.scan or isinstance(
            self.ai, PredictionIn) else self.files

    def ai_names(self) -> set[str] | None:
        if isinstance(self.ai, PredictionIn):
            return {f.name for f in self.ai.files}
        if self.scan:
            return set()
        answer = self.v2()
        return findings_json.output_names(answer) if answer else None

    def legacy(self) -> AIResultIn | None:
        return self.ai if isinstance(self.ai, AIResultIn) else None


class User(BaseModel):
    id: str = Field(min_length=1, max_length=128)
    name: str | None = Field(default=None, max_length=256)


class SessionIn(BaseModel):
    platform_study_id: str = Field(pattern=STUDY_ID_PATTERN)
    user: User
    language: Literal["en", "ru"] | None = None


EXAMPLES = json.loads((FilePath(__file__).parent / "study_examples.json").read_text())


@router.post("/studies/{study_id}", summary="Register a study in one call: its files in the object store (DICOM, zip of "
             "DICOM, PNG, JPEG, SVS) and, for MG, US and SM, the AI service's answer as it came")
async def register(request: Request, body: StudyIn = Body(openapi_examples=EXAMPLES), study_id: str = StudyId,
                   c=Depends(conn)):
    if not body.images() and not await studies.get_study(c, study_id):
        raise HTTPException(404, "this study is new: send its images in scan")
    s, store = request.app.state.settings, request.app.state.store
    answer = body.v2()
    volume = body.modality in ("CT", "MR")
    heatmap_file = findings_json.heatmap_name(answer) if answer else None
    images = [f for f in body.images() if f.name != heatmap_file]
    try:
        added = (await study.add_files(c, store, s, study_id, body.modality, body.patient.model_dump(), images,
                                       answer if volume else None, body.ai_names())
                 if images else {"files": [], "segmentation": None})
        if answer and not volume:
            image = (await run_in_threadpool(study.read_output, store, s, next(f for f in body.images() if f.name == heatmap_file))
                     if heatmap_file else None)
            ai = await study.add_ai(c, study_id, findings_json.model_of(answer), {}, study.v2_answer(answer, image), answer,
                                    kept=answer, notes=findings_json.notes(answer))
        elif legacy := body.legacy():
            ai = await study.add_ai(c, study_id, legacy.model, legacy.labels, legacy.result, legacy.model_dump())
        else:
            ai = None
    except study.Rejected as e:
        raise HTTPException(422, e.detail) from e
    except ObjectStoreError as e:
        raise HTTPException(502, "the image store did not answer; try again in a moment") from e
    await c.commit()
    return {"study_uids": await studies.study_uids(c, study_id), **added, "ai_result": ai}


@router.post("/sessions", summary="Open the viewer for one doctor and one study")
async def open_session(body: SessionIn, request: Request, c=Depends(conn)):
    s = request.app.state.settings
    uids = await studies.study_uids(c, body.platform_study_id)
    if not uids:
        raise HTTPException(404, "this study has no stored images yet")
    claims = {"s": body.platform_study_id, "u": body.user.id, "n": body.user.name or body.user.id, "uids": uids}
    token, expires = tokens.issue(s.token_secret, claims, s.token_ttl_seconds)
    lang = f"&lang={body.language}" if body.language else ""
    url = f"{s.public_url}/viewer/omni?StudyInstanceUIDs={','.join(uids)}{lang}#token={token}"
    return {"viewer_url": url, "expires_at": datetime.fromtimestamp(expires, UTC).isoformat().replace("+00:00", "Z")}


@router.get("/studies/{study_id}/reviews", summary="Every doctor's latest decisions for a study")
async def reviews(study_id: str = StudyId, c=Depends(conn)):
    if not await studies.get_study(c, study_id):
        raise HTTPException(404, "unknown study")
    return await findings.for_platform(c, study_id)

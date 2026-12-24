import functools
import hashlib
import json

from starlette.concurrency import run_in_threadpool

from ..db import results, studies
from ..ops.metrics import metrics
from ..settings import Settings
from ..storage.objstore import ObjectMissing, ObjectStore
from . import ai_answer, files, findings_json, heatmap, pipeline, segmentation
from .repack import Repacker

INLINE_LIMIT = 4096


class Rejected(ValueError):
    def __init__(self, detail):
        super().__init__(str(detail))
        self.detail = detail


def _digest(value) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, default=str).encode()).hexdigest()


def _slim(value):
    if isinstance(value, dict):
        return {k: _slim(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_slim(v) for v in value]
    if isinstance(value, str) and len(value) > INLINE_LIMIT:
        return f"<{len(value)} characters, sha256 {hashlib.sha256(value.encode()).hexdigest()}>"
    return value


async def _read(store: ObjectStore, settings: Settings, study_id: str, modality: str, patient: dict, f, number: int):
    loc = files.locate(store, f.url, f.bucket, f.key, settings.default_bucket)
    if modality == "SM":
        return [await run_in_threadpool(files.index_slide, store, loc, study_id, f.file_id)], [], [], 0
    return await run_in_threadpool(lambda: files.index_file(store, loc, limit=settings.max_file_bytes, study_id=study_id,
                                                            file_id=f.file_id, modality=modality, patient=patient, number=number,
                                                            repacker=_repacker(settings)))


@functools.lru_cache(maxsize=1)
def _repacker(settings: Settings) -> Repacker | None:
    if not settings.backup_bucket:
        return None
    writer = ObjectStore(settings.object_store_url, settings.backup_access_key, settings.backup_secret_key,
                         settings.object_store_region)
    return Repacker(writer, settings.backup_bucket, f"{settings.backup_prefix}/converted")


async def _store_segmentations(c, study_id: str, segs: list, metadata: dict | None, modality: str,
                               descriptions: dict[str, str], answer: dict | None) -> dict:
    model, raw, findings, warnings = segmentation.findings_of(segs, metadata, modality, descriptions, answer)
    if answer:
        raw["findings_json"] = answer
    result_id, created = await results.store_ai_result(c, study_id, model, raw, findings, warnings, _digest(raw))
    return {"ai_result_id": result_id, "lesions": len(findings), "specks": raw["specks"], "new": created,
            "pipeline_nodes": raw["pipeline_nodes"]}


IMAGE_MODALITIES = {"MG": {"MG", "DX", "CR"}, "US": {"US"}, "CT": {"CT"}, "MR": {"MR"}, "SM": {"SM"}}
NOT_IMAGES = {"SEG", "SR", "PR", "KO", "OT", "DOC"}


async def add_files(c, store: ObjectStore, settings: Settings, study_id: str, modality: str, patient: dict,
                    refs: list, answer: dict | None = None, ai_names: set[str] | None = None) -> dict:
    taken = await studies.owners_elsewhere(c, study_id, [f.file_id for f in refs])
    if taken:
        raise Rejected("; ".join(f"file {fid} already belongs to study {sid}; a platform file belongs to one study only"
                                 for fid, sid in sorted(taken.items())))
    await studies.upsert_study(c, study_id, modality)
    stored, segs, parts, descriptions, kinds = [], [], [], {}, set()
    for number, f in enumerate(refs, start=1):
        try:
            entries, blobs, found, skipped = await _read(store, settings, study_id, modality, patient, f, number)
            parts += found
            kinds.update(e["modality"] for e in entries if e.get("modality"))
            for entry in entries:
                await studies.add_file(c, study_id, {**entry, "name": f.name if len(entries) == 1 and f.name else entry["name"]})
                described = ((entry.get("metadata") or {}).get("0008103E") or {}).get("Value")
                descriptions.setdefault(entry["series_uid"], str(described[0]) if described else "")
            if ai_names is None or f.name in ai_names:
                segs += [segmentation.lesions(blob, whole=answer is not None) for blob in blobs]
            metrics.count("viewer_ingest_files_total", outcome="ok", modality=modality)
        except (files.IngestError, segmentation.SegError) as e:
            metrics.count("viewer_ingest_files_total", outcome="rejected", modality=modality)
            raise Rejected(f"file {f.file_id}: {e}") from e
        if len(entries) == 1:
            e1 = entries[0]
            stored.append({"file_id": f.file_id, "sop_instance_uid": e1["sop_uid"], "modality": e1["modality"] or modality,
                           "rows": e1["rows"], "columns": e1["columns"], "repaired_uids": e1["repaired_uids"]})
        else:
            stored.append({"file_id": f.file_id, "archive": True, "instances": len(entries), "skipped_non_dicom": skipped})
    shown = kinds - NOT_IMAGES
    if shown and not shown & IMAGE_MODALITIES[modality]:
        raise Rejected(f"modality is {modality}, but the images are {', '.join(sorted(shown))}: "
                       "send the modality of the examination's own images")
    metadata = pipeline.read_metadata(parts)
    if answer and not segs:
        raise Rejected("findings.json names SEG segments but none of the files is a DICOM SEG")
    seg_result = await _store_segmentations(c, study_id, segs, metadata, modality, descriptions, answer) if segs else None
    return {"files": stored, "segmentation": seg_result}


def read_output(store: ObjectStore, settings: Settings, f) -> bytes:
    try:
        loc = files.locate(store, f.url, f.bucket, f.key, settings.default_bucket)
    except files.IngestError as e:
        raise Rejected(f"file {f.file_id}: {e}") from e
    try:
        if store.size(loc) > settings.max_file_bytes:
            raise Rejected(f"file {f.file_id}: larger than the {settings.max_file_bytes} byte limit")
        return store.read(loc)
    except ObjectMissing as e:
        raise Rejected(f"file {f.file_id}: could not read {loc}: {e}") from e


def v2_answer(answer: dict, heatmap_image: bytes | None) -> dict:
    out = findings_json.as_detections(answer)
    if heatmap_image is not None:
        out.update(findings_json.as_heatmap(answer, heatmap_image))
    return out


async def add_ai(c, study_id: str, model: dict, labels: dict, answer: dict, digest_of: dict,
                 kept: dict | None = None, notes: list[str] | None = None) -> dict:
    known = await studies.files_by_id(c, study_id)
    findings, problems, warnings = ai_answer.boxes(answer, known, labels)
    layers, more_problems, more_warnings = await heatmap.findings_of(answer, known, labels, len(findings))
    whole = [f["id"] for f in (kept or {}).get("findings") or [] if isinstance(f, dict) and f.get("box") is None and f.get("segment") is None]
    if len(layers) == 1 and len(whole) == 1:
        layers[0]["ai_finding_id"] = whole[0]
    findings, problems, warnings = findings + layers, problems + more_problems, [*(notes or []), *warnings, *more_warnings]
    if problems:
        raise Rejected({"message": "AI result rejected, nothing was stored", "problems": problems})
    result_id, created = await results.store_ai_result(c, study_id, model, _slim(kept or answer), findings, warnings, _digest(digest_of))
    return {"ai_result_id": result_id, "findings": len(findings), "warnings": warnings, "new": created}

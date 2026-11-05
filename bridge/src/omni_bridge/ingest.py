import hashlib
import io
import re
import tarfile
import uuid
import zipfile
from pathlib import Path
from urllib.parse import urlparse

import httpx
import pydicom
from PIL import Image, UnidentifiedImageError

from . import slide
from .orthanc import Orthanc

UID_NAMESPACE = uuid.UUID("6f1d4c52-9b0e-4c55-9a43-2f6f0c9d8e11")
IMAGE_MIME = {"PNG": "image/png", "JPEG": "image/jpeg"}
ARCHIVE_MAX_MEMBERS = 20000
VALID_UID = re.compile(r"^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))*$")


class IngestError(ValueError):
    pass


def stable_uid(*parts: str) -> str:
    return f"2.25.{uuid.uuid5(UID_NAMESPACE, '/'.join(parts)).int}"


def _valid(uid: str) -> bool:
    return len(uid) <= 64 and bool(VALID_UID.match(uid))


def repair_uids(data: bytes) -> tuple[bytes, dict[str, str]]:
    ds = pydicom.dcmread(io.BytesIO(data))
    replaced: dict[str, str] = {}

    def fix(value: str) -> str:
        if _valid(value):
            return value
        # derived from the original, so references between files stay consistent
        replaced.setdefault(value, stable_uid("repaired", value))
        return replaced[value]

    def walk(dataset) -> None:
        for elem in dataset:
            if elem.VR == "SQ":
                for item in elem.value:
                    walk(item)
            elif elem.VR == "UI" and elem.value:
                values = elem.value if elem.VM > 1 else [elem.value]
                fixed = [fix(str(v)) for v in values]
                elem.value = fixed if elem.VM > 1 else fixed[0]

    walk(ds)
    if not replaced:
        return data, {}
    ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    out = io.BytesIO()
    ds.save_as(out, enforce_file_format=True)
    return out.getvalue(), replaced


def unpack(data: bytes, limit: int) -> list[tuple[str, bytes]] | None:
    if data[:4] == b"PK\x03\x04":
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            infos = [i for i in z.infolist() if not i.is_dir()]
            _check_archive(len(infos), sum(i.file_size for i in infos), limit)
            return [(i.filename, z.read(i)) for i in infos]
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as t:
            members = [m for m in t.getmembers() if m.isfile()]
            _check_archive(len(members), sum(m.size for m in members), limit)
            return [(m.name, t.extractfile(m).read()) for m in members]
    except tarfile.ReadError:
        return None


def _check_archive(count: int, size: int, limit: int) -> None:
    # an archive may expand far beyond its download size
    if count > ARCHIVE_MAX_MEMBERS or size > 4 * limit:
        raise IngestError(f"archive too large: {count} files, {size} bytes unpacked")


def is_dicom(data: bytes) -> bool:
    return len(data) > 132 and data[128:132] == b"DICM"


async def _stream(url: str, allowed_hosts: set[str], limit: int):
    host = urlparse(url).hostname or ""
    if host not in allowed_hosts:
        raise IngestError(f"downloads from {host!r} are not allowed; add it to ALLOWED_FILE_HOSTS")
    size = 0
    async with httpx.AsyncClient(timeout=httpx.Timeout(300, connect=10), follow_redirects=False) as client:
        async with client.stream("GET", url) as r:
            if r.status_code != 200:
                raise IngestError(f"{host} answered {r.status_code} for a file download")
            async for chunk in r.aiter_bytes():
                size += len(chunk)
                if size > limit:
                    raise IngestError(f"a file is larger than the {limit} byte limit")
                yield chunk


async def download(url: str, allowed_hosts: set[str], limit: int) -> bytes:
    return b"".join([chunk async for chunk in _stream(url, allowed_hosts, limit)])


# a slide is gigabytes: it goes straight to disk and is read tile by tile, never held in memory
async def store_slide(url: str, allowed_hosts: set[str], limit: int, folder: str, study_id: str, file_id: str) -> dict:
    target = Path(folder) / f"{hashlib.sha256(f'{study_id}/{file_id}'.encode()).hexdigest()[:32]}.tif"
    part = target.with_suffix(".part")
    target.parent.mkdir(parents=True, exist_ok=True)
    try:
        with part.open("wb") as f:
            async for chunk in _stream(url, allowed_hosts, limit):
                f.write(chunk)
        info = slide.Slide(str(part)).describe()
    except slide.SlideError as e:
        part.unlink(missing_ok=True)
        raise IngestError(str(e)) from e
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    part.replace(target)
    slide.open_slide.cache_clear()
    slide.tile.cache_clear()
    slide.overview.cache_clear()
    return {
        "study_uid": stable_uid("study", study_id), "series_uid": stable_uid("series", study_id, "SM"),
        "sop_uid": stable_uid("instance", study_id, file_id), "rows": info["height"], "columns": info["width"],
        "modality": "SM", "repaired_uids": {}, "slide_path": str(target),
    }


def image_mime(data: bytes) -> str:
    try:
        with Image.open(io.BytesIO(data)) as im:
            im.verify()
            fmt = im.format
    except (UnidentifiedImageError, OSError) as e:
        raise IngestError("a file is neither DICOM nor a PNG/JPEG image") from e
    if fmt not in IMAGE_MIME:
        raise IngestError(f"{fmt} images are not supported yet; send DICOM, PNG or JPEG")
    return IMAGE_MIME[fmt]


async def store(orthanc: Orthanc, data: bytes, *, study_id: str, file_id: str, modality: str,
                patient: dict, number: int) -> dict:
    repaired: dict[str, str] = {}
    if is_dicom(data):
        data, repaired = repair_uids(data)
        instance = await orthanc.store_dicom(data)
    else:
        tags = {
            "PatientID": patient.get("id") or study_id,
            "PatientName": patient.get("name") or "",
            "Modality": modality,
            "StudyInstanceUID": stable_uid("study", study_id),
            "SeriesInstanceUID": stable_uid("series", study_id, modality),
            "SOPInstanceUID": stable_uid("instance", study_id, file_id),
            "SeriesNumber": "1",
            "InstanceNumber": str(number),
            "ConversionType": "WSD",
            "SeriesDescription": f"{modality} images (converted from upload)",
        }
        instance = await orthanc.create_dicom(data, image_mime(data), tags)
    t = await orthanc.tags(instance)
    return {
        "study_uid": t["StudyInstanceUID"],
        "series_uid": t["SeriesInstanceUID"],
        "sop_uid": t["SOPInstanceUID"],
        "rows": int(t.get("Rows") or 0) or None,
        "columns": int(t.get("Columns") or 0) or None,
        "modality": t.get("Modality") or modality,
        "repaired_uids": repaired,
    }

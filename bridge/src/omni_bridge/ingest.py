import io
import uuid
from urllib.parse import urlparse

import httpx
from PIL import Image, UnidentifiedImageError

from .orthanc import Orthanc

UID_NAMESPACE = uuid.UUID("6f1d4c52-9b0e-4c55-9a43-2f6f0c9d8e11")
IMAGE_MIME = {"PNG": "image/png", "JPEG": "image/jpeg"}


class IngestError(ValueError):
    pass


def stable_uid(*parts: str) -> str:
    return f"2.25.{uuid.uuid5(UID_NAMESPACE, '/'.join(parts)).int}"


def is_dicom(data: bytes) -> bool:
    return len(data) > 132 and data[128:132] == b"DICM"


async def download(url: str, allowed_hosts: set[str], limit: int) -> bytes:
    host = urlparse(url).hostname or ""
    if host not in allowed_hosts:
        raise IngestError(f"downloads from {host!r} are not allowed; add it to ALLOWED_FILE_HOSTS")
    chunks, size = [], 0
    async with httpx.AsyncClient(timeout=httpx.Timeout(300, connect=10), follow_redirects=False) as client:
        async with client.stream("GET", url) as r:
            if r.status_code != 200:
                raise IngestError(f"{host} answered {r.status_code} for a file download")
            async for chunk in r.aiter_bytes():
                size += len(chunk)
                if size > limit:
                    raise IngestError(f"a file is larger than the {limit} byte limit")
                chunks.append(chunk)
    return b"".join(chunks)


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
    if is_dicom(data):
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
    }

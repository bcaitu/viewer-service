import io
import json
from concurrent.futures import ThreadPoolExecutor

from PIL import Image, UnidentifiedImageError

from . import slide
from .dicomindex import DicomError, image_index, index, is_dicom, repaired_bytes, stable_uid
from .objstore import Location, ObjectStore, ObjectStoreError
from .zipobj import ZipError, is_zip, members, read_member

ARCHIVE_MAX_MEMBERS = 20000
HEAD_BYTES = 4096
PARALLEL_READS = 8
IMAGE_FORMATS = {"PNG", "JPEG"}


class IngestError(ValueError):
    pass


# the platform names a file by a link into its object store; the bridge reads it there with its own read-only key
def locate(store: ObjectStore, url: str | None, bucket: str | None, key: str | None) -> Location:
    if bucket and key:
        return Location(bucket, key)
    loc = store.locate(url or "")
    if loc is None:
        raise IngestError(f"files must be links into the object store {store.hostname}, or name their bucket and key")
    return loc


def _member(store: ObjectStore, loc: Location, size: int, m, file_id: str) -> tuple[dict | None, bytes | None, tuple | None]:
    data, offset = read_member(store, loc, m, size)
    if m.name.endswith("metadata.json"):
        return None, None, (m.name, data)
    if not is_dicom(data):
        return None, None, None
    entry = index(data)
    entry.update(location={"bucket": loc.bucket, "key": loc.key, "member": m.as_dict(offset)},
                 file_id=f"{file_id}/{m.name}", name=m.name)
    return entry, repaired_bytes(data) if entry["modality"] == "SEG" else None, None


def _archive(store: ObjectStore, loc: Location, size: int, limit: int, file_id: str):
    listed = members(store, loc, size)
    if len(listed) > ARCHIVE_MAX_MEMBERS or sum(m.size for m in listed) > 4 * limit:
        raise IngestError(f"archive too large: {len(listed)} files, {sum(m.size for m in listed)} bytes unpacked")
    if any(m.size > limit for m in listed):
        raise IngestError(f"a file inside the archive is larger than the {limit} byte limit")
    with ThreadPoolExecutor(max_workers=PARALLEL_READS) as pool:
        results = list(pool.map(lambda m: _member(store, loc, size, m, file_id), listed))
    entries = [e for e, _, _ in results if e]
    if not entries:
        raise IngestError("the archive contains no DICOM files")
    return entries, [s for _, s, _ in results if s], [j for _, _, j in results if j], len(listed) - len(entries)


def _image(data: bytes, **who) -> dict:
    try:
        with Image.open(io.BytesIO(data)) as im:
            fmt, size, mode = im.format, im.size, im.mode
    except (UnidentifiedImageError, OSError) as e:
        raise IngestError("a file is neither DICOM, a zip of DICOM, nor a PNG/JPEG image") from e
    if fmt not in IMAGE_FORMATS:
        raise IngestError(f"{fmt} images are not supported; send DICOM, PNG or JPEG")
    return image_index(size[0], size[1], mode not in ("L", "I", "I;16", "1", "LA"), **who)


# returns the images found, the segmentations to turn into findings, any pipeline metadata, and how many files were skipped
def index_file(store: ObjectStore, loc: Location, *, limit: int, study_id: str, file_id: str, modality: str,
               patient: dict, number: int) -> tuple[list[dict], list[bytes], list[tuple[str, bytes]], int]:
    try:
        size = store.size(loc)
        if size > limit:
            raise IngestError(f"{loc} is larger than the {limit} byte limit")
        head = store.read(loc, 0, min(size, HEAD_BYTES))
        if is_zip(head):
            return _archive(store, loc, size, limit, file_id)
        data = store.read(loc)
        if is_dicom(data):
            entry = index(data)
            segs = [repaired_bytes(data)] if entry["modality"] == "SEG" else []
        else:
            entry = _image(data, study_id=study_id, file_id=file_id, modality=modality, patient=patient, number=number)
            segs = []
        entry.update(location={"bucket": loc.bucket, "key": loc.key}, file_id=file_id, name=loc.key.rsplit("/", 1)[-1])
        return [entry], segs, [], 0
    except (ZipError, DicomError) as e:
        raise IngestError(str(e)) from e
    except ObjectStoreError as e:
        raise IngestError(f"could not read {loc}: {e}") from e


# a slide is read in place, tile by tile, straight from the object store
def index_slide(store: ObjectStore, loc: Location, study_id: str, file_id: str) -> dict:
    try:
        info = slide.open_slide(str(loc)).describe()
    except slide.SlideError as e:
        raise IngestError(str(e)) from e
    except ObjectStoreError as e:
        raise IngestError(f"could not read {loc}: {e}") from e
    return {
        "study_uid": stable_uid("study", study_id), "series_uid": stable_uid("series", study_id, "SM"),
        "sop_uid": stable_uid("instance", study_id, file_id), "rows": info["height"], "columns": info["width"],
        "modality": "SM", "repaired_uids": {}, "kind": "slide", "transfer_syntax": None, "frames": None, "metadata": None,
        "location": {"bucket": loc.bucket, "key": loc.key}, "file_id": file_id, "name": loc.key.rsplit("/", 1)[-1],
    }


def pipeline_metadata(parts: list[tuple[str, bytes]]) -> dict | None:
    for _, blob in parts:
        try:
            data = json.loads(blob)
        except ValueError:
            continue
        if isinstance(data, dict) and isinstance(data.get("nodes"), list):
            return data
    return None

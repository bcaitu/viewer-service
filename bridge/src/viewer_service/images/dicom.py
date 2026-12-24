import io
import re
import struct
import uuid

import pydicom
from pydicom.dataset import Dataset
from pydicom.pixels import pack_bits
from pydicom.sequence import Sequence

UID_NAMESPACE = uuid.UUID("6f1d4c52-9b0e-4c55-9a43-2f6f0c9d8e11")
VALID_UID = re.compile(r"^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*))*$")
PIXEL_DATA = 0x7FE00010
ITEM, SEQUENCE_END = 0xFFFEE000, 0xFFFEE0DD
UNDEFINED = 0xFFFFFFFF
LITTLE_ENDIAN = {"1.2.840.10008.1.2", "1.2.840.10008.1.2.1"}
EXPLICIT_LE = "1.2.840.10008.1.2.1"
SECONDARY_CAPTURE = "1.2.840.10008.5.1.4.1.1.7"
SEGMENTATION = "1.2.840.10008.5.1.4.1.1.66.4"
BINARY_VR = {"OB", "OW", "OF", "OD", "OL", "OV", "UN"}
INLINE_BINARY_LIMIT = 1024


class DicomError(ValueError):
    pass


def stable_uid(*parts: str) -> str:
    return f"2.25.{uuid.uuid5(UID_NAMESPACE, '/'.join(parts)).int}"


def is_dicom(data: bytes) -> bool:
    return len(data) > 132 and data[128:132] == b"DICM"


def repair(ds: Dataset) -> dict[str, str]:
    replaced: dict[str, str] = {}

    def fix(value: str) -> str:
        if len(value) <= 64 and VALID_UID.match(value):
            return value
        replaced.setdefault(value, stable_uid("repaired", value))
        return replaced[value]

    def walk(dataset: Dataset) -> None:
        for elem in dataset:
            if elem.VR == "SQ":
                for item in elem.value:
                    walk(item)
            elif elem.VR == "UI" and elem.value:
                values = elem.value if elem.VM > 1 else [elem.value]
                fixed = [fix(str(v)) for v in values]
                elem.value = fixed if elem.VM > 1 else fixed[0]

    walk(ds)
    if replaced and hasattr(ds, "file_meta"):
        ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    return replaced


def repaired_bytes(data: bytes) -> bytes:
    ds = pydicom.dcmread(io.BytesIO(data))
    if not repair(ds):
        return data
    out = io.BytesIO()
    ds.save_as(out, enforce_file_format=True)
    return out.getvalue()


def _drop_empty_frames(ds: Dataset) -> bool:
    if ds.get("SOPClassUID") != SEGMENTATION or ds.file_meta.TransferSyntaxUID.is_compressed:
        return False
    per = ds.get("PerFrameFunctionalGroupsSequence")
    frames = ds.pixel_array
    frames = frames[None] if frames.ndim == 2 else frames
    if per is None or len(per) != len(frames):
        return False
    keep = [i for i in range(len(frames)) if frames[i].any()] or [0]
    if len(keep) == len(frames):
        return False
    ds.PerFrameFunctionalGroupsSequence = Sequence([per[i] for i in keep])
    ds.NumberOfFrames = len(keep)
    ds.PixelData = pack_bits(frames[keep]) if int(ds.BitsAllocated) == 1 else frames[keep].astype(frames.dtype.newbyteorder("<")).tobytes()
    return True


def served_segmentation(data: bytes) -> bytes:
    ds = pydicom.dcmread(io.BytesIO(data))
    repaired = bool(repair(ds))
    if not _drop_empty_frames(ds) and not repaired:
        return data
    out = io.BytesIO()
    ds.save_as(out, enforce_file_format=True)
    return out.getvalue()


def _items(data: bytes, pos: int) -> list[tuple[int, int]]:
    items = []
    while pos + 8 <= len(data):
        group, element, length = struct.unpack("<HHI", data[pos:pos + 8])
        tag = (group << 16) | element
        if tag == SEQUENCE_END:
            return items
        if tag != ITEM or length == UNDEFINED or pos + 8 + length > len(data):
            raise DicomError("the encapsulated pixel data is damaged")
        items.append((pos + 8, length))
        pos += 8 + length
    raise DicomError("the encapsulated pixel data has no end")


def frame_table(data: bytes, ds: Dataset, ts: str) -> list[list[list[int]]] | None:
    raw = ds.get_item(PIXEL_DATA, keep_deferred=True)
    if raw is None or getattr(raw, "value_tell", None) is None:
        return None
    count = int(ds.get("NumberOfFrames") or 1)
    start = raw.value_tell
    if raw.length != UNDEFINED:
        bits_per_frame = int(ds.Rows) * int(ds.Columns) * int(ds.get("SamplesPerPixel", 1)) * int(ds.BitsAllocated)
        if ts not in LITTLE_ENDIAN or bits_per_frame % 8:
            return None
        size =int(ds.Rows) * int(ds.Columns) * int(ds.get("SamplesPerPixel", 1)) * int(ds.BitsAllocated) // 8
        if size == 0 or size * count > raw.length:
            return None
        return [[[start + k * size, size]] for k in range(count)]
    items = _items(data, start)
    if len(items) < 2:
        raise DicomError("the encapsulated pixel data has no fragments")
    table, fragments = items[0], items[1:]
    if count == 1:
        return [[[o, n] for o, n in fragments]]
    if table[1]:
        first = fragments[0][0] - 8
        starts = list(struct.unpack(f"<{table[1] // 4}I", data[table[0]:table[0] + table[1]]))
        if len(starts) == count:
            frames: list[list[list[int]]] = [[] for _ in range(count)]
            for offset, length in fragments:
                k = max(i for i, s in enumerate(starts) if first + s <= offset - 8)
                frames[k].append([offset, length])
            return frames
    if len(fragments) == count:
        return [[[o, n]] for o, n in fragments]
    return None


def metadata(ds: Dataset, ts: str) -> dict:
    copy = Dataset(ds)
    for elem in list(copy):
        if elem.tag == PIXEL_DATA or (elem.VR in BINARY_VR and elem.tag.group != 0x0002 and len(elem.value or b"") > INLINE_BINARY_LIMIT):
            del copy[elem.tag]
    out = copy.to_json_dict(bulk_data_threshold=INLINE_BINARY_LIMIT, bulk_data_element_handler=lambda _e: "")
    out = {k: v for k, v in out.items() if "BulkDataURI" not in v}
    out["00020010"] = {"vr": "UI", "Value": [ts]}
    return out


def index(data: bytes) -> dict:
    try:
        ds = pydicom.dcmread(io.BytesIO(data), defer_size="64 KB")
    except Exception as e:
        raise DicomError(f"the DICOM file could not be read: {e}") from e
    ts = str(ds.file_meta.get("TransferSyntaxUID", EXPLICIT_LE)) if hasattr(ds, "file_meta") else EXPLICIT_LE
    frames = frame_table(data, ds, ts) if "PixelData" in ds else []
    replaced = repair(ds)
    return {
        "study_uid": str(ds.StudyInstanceUID), "series_uid": str(ds.SeriesInstanceUID), "sop_uid": str(ds.SOPInstanceUID),
        "modality": str(ds.get("Modality") or ""), "rows": int(ds.get("Rows") or 0) or None,
        "columns": int(ds.get("Columns") or 0) or None, "repaired_uids": replaced, "transfer_syntax": ts,
        "frames": frames, "metadata": metadata(ds, ts), "kind": "dicom",
    }


def image_index(width: int, height: int, colour: bool, *, study_id: str, file_id: str, modality: str,
                patient: dict, number: int) -> dict:
    study, series, sop = stable_uid("study", study_id), stable_uid("series", study_id, modality), stable_uid("instance", study_id, file_id)

    def v(vr: str, *values) -> dict:
        return {"vr": vr, "Value": list(values)}

    meta = {
        "00020010": v("UI", EXPLICIT_LE), "00080016": v("UI", SECONDARY_CAPTURE), "00080018": v("UI", sop),
        "00080060": v("CS", modality), "00080064": v("CS", "WSD"), "0008103E": v("LO", f"{modality} images (converted from upload)"),
        "00100010": v("PN", {"Alphabetic": patient.get("name") or ""}), "00100020": v("LO", patient.get("id") or study_id),
        "0020000D": v("UI", study), "0020000E": v("UI", series), "00200011": v("IS", 1), "00200013": v("IS", number),
        "00280002": v("US", 3 if colour else 1), "00280004": v("CS", "RGB" if colour else "MONOCHROME2"),
        "00280010": v("US", height), "00280011": v("US", width), "00280100": v("US", 8), "00280101": v("US", 8),
        "00280102": v("US", 7), "00280103": v("US", 0), **({"00280006": v("US", 0)} if colour else {}),
    }
    return {"study_uid": study, "series_uid": series, "sop_uid": sop, "modality": modality, "rows": height, "columns": width,
            "repaired_uids": {}, "transfer_syntax": EXPLICIT_LE, "frames": None, "metadata": meta, "kind": "image"}

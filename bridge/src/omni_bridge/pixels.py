import io

import numpy as np
import pydicom
from PIL import Image, UnidentifiedImageError
from pydicom.encaps import generate_frames

from .bytecache import ByteCache
from .dicomindex import EXPLICIT_LE, repaired_bytes
from .objstore import Location, ObjectStore
from .zipobj import read_stored

THUMB_QUALITY = 80


class PixelError(ValueError):
    pass


def _loc(row: dict) -> Location:
    where = row["location"]
    return Location(where["bucket"], where["key"])


def _cache_key(row: dict) -> str:
    where = row["location"]
    member = where.get("member")
    return f"{where['bucket']}/{where['key']}" + (f"#{member['offset']}" if member else "")


# the whole stored file: a file inside a zip is read and inflated alone, never the archive
def file_bytes(store: ObjectStore, cache: ByteCache, row: dict) -> bytes:
    member = row["location"].get("member")
    loc = _loc(row)
    return cache.get(_cache_key(row), lambda: read_stored(store, loc, member) if member else store.read(loc))


def _image_frame(data: bytes, colour: bool) -> bytes:
    try:
        with Image.open(io.BytesIO(data)) as im:
            return np.asarray(im.convert("RGB" if colour else "L")).tobytes()
    except (UnidentifiedImageError, OSError) as e:
        raise PixelError("the uploaded image could not be decoded") from e


# one frame and the transfer syntax its bytes are in, the way DICOMweb hands a frame to the viewer
def frame(store: ObjectStore, cache: ByteCache, row: dict, number: int) -> tuple[bytes, str]:
    if row["kind"] == "image":
        colour = row["metadata"]["00280002"]["Value"][0] == 3
        return cache.get(f"{_cache_key(row)}@img", lambda: _image_frame(file_bytes(store, cache, row), colour)), EXPLICIT_LE
    frames = row["frames"]
    ts = row["transfer_syntax"]
    if frames is not None:
        if not 1 <= number <= len(frames):
            raise PixelError(f"frame {number} does not exist")
        pieces = frames[number - 1]
        if row["location"].get("member"):
            data = file_bytes(store, cache, row)
            return b"".join(data[o:o + n] for o, n in pieces), ts
        loc = _loc(row)
        return cache.get(f"{_cache_key(row)}@{number}", lambda: b"".join(store.read(loc, o, o + n) for o, n in pieces)), ts
    return _decoded_frame(file_bytes(store, cache, row), number)


# big-endian, deflated or oddly fragmented files: decode once, hand the frame over as plain little-endian pixels
def _decoded_frame(data: bytes, number: int) -> tuple[bytes, str]:
    ds = pydicom.dcmread(io.BytesIO(data))
    count = int(ds.get("NumberOfFrames") or 1)
    if not 1 <= number <= count:
        raise PixelError(f"frame {number} does not exist")
    if ds.file_meta.TransferSyntaxUID.is_compressed:
        pieces = list(generate_frames(ds.PixelData, number_of_frames=count))
        return pieces[number - 1], str(ds.file_meta.TransferSyntaxUID)
    pixels = ds.pixel_array
    one = pixels if count == 1 else pixels[number - 1]
    return one.astype(one.dtype.newbyteorder("<")).tobytes(), EXPLICIT_LE


def instance(store: ObjectStore, cache: ByteCache, row: dict) -> bytes:
    if row["kind"] != "dicom":
        raise PixelError("this image was uploaded as PNG/JPEG and has no DICOM file")
    return repaired_bytes(file_bytes(store, cache, row))


def _first(meta: dict, tag: str, default=None):
    value = meta.get(tag, {}).get("Value")
    return value[0] if value else default


def _grey(meta: dict, raw: bytes) -> np.ndarray:
    rows, cols = int(_first(meta, "00280010")), int(_first(meta, "00280011"))
    bits, signed = int(_first(meta, "00280100", 16)), int(_first(meta, "00280103", 0))
    dtype = {8: np.uint8, 16: np.uint16, 32: np.uint32}[bits]
    pixels = np.frombuffer(raw[: rows * cols * bits // 8], dtype=dtype).reshape(rows, cols)
    pixels = pixels.view({8: np.int8, 16: np.int16, 32: np.int32}[bits]) if signed else pixels
    return pixels.astype(np.float32) * float(_first(meta, "00281053", 1)) + float(_first(meta, "00281052", 0))


# a small preview for the study panel, windowed as the scanner suggests
def thumbnail(store: ObjectStore, cache: ByteCache, row: dict, size: int) -> bytes:
    meta = row["metadata"]
    raw, ts = frame(store, cache, row, 1)
    spp = int(_first(meta, "00280002", 1))
    if ts in (EXPLICIT_LE, "1.2.840.10008.1.2"):
        if spp == 3:
            im = Image.frombytes("RGB", (int(_first(meta, "00280011")), int(_first(meta, "00280010"))), raw)
        else:
            px = _grey(meta, raw)
            centre, width = _first(meta, "00281050"), _first(meta, "00281051")
            lo, hi = (float(centre) - float(width) / 2, float(centre) + float(width) / 2) if width else np.percentile(px, [1, 99])
            scaled = np.clip((px - lo) / max(hi - lo, 1e-6), 0, 1) * 255
            if _first(meta, "00280004") == "MONOCHROME1":
                scaled = 255 - scaled
            im = Image.fromarray(scaled.astype(np.uint8))
    else:
        try:
            im = Image.open(io.BytesIO(raw))
            im.load()
        except (UnidentifiedImageError, OSError) as e:
            raise PixelError("no preview for this compression") from e
    im.thumbnail((size, size))
    out = io.BytesIO()
    im.convert("RGB").save(out, "JPEG", quality=THUMB_QUALITY)
    return out.getvalue()

import io
import os
import re
import struct
from dataclasses import dataclass
from functools import lru_cache

from PIL import Image

from .bytecache import ByteCache
from .objstore import Location, ObjectStore

SIZES = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8, 17: 8, 18: 8}
INTS = {1: "B", 3: "H", 4: "I", 6: "b", 8: "h", 9: "i", 16: "Q", 17: "q", 18: "Q"}
WIDTH, HEIGHT, COMPRESSION, PHOTOMETRIC, DESCRIPTION = 256, 257, 259, 262, 270
X_RESOLUTION, RESOLUTION_UNIT = 282, 296
TILE_W, TILE_H, TILE_OFFSETS, TILE_COUNTS, JPEG_TABLES = 322, 323, 324, 325, 347
JPEG, JPEG_2000 = {7}, {33003, 33005, 34712}
RGB = 2
TILE_QUALITY = 85
OVERVIEW_MAX_TILES = 1024
# an Adobe marker saying "no colour transform": TIFF records RGB-coded JPEG in its own tags, a browser reads it from the stream
APP14_RGB = b"\xff\xee\x00\x0eAdobe\x00\x64\x00\x00\x00\x00\x00"


class SlideError(ValueError):
    pass


@dataclass(frozen=True)
class Level:
    width: int
    height: int
    tile_w: int
    tile_h: int
    offsets: tuple
    counts: tuple
    compression: int
    photometric: int
    tables: bytes | None

    @property
    def cols(self) -> int:
        return -(-self.width // self.tile_w)

    @property
    def rows(self) -> int:
        return -(-self.height // self.tile_h)


def is_tiff(head: bytes) -> bool:
    return head[:4] in (b"II*\0", b"MM\0*", b"II+\0", b"MM\0+")


BLOCK = 64 * 1024
_shared: dict = {"store": None, "cache": None}


def configure(store: ObjectStore, cache: ByteCache) -> None:
    _shared.update(store=store, cache=cache)


class FileSource:
    def __init__(self, path: str):
        self.fd = os.open(path, os.O_RDONLY)

    def read(self, offset: int, length: int) -> bytes:
        return os.pread(self.fd, length, offset)

    def close(self) -> None:
        os.close(self.fd)


# a slide in the object store: the small reads of the TIFF tags go through cached 64 KB blocks, tiles are read by exact range
class ObjectSource:
    def __init__(self, loc: Location):
        self.loc, self.store, self.cache = loc, _shared["store"], _shared["cache"]
        if self.store is None:
            raise SlideError("the bridge has no object store configured")
        self.size = self.store.size(loc)

    def _block(self, n: int) -> bytes:
        start = n * BLOCK
        return self.cache.get(f"{self.loc}#blk{n}", lambda: self.store.read(self.loc, start, min(self.size, start + BLOCK)))

    def read(self, offset: int, length: int) -> bytes:
        if length > BLOCK:
            return self.store.read(self.loc, offset, min(self.size, offset + length))
        first, last = offset // BLOCK, (offset + length - 1) // BLOCK
        data = b"".join(self._block(n) for n in range(first, last + 1))
        return data[offset - first * BLOCK: offset - first * BLOCK + length]

    def close(self) -> None:
        pass


def _source(where: str):
    if where.startswith("s3://"):
        bucket, key = where[5:].split("/", 1)
        return ObjectSource(Location(bucket, key))
    return FileSource(where)


class Slide:
    def __init__(self, where: str):
        self.src = _source(where)
        try:
            self._read()
        except (SlideError, struct.error, OSError, ValueError) as e:
            self.src.close()
            self.src = None
            raise e if isinstance(e, SlideError) else SlideError("the slide file is damaged or not a supported TIFF") from e

    def __del__(self):
        if getattr(self, "src", None) is not None:
            self.src.close()

    def _read(self) -> None:
        head = self.src.read(0, 16)
        if not is_tiff(head):
            raise SlideError("the file is not a TIFF whole-slide image (SVS or pyramidal TIFF)")
        self.order = "<" if head[:2] == b"II" else ">"
        self.big = head[2:4] in (b"+\0", b"\0+")
        self.word = "Q" if self.big else "I"
        offset = self._unpack(self.word, head, 8 if self.big else 4)
        levels, first, seen = [], None, set()
        while offset and offset not in seen and len(seen) < 64:
            seen.add(offset)
            tags, offset = self._ifd(offset)
            first = first or tags
            text = str(tags.get(DESCRIPTION, ""))
            if TILE_OFFSETS in tags and not re.search(r"\b(label|macro)\b", text, re.I):
                levels.append(self._level(tags))
        if not levels:
            raise SlideError("the TIFF has no tiled image levels, so it is not a whole-slide image")
        self.levels = sorted(levels, key=lambda lv: -lv.width)
        self.description = str(first.get(DESCRIPTION, ""))
        self.mpp = self._mpp(first)

    def _unpack(self, fmt: str, data: bytes, at: int = 0):
        return struct.unpack_from(self.order + fmt, data, at)[0]

    def _ifd(self, offset: int) -> tuple[dict, int]:
        count_fmt, count_size, entry = ("Q", 8, 20) if self.big else ("H", 2, 12)
        count = self._unpack(count_fmt, self.src.read(offset, count_size))
        raw = self.src.read(offset + count_size, count * entry + (8 if self.big else 4))
        inline = 8 if self.big else 4
        tags = {}
        for i in range(count):
            at = i * entry
            tag, typ = struct.unpack_from(self.order + "HH", raw, at)
            n = self._unpack(self.word, raw, at + 4)
            size = SIZES.get(typ, 1) * n
            value_at = at + 4 + inline
            data = raw[value_at:value_at + size] if size <= inline else self.src.read(self._unpack(self.word, raw, value_at), size)
            tags[tag] = self._value(typ, n, data)
        return tags, self._unpack(self.word, raw, count * entry)

    def _value(self, typ: int, n: int, data: bytes):
        if typ == 2:
            return data.rstrip(b"\0").decode("latin1")
        if typ in (5, 10):
            pairs = struct.unpack(f"{self.order}{2 * n}{'I' if typ == 5 else 'i'}", data)
            return tuple(a / b if b else 0.0 for a, b in zip(pairs[::2], pairs[1::2]))
        if typ in INTS:
            return struct.unpack(f"{self.order}{n}{INTS[typ]}", data)
        return data

    @staticmethod
    def _level(tags: dict) -> Level:
        def one(tag, default=None):
            v = tags.get(tag, default)
            return v[0] if isinstance(v, tuple) else v
        return Level(one(WIDTH), one(HEIGHT), one(TILE_W), one(TILE_H), tags[TILE_OFFSETS], tags[TILE_COUNTS],
                     one(COMPRESSION, 1), one(PHOTOMETRIC, RGB), tags.get(JPEG_TABLES) or None)

    @property
    def properties(self) -> dict[str, str]:
        # an Aperio description is "header|key = value|key = value…"
        return {k.strip(): v.strip() for k, v in re.findall(r"\|\s*([^=|]+?)\s*=\s*([^|]*)", self.description)}

    def _mpp(self, tags: dict) -> float | None:
        aperio = self.properties.get("MPP")
        if aperio:
            return float(aperio)
        res, unit = tags.get(X_RESOLUTION), (tags.get(RESOLUTION_UNIT) or (2,))[0]
        if res and res[0] > 0 and unit in (2, 3):
            return (25400 if unit == 2 else 10000) / res[0]
        return None

    def describe(self) -> dict:
        base = self.levels[0]
        props = self.properties
        magnification = props.get("AppMag")
        return {
            "width": base.width, "height": base.height, "mpp": self.mpp,
            "magnification": float(magnification) if magnification else None,
            "scanner": "Aperio" if self.description.startswith("Aperio") else None,
            "scanned": props.get("Date"),
            "levels": [{"width": lv.width, "height": lv.height, "tile": [lv.tile_w, lv.tile_h]} for lv in self.levels],
        }

    def raw_tile(self, level: int, col: int, row: int) -> tuple[Level, bytes]:
        if not 0 <= level < len(self.levels):
            raise SlideError("no such level")
        lv = self.levels[level]
        if not (0 <= col < lv.cols and 0 <= row < lv.rows):
            raise SlideError("no such tile")
        i = row * lv.cols + col
        return lv, self.src.read(lv.offsets[i], lv.counts[i]) if lv.counts[i] else b""

    def image(self, level: int, col: int, row: int) -> Image.Image:
        lv, data = self.raw_tile(level, col, row)
        if not data:
            return Image.new("RGB", (lv.tile_w, lv.tile_h), "white")
        if lv.compression in JPEG or lv.compression in JPEG_2000:
            with Image.open(io.BytesIO(browser_jpeg(lv, data) if lv.compression in JPEG else data)) as im:
                return im.convert("RGB")
        raise SlideError(f"slides compressed with TIFF code {lv.compression} are not supported yet")


def browser_jpeg(lv: Level, data: bytes) -> bytes:
    if lv.tables:
        # the shared tables end with EOI and the tile starts with SOI: one stream needs neither in the middle
        data = lv.tables[:-2] + data[2:]
    return data[:2] + APP14_RGB + data[2:] if lv.photometric == RGB else data


@lru_cache(maxsize=16)
def open_slide(path: str) -> Slide:
    return Slide(path)


def tile(path: str, level: int, col: int, row: int) -> bytes:
    cache = _shared["cache"]
    if cache is None:
        return _tile(path, level, col, row)
    # tiles share the bridge's one size-capped cache, so a big slide cannot grow memory without bound
    return cache.get(f"{path}@{level}/{col}/{row}", lambda: _tile(path, level, col, row))


def _tile(path: str, level: int, col: int, row: int) -> bytes:
    s = open_slide(path)
    lv, data = s.raw_tile(level, col, row)
    # JPEG tiles go to the browser as they are; anything else is decoded here and sent as JPEG
    if data and lv.compression in JPEG:
        return browser_jpeg(lv, data)
    out = io.BytesIO()
    s.image(level, col, row).save(out, "JPEG", quality=TILE_QUALITY)
    return out.getvalue()


@lru_cache(maxsize=64)
def overview(path: str, size: int) -> bytes:
    s = open_slide(path)
    k = len(s.levels) - 1
    lv = s.levels[k]
    if lv.cols * lv.rows > OVERVIEW_MAX_TILES:
        raise SlideError("the slide has no small level to build an overview from")
    canvas = Image.new("RGB", (lv.width, lv.height), "white")
    for row in range(lv.rows):
        for col in range(lv.cols):
            canvas.paste(s.image(k, col, row), (col * lv.tile_w, row * lv.tile_h))
    canvas.thumbnail((size, size))
    out = io.BytesIO()
    canvas.save(out, "JPEG", quality=TILE_QUALITY)
    return out.getvalue()

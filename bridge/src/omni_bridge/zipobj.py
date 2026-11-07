import struct
import zlib
from dataclasses import dataclass

from .objstore import Location, ObjectStore

END_RECORD = b"PK\x05\x06"
CENTRAL = b"PK\x01\x02"
LOCAL = b"PK\x03\x04"
END_RECORD_MAX = 22 + 65535
STORED, DEFLATED = 0, 8
LOCAL_SLACK = 1024


class ZipError(ValueError):
    pass


@dataclass(frozen=True)
class Member:
    name: str
    method: int
    compressed: int
    size: int
    header: int

    def as_dict(self, data_offset: int) -> dict:
        return {"name": self.name, "method": self.method, "compressed": self.compressed, "size": self.size, "offset": data_offset}


def is_zip(head: bytes) -> bool:
    return head[:4] == LOCAL


# a zip keeps its table of contents at the end: two small reads list every file without downloading the archive
def members(store: ObjectStore, loc: Location, size: int) -> list[Member]:
    tail_start = max(0, size - END_RECORD_MAX)
    tail = store.read(loc, tail_start, size)
    at = tail.rfind(END_RECORD)
    if at < 0 or at + 22 > len(tail):
        raise ZipError("the zip archive has no end record: it is damaged or truncated")
    _, _, _, _, count, cd_size, cd_offset, _ = struct.unpack("<IHHHHIIH", tail[at:at + 22])
    if count == 0xFFFF or cd_offset == 0xFFFFFFFF or cd_size == 0xFFFFFFFF:
        raise ZipError("zip64 archives (over 4 GB or 65,535 files) are not supported")
    cd = store.read(loc, cd_offset, cd_offset + cd_size)
    out, p = [], 0
    while p + 46 <= len(cd) and cd[p:p + 4] == CENTRAL:
        method = struct.unpack("<H", cd[p + 10:p + 12])[0]
        compressed, plain = struct.unpack("<II", cd[p + 20:p + 28])
        name_len, extra_len, comment_len = struct.unpack("<HHH", cd[p + 28:p + 34])
        header = struct.unpack("<I", cd[p + 42:p + 46])[0]
        name = cd[p + 46:p + 46 + name_len].decode("utf-8", "replace")
        p += 46 + name_len + extra_len + comment_len
        if not name.endswith("/"):
            out.append(Member(name, method, compressed, plain, header))
    if count and p == 0:
        raise ZipError("the zip table of contents could not be read")
    return out


def _inflate(member: Member, raw: bytes) -> bytes:
    if member.method == STORED:
        return raw
    if member.method == DEFLATED:
        try:
            return zlib.decompress(raw, -15)
        except zlib.error as e:
            raise ZipError(f"{member.name} in the zip is damaged") from e
    raise ZipError(f"{member.name} uses zip compression method {member.method}; only stored and deflate are supported")


# one ranged read per file: its local header and its bytes; returns the file and where its bytes start in the archive
def read_member(store: ObjectStore, loc: Location, member: Member, object_size: int) -> tuple[bytes, int]:
    want = 30 + len(member.name.encode()) + LOCAL_SLACK + member.compressed
    chunk = store.read(loc, member.header, min(object_size, member.header + want))
    if chunk[:4] != LOCAL:
        raise ZipError(f"{member.name}: the zip local header is missing")
    name_len, extra_len = struct.unpack("<HH", chunk[26:30])
    start = 30 + name_len + extra_len
    if start + member.compressed > len(chunk):
        chunk = chunk[:start] + store.read(loc, member.header + start, member.header + start + member.compressed)
    return _inflate(member, chunk[start:start + member.compressed]), member.header + start


def read_stored(store: ObjectStore, loc: Location, info: dict) -> bytes:
    raw = store.read(loc, info["offset"], info["offset"] + info["compressed"])
    return _inflate(Member(info["name"], info["method"], info["compressed"], info["size"], 0), raw)

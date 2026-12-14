import io
import tarfile
import zipfile
from dataclasses import dataclass

from ..storage.objstore import Location, ObjectMissing, ObjectStore

COMPRESSED_TAR_MAGIC = (b"\xfd7zXZ\x00", b"\x1f\x8b", b"BZh")


class RepackError(ValueError):
    pass


def is_tar(head: bytes) -> bool:
    return head.startswith(COMPRESSED_TAR_MAGIC) or head[257:262] == b"ustar"


def tar_to_zip(data: bytes, max_members: int, max_bytes: int) -> bytes:
    out = io.BytesIO()
    members = total = 0
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:*") as tar, zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
            for m in tar:
                if not m.isfile():
                    continue
                members, total = members + 1, total + m.size
                if members > max_members or total > max_bytes:
                    raise RepackError(f"archive too large: more than {max_members} files or {max_bytes} bytes unpacked")
                z.writestr(m.name, tar.extractfile(m).read())
    except (tarfile.TarError, EOFError, OSError) as e:
        raise RepackError(f"not a readable tar archive: {e}") from e
    if not members:
        raise RepackError("the tar archive contains no files")
    return out.getvalue()


@dataclass(frozen=True)
class Repacker:
    store: ObjectStore
    bucket: str
    prefix: str

    def target(self, loc: Location) -> Location:
        return Location(self.bucket, f"{self.prefix}/{loc.bucket}/{loc.key}.zip")

    def as_zip(self, reader: ObjectStore, loc: Location, max_members: int, max_bytes: int) -> Location:
        zipped = self.target(loc)
        try:
            reader.size(zipped)
        except ObjectMissing:
            self.store.write(zipped, tar_to_zip(reader.read(loc), max_members, max_bytes), "application/zip")
        return zipped

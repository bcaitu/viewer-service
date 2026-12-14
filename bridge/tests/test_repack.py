import io
import tarfile
import zipfile

import pytest

from viewer_service.registration.repack import RepackError, is_tar, tar_to_zip


def tar_bytes(mode: str, files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode=mode) as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
        link = tarfile.TarInfo("link")
        link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
        tar.addfile(link)
    return buf.getvalue()


@pytest.mark.parametrize("mode", ["w", "w:gz", "w:xz", "w:bz2"])
def test_every_tar_becomes_a_zip_of_its_files_only(mode):
    data = tar_bytes(mode, {"MRI/1.dcm": b"a" * 10, "MRI/2.dcm": b"b" * 20})
    assert is_tar(data[:4096])
    with zipfile.ZipFile(io.BytesIO(tar_to_zip(data, 10, 100))) as z:
        assert {i.filename: i.file_size for i in z.infolist()} == {"MRI/1.dcm": 10, "MRI/2.dcm": 20}
        assert all(i.compress_type == zipfile.ZIP_STORED for i in z.infolist())


def test_limits_and_garbage_are_refused():
    data = tar_bytes("w:xz", {"a": b"x" * 60, "b": b"y" * 60})
    with pytest.raises(RepackError):
        tar_to_zip(data, 1, 1000)
    with pytest.raises(RepackError):
        tar_to_zip(data, 10, 100)
    with pytest.raises(RepackError):
        tar_to_zip(b"\x1f\x8b not really gzip", 10, 100)
    assert not is_tar(b"PK\x03\x04")

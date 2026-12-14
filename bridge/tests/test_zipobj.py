import io
import zipfile

import pytest

from viewer_service.storage.objstore import Location
from viewer_service.storage.zipobj import ZipError, members, read_member, read_stored

LOC = Location("b", "result.zip")


def archive(entries: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for i, (name, data) in enumerate(entries.items()):
            z.writestr(name, data, compress_type=zipfile.ZIP_DEFLATED if i % 2 else zipfile.ZIP_STORED)
    return buf.getvalue()


def test_lists_and_reads_every_file_without_the_whole_archive(fake_store):
    entries = {"output_ct/dicom/a.dcm": b"A" * 5000, "output_ct/срез 2.dcm": b"B" * 70000, "mesh/metadata.json": b"{}"}
    store = fake_store({LOC.key: archive(entries)})
    found = members(store, LOC, store.size(LOC))
    assert [m.name for m in found] == list(entries)
    for m in found:
        data, offset = read_member(store, LOC, m, store.size(LOC))
        assert data == entries[m.name]
        assert read_stored(store, LOC, m.as_dict(offset)) == entries[m.name]
    assert store.reads <= 2 + 2 * len(entries) + len(entries)


def test_a_truncated_archive_is_refused(fake_store):
    data = archive({"a.dcm": b"x" * 100})
    store = fake_store({LOC.key: data[:-30]})
    with pytest.raises(ZipError):
        members(store, LOC, len(data) - 30)

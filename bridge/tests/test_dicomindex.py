import pytest

from omni_bridge.dicomindex import index
from omni_bridge.objstore import Location
from omni_bridge.pixels import frame, thumbnail
from omni_bridge.bytecache import ByteCache


def served(data, fake_store, number):
    entry = index(data)
    row = {**entry, "location": {"bucket": "b", "key": "x.dcm"}}
    return frame(fake_store({"x.dcm": data}), ByteCache(10**7), row, number)


@pytest.mark.parametrize("frames", [1, 3])
def test_native_frames_are_read_by_their_byte_range(make_dicom, fake_store, frames):
    data, parts = make_dicom(frames=frames)
    for n, part in enumerate(parts, start=1):
        got, ts = served(data, fake_store, n)
        assert got == part and ts == "1.2.840.10008.1.2.1"


@pytest.mark.parametrize("frames", [1, 2])
def test_compressed_frames_come_out_as_their_fragments(make_dicom, fake_store, frames):
    data, parts = make_dicom(frames=frames, compressed=True)
    for n, part in enumerate(parts, start=1):
        got, ts = served(data, fake_store, n)
        assert got.rstrip(b"\x00") == part.rstrip(b"\x00") and ts == "1.2.840.10008.1.2.4.50"


def test_metadata_has_no_pixels_and_invalid_uids_are_repaired(make_dicom):
    data, _ = make_dicom(sop="1.2.03.4")
    entry = index(data)
    assert "7FE00010" not in entry["metadata"]
    assert entry["metadata"]["00020010"]["Value"] == ["1.2.840.10008.1.2.1"]
    assert entry["repaired_uids"]["1.2.03.4"] == entry["sop_uid"] == entry["metadata"]["00080018"]["Value"][0]


def test_a_frame_that_does_not_exist_is_refused(make_dicom, fake_store):
    data, _ = make_dicom(frames=2)
    with pytest.raises(ValueError):
        served(data, fake_store, 3)


def test_a_preview_is_a_jpeg(make_dicom, fake_store):
    data, _ = make_dicom()
    row = {**index(data), "location": {"bucket": "b", "key": "x.dcm"}}
    assert thumbnail(fake_store({"x.dcm": data}), ByteCache(10**7), row, 96)[:2] == b"\xff\xd8"

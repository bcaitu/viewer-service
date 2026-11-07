import io

import numpy as np
import pydicom
import pytest
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate
from pydicom.uid import ExplicitVRLittleEndian, JPEGBaseline8Bit, generate_uid

from omni_bridge.objstore import Location


class FakeStore:
    """An object store held in memory: the same size/read calls the bridge makes, counted."""

    def __init__(self, objects: dict[str, bytes]):
        self.objects = objects
        self.reads = 0

    def size(self, loc: Location) -> int:
        return len(self.objects[loc.key])

    def read(self, loc: Location, start: int | None = None, end: int | None = None) -> bytes:
        self.reads += 1
        data = self.objects[loc.key]
        return data if start is None else data[start:end]


def dicom(frames: int = 1, compressed: bool = False, sop: str | None = None) -> tuple[bytes, list[bytes]]:
    ds = Dataset()
    ds.file_meta = FileMetaDataset()
    ds.file_meta.TransferSyntaxUID = JPEGBaseline8Bit if compressed else ExplicitVRLittleEndian
    ds.file_meta.MediaStorageSOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
    ds.SOPClassUID = "1.2.840.10008.5.1.4.1.1.2"
    ds.SOPInstanceUID = sop or generate_uid()
    ds.file_meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    ds.StudyInstanceUID, ds.SeriesInstanceUID = generate_uid(), generate_uid()
    ds.Modality, ds.Rows, ds.Columns, ds.SamplesPerPixel = "CT", 4, 5, 1
    ds.PhotometricInterpretation, ds.BitsAllocated, ds.BitsStored, ds.HighBit, ds.PixelRepresentation = "MONOCHROME2", 16, 16, 15, 0
    if frames > 1:
        ds.NumberOfFrames = frames
    if compressed:
        ds.BitsAllocated, ds.BitsStored, ds.HighBit = 8, 8, 7
        parts = [bytes([0xFF, 0xD8, k, 0xFF, 0xD9]) * (k + 1) for k in range(frames)]
        ds.PixelData = encapsulate(parts, has_bot=True)
        ds["PixelData"].VR = "OB"
    else:
        pixels = np.arange(frames * 20, dtype=np.uint16).reshape(frames, 4, 5)
        parts = [p.tobytes() for p in pixels]
        ds.PixelData = b"".join(parts)
    out = io.BytesIO()
    ds.save_as(out, enforce_file_format=True)
    return out.getvalue(), parts


@pytest.fixture
def make_dicom():
    return dicom


@pytest.fixture
def fake_store():
    return FakeStore

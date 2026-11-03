import io
from collections import Counter

import numpy as np
import pydicom

SEG_SOP_CLASS = "1.2.840.10008.5.1.4.1.1.66.4"
# the same rule as the CT pipeline (scipy.ndimage.label defaults): face-connected voxels, at least 30 of them
MIN_VOXELS = 30
NEIGHBOURS = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]


class SegError(ValueError):
    pass


def _group(ds, per_frame, name):
    for groups in (ds.get("SharedFunctionalGroupsSequence"), per_frame):
        if groups and name in groups[0]:
            return groups[0][name][0]
    raise SegError(f"the segmentation has no {name}")


def _components(voxels: set) -> list[list[tuple]]:
    left, found = set(voxels), []
    while left:
        seed = left.pop()
        comp = [seed]
        for k, r, c in comp:
            for dk, dr, dc in NEIGHBOURS:
                n = (k + dk, r + dr, c + dc)
                if n in left:
                    left.remove(n)
                    comp.append(n)
        found.append(comp)
    return found


def _hull(points: np.ndarray) -> np.ndarray:
    pts = np.unique(points, axis=0)
    if len(pts) < 3:
        return pts
    pts = pts[np.lexsort((pts[:, 1], pts[:, 0]))]

    def half(seq):
        out = []
        for q in seq:
            while len(out) >= 2 and ((out[-1][0] - out[-2][0]) * (q[1] - out[-2][1])
                                     - (out[-1][1] - out[-2][1]) * (q[0] - out[-2][0])) <= 0:
                out.pop()
            out.append(q)
        return out

    lower, upper = half(pts), half(pts[::-1])
    return np.array(lower[:-1] + upper[:-1])


def _axes(points: np.ndarray, pixel: float) -> tuple[float, float]:
    # RECIST style on one slice: the longest diameter, and the widest extent at right angles to it
    if len(points) < 2:
        return pixel, pixel
    hull = _hull(points)
    d = hull[:, None, :] - hull[None, :, :]
    dist = np.hypot(d[..., 0], d[..., 1])
    i, j = np.unravel_index(dist.argmax(), dist.shape)
    axis = (hull[j] - hull[i]) / max(dist[i, j], 1e-9)
    across = points @ np.array([-axis[1], axis[0]])
    # voxel centres sit half a voxel inside the lesion edge on each side
    return float(dist[i, j]) + pixel, float(across.max() - across.min()) + pixel


def lesions(data: bytes) -> tuple[list[dict], int, dict]:
    ds = pydicom.dcmread(io.BytesIO(data))
    if ds.SOPClassUID != SEG_SOP_CLASS:
        raise SegError("not a DICOM segmentation")
    frames = ds.pixel_array
    frames = frames[None] if frames.ndim == 2 else frames
    per = ds.PerFrameFunctionalGroupsSequence
    iop = [float(v) for v in _group(ds, per, "PlaneOrientationSequence").ImageOrientationPatient]
    row_dir, col_dir = np.array(iop[:3]), np.array(iop[3:])
    normal = np.cross(row_dir, col_dir)
    measures = _group(ds, per, "PixelMeasuresSequence")
    d_row, d_col = (float(v) for v in measures.PixelSpacing)

    positions = [np.array([float(v) for v in f.PlanePositionSequence[0].ImagePositionPatient]) for f in per]
    depth = [float(p @ normal) for p in positions]
    distinct = sorted(set(round(d, 3) for d in depth))
    gaps = [b - a for a, b in zip(distinct, distinct[1:]) if b - a > 1e-3]
    spacing = float(measures.get("SpacingBetweenSlices") or (min(gaps) if gaps else ds.get("SliceThickness") or 1.0))
    ks = [round((d - distinct[0]) / spacing) for d in depth]

    by_segment: dict[int, set] = {}
    origin_of: dict[int, np.ndarray] = {}
    source_of: dict[tuple, str] = {}
    shared = ds.get("SharedFunctionalGroupsSequence")
    shared_segment = shared[0].get("SegmentIdentificationSequence") if shared else None
    for i, f in enumerate(per):
        # a one-segment file may name its segment once, in the shared group
        ident = f.get("SegmentIdentificationSequence") or shared_segment
        seg_no = int(ident[0].ReferencedSegmentNumber) if ident else 1
        origin_of[ks[i]] = positions[i]
        try:
            source_of[(seg_no, ks[i])] = str(f.DerivationImageSequence[0].SourceImageSequence[0].ReferencedSOPInstanceUID)
        except (AttributeError, IndexError, KeyError):
            pass
        rows, cols = np.nonzero(frames[i])
        by_segment.setdefault(seg_no, set()).update(zip([ks[i]] * len(rows), rows.tolist(), cols.tolist()))

    names = {int(s.SegmentNumber): str(s.get("SegmentLabel") or s.get("SegmentDescription") or "lesion")
             for s in ds.get("SegmentSequence", [])}
    pad = np.abs(row_dir) * d_col + np.abs(col_dir) * d_row + np.abs(normal) * spacing
    voxel_mm3 = d_row * d_col * spacing
    found, specks = [], 0
    for seg_no, voxels in sorted(by_segment.items()):
        for comp in _components(voxels):
            if len(comp) < MIN_VOXELS:
                specks += 1
                continue
            volume = len(comp) * voxel_mm3 / 1000
            k, r, c = (np.array(x) for x in zip(*comp))
            world = (np.stack([origin_of[int(x)] for x in k]) + np.outer(c * d_col, row_dir) + np.outer(r * d_row, col_dir))
            lo, hi = world.min(axis=0), world.max(axis=0)
            widest = Counter(k.tolist()).most_common(1)[0][0]
            on = k == widest
            rc, cc = r[on].mean(), c[on].mean()
            in_plane = np.stack([c[on] * d_col, r[on] * d_row], axis=1).astype(float)
            long_mm, short_mm = _axes(in_plane, (d_row + d_col) / 2)
            nearest = np.argmin(np.where(on, (r - rc) ** 2 + (c - cc) ** 2, np.inf))
            found.append({
                "segment": seg_no,
                "label": names.get(seg_no, "lesion"),
                "voxels": len(comp),
                "volume_cm3": round(volume, 4),
                "extent_mm": [round(float(x), 1) for x in hi - lo + pad],
                "box_lps": {"lo": [round(float(x), 2) for x in lo - pad / 2], "hi": [round(float(x), 2) for x in hi + pad / 2]},
                "focus_lps": [round(float(x), 2) for x in world[nearest]],
                "slices": len(set(k.tolist())),
                "long_axis_mm": round(long_mm, 1),
                "short_axis_mm": round(short_mm, 1),
                "source_sop": source_of.get((seg_no, widest)),
            })
    found.sort(key=lambda x: -x["voxels"])
    model = {"name": str(ds.get("ManufacturerModelName") or ds.get("SeriesDescription") or "segmentation"),
             "version": str(ds.get("SoftwareVersions") or "")}
    return found, specks, {"model": model, "seg_sop_instance_uid": str(ds.SOPInstanceUID),
                           "seg_series_uid": str(ds.SeriesInstanceUID)}

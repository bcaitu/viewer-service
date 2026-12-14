import io
import re

import numpy as np
import pydicom

from . import findings_json, pipeline

SEG_SOP_CLASS = "1.2.840.10008.5.1.4.1.1.66.4"
MIN_VOXELS = 30
NEIGHBOURS = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
PLACEHOLDER_NAMES = {"", "model", "manufacturer", "unknown", "none", "segmentation"}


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
    if len(points) < 2:
        return pixel, pixel
    hull = _hull(points)
    d = hull[:, None, :] - hull[None, :, :]
    dist = np.hypot(d[..., 0], d[..., 1])
    i, j = np.unravel_index(dist.argmax(), dist.shape)
    axis = (hull[j] - hull[i]) / max(dist[i, j], 1e-9)
    across = points @ np.array([-axis[1], axis[0]])
    return float(dist[i, j]) + pixel, float(across.max() - across.min()) + pixel


def _largest_piece(k: np.ndarray, r: np.ndarray, c: np.ndarray) -> np.ndarray:
    best: list[int] = []
    for slice_k in np.unique(k):
        idx = np.flatnonzero(k == slice_k)
        if len(idx) <= len(best):
            continue
        cell = {(int(r[n]), int(c[n])): int(n) for n in idx}
        while cell:
            start, first = cell.popitem()
            piece, todo = [first], [start]
            while todo:
                y, x = todo.pop()
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        n = cell.pop((y + dy, x + dx), None)
                        if n is not None:
                            piece.append(n)
                            todo.append((y + dy, x + dx))
            if len(piece) > len(best):
                best = piece
    return np.array(best)


def lesions(data: bytes, whole: bool = False) -> tuple[list[dict], int, dict]:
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
        for comp in [sorted(voxels)] if whole else _components(voxels):
            if len(comp) < MIN_VOXELS and not whole:
                specks += 1
                continue
            volume = len(comp) * voxel_mm3 / 1000
            k, r, c = (np.array(x) for x in zip(*comp))
            world = (np.stack([origin_of[int(x)] for x in k]) + np.outer(c * d_col, row_dir) + np.outer(r * d_row, col_dir))
            lo, hi = world.min(axis=0), world.max(axis=0)
            piece = _largest_piece(k, r, c)
            widest = int(k[piece[0]])
            on = np.zeros(len(k), dtype=bool)
            on[piece] = True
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
    referenced = ds.get("ReferencedSeriesSequence")
    return found, specks, {"model": _model(ds), "seg_sop_instance_uid": str(ds.SOPInstanceUID),
                           "seg_series_uid": str(ds.SeriesInstanceUID),
                           "referenced_series_uid": str(referenced[0].SeriesInstanceUID) if referenced else None}


def _model(ds) -> dict:
    algorithms = [str(s.get("SegmentAlgorithmName") or "") for s in ds.get("SegmentSequence", [])]
    candidates = [str(ds.get("ManufacturerModelName") or ""), *algorithms, str(ds.get("SeriesDescription") or "")]
    name = next((n for n in candidates if n.strip().lower() not in PLACEHOLDER_NAMES), "segmentation")
    return {"name": name, "version": str(ds.get("SoftwareVersions") or "")}


def _signature(lesions: list[dict]) -> tuple:
    return tuple(sorted((x["label"], x["voxels"], *x["box_lps"]["lo"], *x["box_lps"]["hi"]) for x in lesions))


def _precontrast(meta: dict, descriptions: dict[str, str]) -> bool:
    words = re.split(r"[^a-z]+", descriptions.get(meta.get("referenced_series_uid") or "", "").lower())
    return "pre" in words or "precontrast" in words


def _distinct(segmentations: list, descriptions: dict[str, str]) -> tuple[list, list]:
    kept: dict[tuple, tuple] = {}
    repeated = []
    for item in sorted(segmentations, key=lambda s: _precontrast(s[2], descriptions)):
        key = _signature(item[0])
        if key in kept:
            repeated.append(item)
        else:
            kept[key] = item
    return list(kept.values()), repeated


def findings_of(segmentations: list, metadata: dict | None, modality: str, descriptions: dict[str, str],
                answer: dict | None = None) -> tuple[dict, dict, list[dict], list[str]]:
    segmentations, repeated = _distinct(segmentations, descriptions)
    nodes = findings_json.nodes_by_segment(answer) if answer else {}
    findings, specks, paired = [], 0, 0
    for lesions_, n_specks, meta in segmentations:
        specks += n_specks
        paired += findings_json.enrich(lesions_, nodes) if answer else pipeline.enrich(lesions_, metadata)
        for lesion in lesions_:
            keys = ("volume_cm3", "extent_mm", "box_lps", "focus_lps", "slices", "voxels", "long_axis_mm", "short_axis_mm")
            geometry = {k: lesion[k] for k in keys}
            if lesion.get("pipeline"):
                geometry["pipeline"] = lesion["pipeline"]
            geometry["flags"] = pipeline.flags(lesion, modality)
            findings.append({
                "n": len(findings) + 1, "sop_instance_uid": lesion["source_sop"] or meta["seg_sop_instance_uid"],
                "frame": 1, "label": lesion["label"], "class_id": lesion["segment"], "confidence": None,
                "kind": "mask3d", "geometry": {**geometry, "seg_series_uid": meta["seg_series_uid"]},
            })
    seg_model = segmentations[0][2]["model"]
    model = findings_json.model_of(answer, seg_model) if answer else pipeline.model_of(metadata, seg_model)
    warnings = findings_json.notes(answer) if answer else []
    if specks:
        warnings.append(f"{specks} specks smaller than {MIN_VOXELS} voxels are counted but not listed")
    if repeated:
        warnings.append(f"The AI sent the same segmentation for {len(repeated) + 1} series; its lesions are listed once")
    if not model.get("version"):
        warnings.append("The AI result does not record its model version, so decisions cannot be traced to a model")
    if (metadata or answer) and paired < len(findings):
        warnings.append(f"Only {paired} of {len(findings)} lesions matched the pipeline's node list")
    if answer:
        seen = {f["class_id"] for f in findings}
        missing = sorted(n["finding_id"] for s, n in nodes.items() if s not in seen)
        if missing:
            warnings.append(f"The AI lists {', '.join(missing)} but the segmentation has no voxels for them")
    raw = {"segmentations": [meta for _, _, meta in segmentations], "lesions": len(findings), "specks": specks,
           "pipeline_nodes": paired, "repeated_segmentations": [meta["seg_sop_instance_uid"] for _, _, meta in repeated]}
    return model, raw, findings, warnings

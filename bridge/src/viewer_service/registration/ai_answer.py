CONFIDENCE_KEYS = ("confidence", "score", "conf", "probability", "prob")
LABEL_KEYS = ("class_name", "label", "name", "class")
EDGE_TOLERANCE = 0.02
DUPLICATE_IOU = 0.9


def _first(d: dict, keys: tuple[str, ...]):
    lowered = {k.lower(): v for k, v in d.items()}
    return next((lowered[k] for k in keys if lowered.get(k) is not None), None)


def _iou(a: list[float], b: list[float]) -> float:
    w = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    h = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = w * h
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def _confidence(det: dict) -> float | None:
    value = _first(det, CONFIDENCE_KEYS)
    if value is None:
        return None
    value = float(value)
    return value / 100 if value > 1 else value


def heatmaps(result: dict) -> list[tuple[str | None, object, float | None]]:
    out = []
    for item in _first(result, ("heatmapsdetails",)) or []:
        value = _first(item, ("heatmap",)) or item
        out.append((_first(item, ("fileid",)), value, _confidence(value) if isinstance(value, dict) else None))
    return out


def boxes(result: dict, files: dict[str, dict], labels: dict[str, str]) -> tuple[list[dict], list[str], list[str]]:
    details = _first(result, ("detectionsdetails",))
    if not isinstance(details, list):
        if isinstance(_first(result, ("heatmapsdetails",)), list):
            return [], [], []
        return [], ["the AI result has no DetectionsDetails or HeatmapsDetails list"], []
    findings, problems, warnings = [], [], []
    for item in details:
        file_id = _first(item, ("fileid",))
        f = files.get(file_id)
        if f is None:
            problems.append(f"FileId {file_id} was not uploaded to this study")
            continue
        rows, cols = f["rows"], f["columns"]
        for det in _first(item, ("detections",)) or []:
            try:
                box = [float(det[k]) for k in ("x1", "y1", "x2", "y2")]
            except (KeyError, TypeError, ValueError):
                problems.append(f"FileId {file_id}: a detection has no numeric x1, y1, x2, y2")
                continue
            if box[2] <= box[0] or box[3] <= box[1]:
                problems.append(f"FileId {file_id}: box {box} has no area")
                continue
            if cols and rows:
                tol_x, tol_y = cols * EDGE_TOLERANCE, rows * EDGE_TOLERANCE
                if box[0] < -tol_x or box[1] < -tol_y or box[2] > cols + tol_x or box[3] > rows + tol_y:
                    problems.append(
                        f"FileId {file_id}: box {[round(v, 1) for v in box]} lies outside the "
                        f"{cols} x {rows} image, so it was computed on a different or resized image"
                    )
                    continue
            class_id = det.get("class_id")
            label = _first(det, LABEL_KEYS) or labels.get(str(class_id)) or (f"class {class_id}" if class_id is not None else "finding")
            findings.append({
                "n": len(findings) + 1,
                "file_id": file_id,
                "sop_instance_uid": f["sop_instance_uid"],
                "frame": int(det.get("frame") or 1),
                "box": box,
                "label": str(label),
                "class_id": int(class_id) if class_id is not None else None,
                "confidence": _confidence(det),
                "ai_finding_id": det.get("finding_id"),
            })
    for i, a in enumerate(findings):
        for b in findings[i + 1:]:
            if a["sop_instance_uid"] == b["sop_instance_uid"] and _iou(a["box"], b["box"]) >= DUPLICATE_IOU:
                warnings.append(
                    f"findings {a['n']} and {b['n']} overlap {_iou(a['box'], b['box']):.0%} on the same image: "
                    "probably one lesion reported twice"
                )
    return findings, problems, warnings

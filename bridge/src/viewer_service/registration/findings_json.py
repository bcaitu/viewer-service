import base64

CONGLOMERATE = "_CONGLOMERATE"
MODEL_KEYS = ("name", "version", "preprocessing")


def output_names(answer: dict) -> set[str]:
    return {f["name"] for f in answer.get("files") or []}


def heatmap_name(answer: dict) -> str | None:
    return (answer.get("heatmap") or {}).get("file")


def model_of(answer: dict, seg_header: dict | None = None) -> dict[str, str]:
    m = answer["model"]
    out = {k: str(m[k]) for k in MODEL_KEYS if m.get(k)}
    if m.get("weights"):
        out["weights"] = ", ".join(f"{name} {digest[:12]}" for name, digest in sorted(m["weights"].items()))
    header = " ".join(v for v in ((seg_header or {}).get("name"), (seg_header or {}).get("version")) if v)
    if header:
        out["seg_header"] = header
    return out


def notes(answer: dict) -> list[str]:
    out = []
    for w in answer.get("warnings") or []:
        where = f"{w['finding']}: " if w.get("finding") else ""
        out.append(f"{where}{w.get('message') or w.get('code')}")
    return out


def as_detections(answer: dict) -> dict:
    by_file: dict[str, list] = {}
    for f in answer.get("findings") or []:
        if f.get("box") is None:
            continue
        x1, y1, x2, y2 = f["box"]
        det = {"x1": x1, "y1": y1, "x2": x2, "y2": y2, "label": f["label"], "finding_id": f["id"]}
        if f.get("confidence") is not None:
            det["confidence"] = f["confidence"]
        by_file.setdefault(f["file_id"], []).append(det)
    return {"DetectionsDetails": [{"FileId": k, "Detections": v} for k, v in by_file.items()]}


def as_heatmap(answer: dict, image: bytes) -> dict:
    return {"HeatmapsDetails": [{"FileId": answer["heatmap"]["file_id"], "Heatmap": base64.b64encode(image).decode()}]}


def _conglomerates(answer: dict) -> set[str]:
    return {w["finding"] for w in answer.get("warnings") or [] if w.get("finding") and w.get("code", "").endswith(CONGLOMERATE)}


def nodes_by_segment(answer: dict) -> dict[int, dict]:
    merged = _conglomerates(answer)
    out = {}
    for f in answer.get("findings") or []:
        if f.get("segment") is None:
            continue
        m, a = f.get("measurements") or {}, f.get("attributes") or {}
        node = {"finding_id": f["id"], "label": f["label"], **{k: m[k] for k in ("short_axis_mm", "long_axis_mm", "mean_hu") if k in m}}
        if "station" in a:
            node["station_code"] = a["station"]
        if "station_name" in a:
            node["station_desc"] = a["station_name"]
        if "size_category" in a:
            node["category"] = a["size_category"]
        if "sub_node_count" in a:
            node["sub_node_count"] = a["sub_node_count"]
        if f.get("low_confidence") is not None:
            node["is_low_confidence"] = f["low_confidence"]
        if f["id"] in merged:
            node["is_conglomerate"] = True
        out[int(f["segment"])] = node
    return out


def enrich(lesions: list[dict], nodes: dict[int, dict]) -> int:
    matched = 0
    for lesion in lesions:
        node = nodes.get(lesion["segment"])
        if node is not None:
            lesion["pipeline"] = {k: v for k, v in node.items() if k != "label"}
            lesion["label"] = node["label"]
            matched += 1
    return matched

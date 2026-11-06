import json

# fields the CT pipeline writes per node in mesh/metadata.json, next to its SEG
KEEP = ("short_axis_mm", "long_axis_mm", "station_code", "station_desc", "is_conglomerate", "sub_node_count",
        "is_low_confidence", "category", "tier", "mean_hu")
AXES = ("x_mm", "y_mm", "z_mm")
# no single lymph node has a short axis this large; a bigger one is merged nodes or a segmentation along vessels
NODE_SHORT_AXIS_LIMIT_MM = 30


def read_metadata(parts: list[tuple[str, bytes]]) -> dict | None:
    for name, blob in parts:
        if not name.endswith("metadata.json"):
            continue
        try:
            data = json.loads(blob)
        except ValueError:
            continue
        if isinstance(data, dict) and isinstance(data.get("nodes"), list):
            return data
    return None


def _distance(node: dict, point: list[float]) -> float:
    c = node.get("centroid_mm") or {}
    return sum((float(c.get(k, 0)) - point[i]) ** 2 for i, k in enumerate(AXES))


# the pipeline and the bridge count the same voxels, so equal counts pair a lesion with its node
def enrich(lesions: list[dict], metadata: dict | None) -> int:
    if not metadata:
        return 0
    nodes = list(metadata["nodes"])
    matched = 0
    for lesion in lesions:
        same = sorted((n for n in nodes if n.get("num_voxels") == lesion["voxels"]),
                      key=lambda n: _distance(n, lesion["focus_lps"]))
        if same:
            nodes.remove(same[0])
            lesion["pipeline"] = {k: same[0][k] for k in KEEP if k in same[0]}
            matched += 1
    return matched


def model_of(metadata: dict | None, from_seg: dict) -> dict:
    m = (metadata or {}).get("model") or {}
    if not m.get("name"):
        return from_seg
    out = {"name": str(m["name"]), "version": str(m.get("version") or "")}
    if m.get("task"):
        out["task"] = str(m["task"])
    header = " ".join(v for v in (from_seg.get("name"), from_seg.get("version")) if v)
    if header:
        out["seg_header"] = header
    return out


def flags(lesion: dict, modality: str) -> list[str]:
    p = lesion.get("pipeline") or {}
    out = []
    if modality == "CT":
        short = p.get("short_axis_mm", lesion.get("short_axis_mm"))
        # one warning per problem: merged nodes explain the large axis too
        if p.get("is_conglomerate"):
            out.append(f"Probably {p.get('sub_node_count', 'several')} nodes merged into one finding")
        elif short and short > NODE_SHORT_AXIS_LIMIT_MM:
            out.append(f"Short axis {short:.0f} mm is too large for a single node — check for merged nodes or vessels")
    if p.get("is_low_confidence"):
        out.append("The AI marks this detection as low confidence")
    return out

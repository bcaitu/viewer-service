SIDES = {"left": "L", "right": "R"}
OLDER_ANSWER_KEYS = {"left": "LeftMammogramClassification", "right": "RightMammogramClassification"}
NEGATIVE = {"normal"}
POSITIVE = {"abnormal", "malignant"}
LATERALITY_TAGS = ("00200062", "00200060")


def _first_value(metadata: dict | None, tag: str) -> str | None:
    value = ((metadata or {}).get(tag) or {}).get("Value")
    return str(value[0]).strip().upper() if value else None


def laterality(metadata: dict | None) -> str | None:
    return next((v for v in (_first_value(metadata, t) for t in LATERALITY_TAGS) if v), None)


def of_answer(raw: dict) -> dict[str, dict]:
    if isinstance(raw.get("classification"), dict):
        return {k: {"result": v.get("result"), "confidence": v.get("confidence")}
                for k, v in raw["classification"].items() if isinstance(v, dict)}
    older = {k: raw.get(name) for k, name in OLDER_ANSWER_KEYS.items()}
    return {k: {"result": v.get("Prediction"), "confidence": v.get("Confidence")} for k, v in older.items() if isinstance(v, dict)}


def _disagreement(result: str | None, boxes: int) -> str | None:
    verdict = (result or "").lower()
    if verdict in NEGATIVE and boxes:
        return f"classified {verdict}, but the detector marked {boxes} finding{'s' if boxes > 1 else ''}"
    if verdict in POSITIVE and not boxes:
        return f"classified {verdict}, but the detector marked nothing"
    return None


def summary(raw: dict, files: list[dict], box_sops: list[str]) -> list[dict]:
    by_id = {f["platform_file_id"]: f for f in files}
    rows = []
    for key, verdict in of_answer(raw).items():
        if key in SIDES:
            label = f"{key.capitalize()} breast"
            sops = [f["sop_instance_uid"] for f in files if laterality(f.get("metadata")) == SIDES[key]]
        else:
            sop = (by_id.get(key) or {}).get("sop_instance_uid")
            label = (by_id.get(key) or {}).get("file_name") or key
            sops = [sop] if sop else []
        boxes = sum(1 for s in box_sops if s in sops)
        rows.append({"label": label, "result": verdict["result"], "confidence": verdict["confidence"], "boxes": boxes,
                     "disagreement": _disagreement(verdict["result"], boxes), "sops": sops,
                     "scope": "breast" if key in SIDES else "image"})
    return rows

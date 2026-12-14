from ..db import decisions, results
from . import masks

LOGGED = ("finding_key", "decision", "reason", "comment", "sop_instance_uid", "frame", "box", "mask", "station",
          "overlay_visible", "reading_ms", "case_ms", "decided_at")


def reviewer(claims: dict) -> dict:
    return {"id": claims["u"], "name": claims.get("n")}


async def for_doctor(c, claims: dict) -> list[dict]:
    mine = {d["finding_key"]: d for d in await decisions.latest_decisions(c, claims["s"], claims["u"])}
    items = []
    for f in await results.current_findings(c, claims["s"]):
        d = mine.get(f["key"])
        decided = d is not None and d["decision"] != "undecided"
        items.append({
            "key": f["key"], "source": "ai", "sop_instance_uid": f["sop_instance_uid"], "frame": f["frame"],
            "box": f["box"], "label": f["label"], "class_id": f["class_id"],
            "kind": f["kind"], "geometry": f["geometry"],
            "decision": d["decision"] if decided else None, "reason": d and d["reason"],
            "comment": d and d["comment"], "adjusted_box": d and d["decision"] == "adjust" and not d["mask"] and d["box"],
            "adjusted_mask": d and d["decision"] == "adjust" and d["mask"],
            "station": d and d["station"],
            "confidence": f["confidence"] if decided else None,
            "confidence_hidden": not decided and f["confidence"] is not None,
            "logged": d and {k: d[k] for k in ("overlay_visible", "reading_ms", "case_ms")},
        })
    for key, d in mine.items():
        if key.startswith("R") and d["decision"] == "added":
            kind = "mask3d" if d["mask"] else "box3d" if len(d["box"] or []) == 6 else "box2d"
            items.append({"key": key, "source": "reader", "kind": kind, "sop_instance_uid": d["sop_instance_uid"],
                          "frame": d["frame"], "box": d["box"], "label": "added by reader", "decision": "added",
                          "mask": d["mask"], "geometry": d["mask"] and masks.geometry_of(d["mask"]), "station": d["station"],
                          "comment": d["comment"], "confidence": None, "confidence_hidden": False})
    return items


async def for_platform(c, study_id: str) -> dict:
    return reviews_payload(await results.ai_results(c, study_id), await results.all_findings(c, study_id),
                           await decisions.latest_decisions(c, study_id))


def reviews_payload(answers: list[dict], found: list[dict], latest: list[dict]) -> dict:
    newest = max((a["id"] for a in answers), default=None)
    by_key = {f["key"]: f for f in found}
    current = [f["key"] for f in found if f["current"]]
    out_findings = [{
        "key": f["key"], "ai_result_id": f["ai_result_id"], "ai_finding_id": (f["geometry"] or {}).get("ai_finding_id"),
        "current": f["current"], "kind": f["kind"], "label": f["label"], "confidence": f["confidence"],
        "sop_instance_uid": f["sop_instance_uid"], "frame": f["frame"], "box": f["box"],
    } for f in found]
    reviewers: dict[str, dict] = {}
    for d in latest:
        f = by_key.get(d["finding_key"])
        entry = reviewers.setdefault(d["reviewer_id"], {"name": d["reviewer_name"], "decisions": []})
        entry["decisions"].append({
            **{k: d[k] for k in LOGGED},
            "ai_result_id": f and f["ai_result_id"], "ai_finding_id": f and (f["geometry"] or {}).get("ai_finding_id"),
            "current": bool(f and f["current"]) if not d["finding_key"].startswith("R") else True,
        })
    for entry in reviewers.values():
        decided = {d["finding_key"] for d in entry["decisions"] if d["decision"] != "undecided"}
        entry["completed"] = bool(current) and all(k in decided for k in current)
    return {
        "ai_results": [{"ai_result_id": a["id"], "model_name": a["model_name"], "model_version": a["model_version"],
                        "request_id": a["request_id"], "received_at": a["received_at"], "current": a["id"] == newest}
                       for a in answers],
        "findings": out_findings,
        "reviewers": reviewers,
    }

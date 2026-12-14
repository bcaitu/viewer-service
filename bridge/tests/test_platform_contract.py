from datetime import UTC, datetime

from viewer_service.api.errors import error_body, for_platform
from viewer_service.review.findings import reviews_payload


def test_platform_errors_have_the_ai_api_shape():
    assert error_body(401, "missing or wrong X-API-Key") == {
        "error": {"code": "UNAUTHORIZED", "message": "missing or wrong X-API-Key", "retryable": False}}
    rejected = error_body(422, {"message": "AI result rejected, nothing was stored", "problems": ["FileId a: box outside"]})
    assert rejected["error"]["problems"] == ["FileId a: box outside"] and rejected["error"]["code"] == "INPUT_INVALID"
    assert error_body(502, "the image store did not answer")["error"]["retryable"] is True
    invalid = error_body(422, [{"loc": ["body", "scan", 0, "key"], "msg": "Field required"}])
    assert invalid["error"]["message"] == "scan.0.key: Field required"


def test_only_the_platform_calls_change_shape():
    assert for_platform("/api/v1/studies/x") and for_platform("/api/v1/sessions")
    assert not for_platform("/api/v1/viewer/findings") and not for_platform("/dicom-web/studies/1")


def row(key, result, current, ai_id):
    return {"key": key, "ai_result_id": result, "current": current, "kind": "box2d", "label": "Mass", "confidence": 0.9,
            "sop_instance_uid": "1.2", "frame": 1, "box": [1, 2, 3, 4], "geometry": {"ai_finding_id": ai_id}}


def decision(key, value):
    return {"finding_key": key, "decision": value, "reason": None, "comment": None, "sop_instance_uid": None, "frame": None,
            "box": None, "mask": None, "station": None, "overlay_visible": True, "reading_ms": 100, "case_ms": None,
            "decided_at": datetime(2026, 12, 11, tzinfo=UTC), "reviewer_id": "doc", "reviewer_name": "Doctor"}


def test_reviews_trace_every_decision_to_its_ai_answer_and_finding():
    answers = [{"id": 7, "model_name": "mg", "model_version": "1.0.0", "request_id": "r-old", "received_at": None},
               {"id": 9, "model_name": "mg", "model_version": "1.0.1", "request_id": "r-new", "received_at": None}]
    found = [row("A7-1", 7, False, "F1"), row("A9-1", 9, True, "F1"), row("A9-2", 9, True, "F2")]
    out = reviews_payload(answers, found, [decision("A7-1", "accept"), decision("A9-1", "reject")])
    assert [a["current"] for a in out["ai_results"]] == [False, True]
    assert out["findings"][2]["ai_finding_id"] == "F2"
    old, new = out["reviewers"]["doc"]["decisions"]
    assert (old["ai_result_id"], old["ai_finding_id"], old["current"]) == (7, "F1", False)
    assert (new["ai_result_id"], new["current"]) == (9, True)
    assert out["reviewers"]["doc"]["completed"] is False
    done = reviews_payload(answers, found, [decision("A9-1", "reject"), decision("A9-2", "accept")])
    assert done["reviewers"]["doc"]["completed"] is True

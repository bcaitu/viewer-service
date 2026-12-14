from viewer_service.registration import classification


def dicom(file_id, sop, side):
    return {"platform_file_id": file_id, "sop_instance_uid": sop, "file_name": f"{file_id}.dcm",
            "metadata": {"00200062": {"vr": "CS", "Value": [side]}}}


FILES = [dicom("a", "1.1", "L"), dicom("b", "1.2", "L"), dicom("c", "2.1", "R"), dicom("d", "2.2", "R")]


def test_each_breast_gets_its_verdict_and_its_own_box_count():
    raw = {"classification": {"left": {"result": "abnormal", "confidence": 0.9}, "right": {"result": "normal", "confidence": 0.8}}}
    rows = classification.summary(raw, FILES, ["1.1", "1.2"])
    assert [(r["label"], r["result"], r["boxes"], r["disagreement"]) for r in rows] == [
        ("Left breast", "abnormal", 2, None), ("Right breast", "normal", 0, None)]


def test_separate_models_that_disagree_are_flagged_both_ways():
    raw = {"classification": {"left": {"result": "normal", "confidence": 0.7}, "right": {"result": "abnormal", "confidence": 0.6}}}
    left, right = classification.summary(raw, FILES, ["1.1"])
    assert left["disagreement"] == "classified normal, but the detector marked 1 finding"
    assert right["disagreement"] == "classified abnormal, but the detector marked nothing"


def test_older_answer_and_ultrasound_per_image_verdicts():
    older = {"LeftMammogramClassification": {"Prediction": "normal", "Confidence": 0.98}}
    assert classification.summary(older, FILES, [])[0] == {
        "label": "Left breast", "result": "normal", "confidence": 0.98, "boxes": 0, "disagreement": None,
        "sops": ["1.1", "1.2"], "scope": "breast"}
    us = {"classification": {"a": {"result": "malignant", "confidence": 0.99}}}
    row = classification.summary(us, FILES, ["1.1"])[0]
    assert (row["label"], row["sops"], row["boxes"]) == ("a.dcm", ["1.1"], 1)
    assert classification.of_answer({"DetectionsDetails": []}) == {}

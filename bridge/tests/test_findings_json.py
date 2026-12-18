import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from viewer_service.api import platform
from viewer_service.api.platform import AIResultIn, FindingsJsonIn, StudyIn
from viewer_service.registration import ai_answer, findings_json, pipeline

MODEL = {"name": "mammography-yolo", "version": "1.4.0", "preprocessing": "dicom-voi/1", "weights": {"det.pt": "ab" * 32}}
SEG = {"file_id": "seg-1", "bucket": "diagnoctics-test", "key": "exam/seg.dcm", "name": "seg.dcm"}
CT = {"file_id": "ct-1", "bucket": "diagnoctics-test", "key": "exam/CT.zip", "name": "CT.zip"}


def answer(**extra) -> dict:
    return {"format_version": "1.1", "request_id": "5f0c", "examination_id": "exam", "model": MODEL, **extra}


def node(n: int, **extra) -> dict:
    return {"id": f"F{n}", "label": "Lymph node", "segment": n, "low_confidence": False,
            "measurements": {"short_axis_mm": 11.2, "long_axis_mm": 18.4, "volume_cm3": 2.1, "mean_hu": 41.0},
            "attributes": {"station": "4R", "station_name": "Lower paratracheal", "size_category": "enlarged",
                           "sub_node_count": 1}, **extra}


def test_findings_json_and_the_older_answer_are_told_apart():
    v2 = StudyIn(modality="MG", ai=answer(findings=[]))
    old = StudyIn(modality="MG", ai={"model": {"name": "m", "version": "1"}, "result": {"DetectionsDetails": []}})
    assert isinstance(v2.ai, FindingsJsonIn) and isinstance(old.ai, AIResultIn)


@pytest.mark.parametrize("ai", [answer(model={"name": "m", "version": "unknown"}), answer(format_version="2.0")])
def test_findings_json_without_a_traceable_model_or_known_format_is_refused(ai):
    with pytest.raises(ValidationError):
        StudyIn(modality="MG", ai=ai)


def test_ct_takes_findings_json_only_with_its_seg_among_the_files():
    ai = answer(findings=[node(1)], files=[{"name": "seg.dcm", "media_type": "application/dicom"}])
    assert StudyIn(modality="CT", files=[CT, SEG], ai=ai).v2()["files"][0]["name"] == "seg.dcm"
    with pytest.raises(ValidationError, match="findings.json lists seg.dcm"):
        StudyIn(modality="CT", files=[CT], ai=ai)
    with pytest.raises(ValidationError, match="send no ai part"):
        StudyIn(modality="CT", files=[CT, SEG], ai={"model": {"name": "m", "version": "1"}, "result": {}})


def test_heatmap_must_be_one_of_the_output_files():
    with pytest.raises(ValidationError, match="not among findings.json files"):
        StudyIn(modality="SM", files=[CT], ai=answer(heatmap={"file": "heatmap.png", "file_id": "s", "scale_to_level0": [8, 8]}))


def test_boxes_reach_the_viewer_with_their_label_and_only_a_real_confidence():
    findings = [
        {"id": "F1", "label": "Mass", "confidence": 0.87, "file_id": "rcc", "box": [10, 20, 110, 140]},
        {"id": "F2", "label": "Calcification", "file_id": "lcc", "box": [5, 5, 15, 25]},
    ]
    files = {"rcc": {"rows": 3518, "columns": 2800, "sop_instance_uid": "1.2.1"},
             "lcc": {"rows": 3518, "columns": 2800, "sop_instance_uid": "1.2.2"}}
    found, problems, _ = ai_answer.boxes(findings_json.as_detections(answer(findings=findings)), files, {})
    assert problems == []
    assert [(f["label"], f["confidence"], f["box"]) for f in found] == [
        ("Mass", 0.87, [10.0, 20.0, 110.0, 140.0]), ("Calcification", None, [5.0, 5.0, 15.0, 25.0])]


def test_a_box_outside_its_image_is_still_refused():
    findings = [{"id": "F1", "label": "Mass", "confidence": 0.9, "file_id": "rcc", "box": [10, 20, 4000, 140]}]
    _, problems, _ = ai_answer.boxes(findings_json.as_detections(answer(findings=findings)), {
        "rcc": {"rows": 3518, "columns": 2800, "sop_instance_uid": "1.2.1"}}, {})
    assert "outside" in problems[0]


def test_segments_pair_with_findings_by_number_not_by_voxel_count():
    ai = answer(findings=[node(1), node(2, low_confidence=True)],
                warnings=[{"code": "CT_CONGLOMERATE", "finding": "F1", "message": "check its boundaries"}])
    lesions = [{"segment": 2, "label": "lesion", "voxels": 500}, {"segment": 1, "label": "lesion", "voxels": 500},
               {"segment": 9, "label": "lesion", "voxels": 40}]
    assert findings_json.enrich(lesions, findings_json.nodes_by_segment(ai)) == 2
    first, second, unknown = lesions
    assert second["pipeline"]["finding_id"] == "F1" and second["pipeline"]["is_conglomerate"]
    assert first["pipeline"]["station_code"] == "4R" and first["pipeline"]["is_low_confidence"]
    assert first["label"] == "Lymph node" and "pipeline" not in unknown
    assert pipeline.flags(second, "CT") == ["Probably 1 nodes merged into one finding"]
    assert pipeline.flags(first, "CT") == ["The AI marks this detection as low confidence"]
    assert findings_json.notes(ai) == ["F1: check its boundaries"]


def test_model_keeps_name_version_preprocessing_and_short_weight_hashes():
    assert findings_json.model_of(answer(), {"name": "ResUNet", "version": "1"}) == {
        "name": "mammography-yolo", "version": "1.4.0", "preprocessing": "dicom-voi/1",
        "weights": "det.pt abababababab", "seg_header": "ResUNet 1"}


def ct_result(**extra):
    return {"format_version": "1.2", "model": {"name": "ct", "version": "1.0.0"},
            "findings": [{"id": "F1", "label": "Lymph node", "segment": 1}],
            "files": [{"name": "seg.dcm", "media_type": "application/dicom"}], **extra}


SCAN = [{"file_id": "716be6e8", "key": "2026/12/10/a/CT.zip", "name": "CT.zip"}]


def test_scan_alone_shows_the_images_and_nothing_counts_as_ai():
    body = StudyIn.model_validate({"modality": "CT", "scan": SCAN})
    assert body.ai is None and [f.key for f in body.images()] == ["2026/12/10/a/CT.zip"]
    assert body.ai_names() == set()


def test_scan_and_prediction_are_separate_parts():
    seg = {"file_id": "857d170c", "key": "2026/12/10/b/seg.dcm", "name": "seg.dcm"}
    body = StudyIn.model_validate({"modality": "CT", "scan": SCAN, "ai": {"result": ct_result(), "files": [seg]}})
    assert [f.name for f in body.images()] == ["CT.zip", "seg.dcm"]
    assert body.ai_names() == {"seg.dcm"} and body.v2()["findings"][0]["segment"] == 1


@pytest.mark.parametrize(
    ("ai", "message"),
    [
        ({"result": ct_result()}, "store each in MinIO and send it in ai.files"),
        ({"result": ct_result(files=[]), "files": [{"file_id": "x", "key": "k/seg.dcm", "name": "seg.dcm"}]},
         "which ai.result does not list"),
    ],
)
def test_prediction_files_must_match_what_the_result_lists(ai, message):
    with pytest.raises(ValidationError, match=message):
        StudyIn.model_validate({"modality": "CT", "scan": SCAN, "ai": ai})


def test_scan_and_the_older_files_list_are_not_mixed():
    with pytest.raises(ValidationError, match="not both"):
        StudyIn.model_validate({"modality": "CT", "scan": SCAN, "files": SCAN})


def test_a_file_needs_its_key_and_the_bucket_may_be_left_out():
    assert StudyIn.model_validate({"modality": "MG", "scan": [{"file_id": "a", "key": "k"}]}).scan[0].bucket is None
    with pytest.raises(ValidationError, match="key"):
        StudyIn.model_validate({"modality": "MG", "scan": [{"file_id": "a", "name": "x"}]})


def test_every_documented_example_is_a_valid_body():
    examples = json.loads((Path(platform.__file__).parent / "study_examples.json").read_text())
    templates = {"mg-template", "us-template", "ct-template", "mr-template", "sm-template"}
    assert set(examples) == templates | {"mg", "us", "sm", "ct", "mr", "ct-images-only"}
    for name, example in examples.items():
        if name in templates:
            assert isinstance(example["value"]["ai"]["result"], str), name
            continue
        body = StudyIn.model_validate(example["value"])
        assert body.scan and not body.files, name
        assert (body.ai is None) == (name == "ct-images-only"), name

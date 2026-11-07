"""Put test studies into an object store the way the platform does, then register them with a bridge (API 1 and API 2).

uv run --project bridge python scripts/seed-test-store.py http://127.0.0.1:8122   (settings from the bridge's env)
SEED_BY_KEY=1 sends bucket and key instead of a link, for a bridge that reaches the store under another name.
"""
import json
import os
import sys
import uuid
from pathlib import Path

import httpx

from omni_bridge.objstore import Location, ObjectStore

BUCKET = "diagnostics-test"
DAY = "2026/11/08"
PROJECTS = Path("/raid/home/user7/projects")
INPUTS = PROJECTS / "viewer-data/inputs/input_images"
FIXTURES = Path(__file__).resolve().parent.parent / "tests/fixtures"
STUDIES = {
    "ct-obj": ("CT", [("ct", PROJECTS / "viewer/ct_bundle.zip", "ct_analysis_result.zip")], None),
    "mr-obj": ("MR", [("mr", PROJECTS / "viewer/mri_bundle.zip", "mri_analysis_result.zip")], None),
    "mg-obj": ("MG", [(p.stem, p, p.name) for p in sorted((INPUTS / "Mammography").glob("*.dicom"))], "ai-mg.json"),
    "us-obj": ("US", [(p.stem, p, p.name) for p in sorted((INPUTS / "Ultrasound").glob("*.png"))], "ai-us.json"),
    "sm-obj": ("SM", [("histo-001-slide-1", INPUTS / "HIstopathology", "slide-1.svs")], "ai-sm.json"),
}


def main(bridge: str) -> None:
    env = os.environ
    store = ObjectStore(env["OBJECT_STORE_URL"], env["OBJECT_STORE_ACCESS_KEY"], env["OBJECT_STORE_SECRET_KEY"])
    store.make_bucket(BUCKET)
    if env.get("BACKUP_BUCKET"):
        store.make_bucket(env["BACKUP_BUCKET"])
    headers = {"X-API-Key": env["BRIDGE_API_KEY"]}
    with httpx.Client(timeout=600, headers=headers) as http:
        for study, (modality, files, ai) in STUDIES.items():
            folder = f"{DAY}/{uuid.uuid5(uuid.NAMESPACE_URL, study)}"
            refs = []
            for file_id, path, name in files:
                loc = Location(BUCKET, f"{folder}/{name}")
                store.write(loc, path.read_bytes())
                where = {"bucket": loc.bucket, "key": loc.key} if os.environ.get("SEED_BY_KEY") else {"url": store.presign(loc)}
                refs.append({"file_id": file_id, "name": name, **where})
            r = http.post(f"{bridge}/api/v1/studies/{study}/files", json={"modality": modality, "files": refs})
            print(study, "API 1", r.status_code, json.dumps(r.json().get("segmentation") or r.json().get("detail"))[:200])
            if ai:
                r = http.post(f"{bridge}/api/v1/studies/{study}/ai-results", json=json.loads((FIXTURES / ai).read_text()))
                print(study, "API 2", r.status_code, json.dumps(r.json())[:200])
    store.close()


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8122")

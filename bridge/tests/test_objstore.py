import os

import httpx
import pytest

from viewer_service.storage.objstore import Location, ObjectMissing, ObjectStore

LOCAL = os.environ.get("TEST_OBJECT_STORE_URL", "http://127.0.0.1:9100")


def test_a_platform_link_names_its_bucket_and_key():
    store = ObjectStore("https://api-minio-test.omnimammo.kz", "k", "s")
    path_style = "https://api-minio-test.omnimammo.kz/diagnoctics-test/2026/10/19/87fe/ct_analysis_result.zip?X-Amz-Signature=x"
    assert store.locate(path_style) == Location("diagnoctics-test", "2026/10/19/87fe/ct_analysis_result.zip")
    assert store.locate("https://diagnostics.api-minio-test.omnimammo.kz/a/b.dcm") == Location("diagnostics", "a/b.dcm")
    assert store.locate("https://elsewhere.example/diagnoctics-test/a.dcm") is None


@pytest.fixture
def minio():
    key, secret = os.environ.get("OBJECT_STORE_ACCESS_KEY"), os.environ.get("OBJECT_STORE_SECRET_KEY")
    if not key:
        pytest.skip("no local object store credentials in the environment")
    store = ObjectStore(LOCAL, key, secret)
    try:
        store.make_bucket("bridge-tests")
    except Exception as e:  # noqa: BLE001
        pytest.skip(f"no object store at {LOCAL}: {e}")
    yield store
    store.close()


def test_signed_requests_work_against_a_real_store(minio):
    loc = Location("bridge-tests", "2026/11/08/a b/срез.bin")
    minio.write(loc, bytes(range(256)))
    assert minio.size(loc) == 256
    assert minio.read(loc, 10, 14) == bytes([10, 11, 12, 13])
    assert httpx.get(minio.presign(loc, 60)).content == bytes(range(256))
    with pytest.raises(ObjectMissing):
        minio.size(Location("bridge-tests", "missing"))

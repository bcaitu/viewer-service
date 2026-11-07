import datetime as dt
import hashlib
import hmac
from dataclasses import dataclass
from urllib.parse import quote, unquote, urlparse

import httpx

EMPTY_SHA256 = hashlib.sha256(b"").hexdigest()
SERVICE = "s3"


class ObjectStoreError(RuntimeError):
    pass


class ObjectMissing(ObjectStoreError):
    pass


@dataclass(frozen=True)
class Location:
    bucket: str
    key: str

    def __str__(self) -> str:
        return f"s3://{self.bucket}/{self.key}"


def _hmac(key: bytes, text: str) -> bytes:
    return hmac.new(key, text.encode(), hashlib.sha256).digest()


def _path(bucket: str, key: str) -> str:
    return "/" + quote(bucket, safe="-_.~") + "/" + "/".join(quote(p, safe="-_.~") for p in key.split("/"))


# AWS Signature Version 4, which MinIO speaks: path-style addressing, one region
class ObjectStore:
    def __init__(self, url: str, access_key: str, secret_key: str, region: str = "us-east-1",
                 timeout: float = 60, max_connections: int = 32) -> None:
        parsed = urlparse(url)
        self.base = f"{parsed.scheme}://{parsed.netloc}"
        self.host = parsed.netloc
        self.hostname = parsed.hostname or ""
        self.access_key, self.secret_key, self.region = access_key, secret_key, region
        self.client = httpx.Client(timeout=httpx.Timeout(timeout, connect=10),
                                   limits=httpx.Limits(max_connections=max_connections))

    def close(self) -> None:
        self.client.close()

    def _scope(self, now: dt.datetime) -> tuple[str, str, str]:
        day = now.strftime("%Y%m%d")
        return now.strftime("%Y%m%dT%H%M%SZ"), day, f"{day}/{self.region}/{SERVICE}/aws4_request"

    def _key(self, day: str) -> bytes:
        k = _hmac(("AWS4" + self.secret_key).encode(), day)
        for part in (self.region, SERVICE, "aws4_request"):
            k = _hmac(k, part)
        return k

    def _signed(self, method: str, path: str, query: dict[str, str], payload_hash: str) -> dict[str, str]:
        stamp, day, scope = self._scope(dt.datetime.now(dt.UTC))
        headers = {"host": self.host, "x-amz-content-sha256": payload_hash, "x-amz-date": stamp}
        names = sorted(headers)
        canonical = "\n".join([
            method, path, "&".join(f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}" for k, v in sorted(query.items())),
            "".join(f"{n}:{headers[n]}\n" for n in names), ";".join(names), payload_hash,
        ])
        to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        signature = hmac.new(self._key(day), to_sign.encode(), hashlib.sha256).hexdigest()
        headers["authorization"] = (f"AWS4-HMAC-SHA256 Credential={self.access_key}/{scope}, "
                                    f"SignedHeaders={';'.join(names)}, Signature={signature}")
        del headers["host"]
        return headers

    def _send(self, method: str, loc: Location | None, *, query: dict[str, str] | None = None, body: bytes = b"",
              extra: dict[str, str] | None = None, bucket: str | None = None) -> httpx.Response:
        path = _path(loc.bucket, loc.key) if loc else "/" + quote(bucket or "", safe="-_.~")
        query = query or {}
        headers = {**self._signed(method, path, query, hashlib.sha256(body).hexdigest() if body else EMPTY_SHA256), **(extra or {})}
        try:
            r = self.client.request(method, self.base + path, params=query or None, content=body or None, headers=headers)
        except httpx.HTTPError as e:
            raise ObjectStoreError(f"object store unreachable for {method} {loc or bucket}: {e}") from e
        if r.status_code == 404:
            raise ObjectMissing(f"{loc or bucket} does not exist in the object store")
        if r.status_code >= 300:
            raise ObjectStoreError(f"object store answered {r.status_code} for {method} {loc or bucket}: {r.text[:200]}")
        return r

    def size(self, loc: Location) -> int:
        return int(self._send("HEAD", loc).headers["content-length"])

    # end is exclusive; the HTTP Range header counts the last byte inclusively
    def read(self, loc: Location, start: int | None = None, end: int | None = None) -> bytes:
        extra = {"range": f"bytes={start}-{end - 1}"} if start is not None and end is not None else None
        return self._send("GET", loc, extra=extra).content

    def write(self, loc: Location, data: bytes, content_type: str = "application/octet-stream") -> None:
        self._send("PUT", loc, body=data, extra={"content-type": content_type})

    def make_bucket(self, bucket: str) -> None:
        try:
            self._send("PUT", None, bucket=bucket)
        except ObjectStoreError as e:
            if "BucketAlreadyOwnedByYou" not in str(e):
                raise

    def presign(self, loc: Location, seconds: int = 3600) -> str:
        stamp, day, scope = self._scope(dt.datetime.now(dt.UTC))
        path = _path(loc.bucket, loc.key)
        query = {"X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": f"{self.access_key}/{scope}",
                 "X-Amz-Date": stamp, "X-Amz-Expires": str(seconds), "X-Amz-SignedHeaders": "host"}
        qs = "&".join(f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}" for k, v in sorted(query.items()))
        canonical = "\n".join(["GET", path, qs, f"host:{self.host}\n", "host", "UNSIGNED-PAYLOAD"])
        to_sign = "\n".join(["AWS4-HMAC-SHA256", stamp, scope, hashlib.sha256(canonical.encode()).hexdigest()])
        signature = hmac.new(self._key(day), to_sign.encode(), hashlib.sha256).hexdigest()
        return f"{self.base}{path}?{qs}&X-Amz-Signature={signature}"

    # a platform link names its object: path style /bucket/key, or virtual-host style bucket.host/key
    def locate(self, url: str) -> Location | None:
        parsed = urlparse(url)
        host = parsed.hostname or ""
        parts = unquote(parsed.path).lstrip("/").split("/", 1)
        if host == self.hostname and len(parts) == 2 and parts[1]:
            return Location(parts[0], parts[1])
        if host.endswith("." + self.hostname) and parsed.path.strip("/"):
            return Location(host[: -len(self.hostname) - 1], unquote(parsed.path).lstrip("/"))
        return None

import base64

import httpx


class OrthancError(RuntimeError):
    pass


class Orthanc:
    def __init__(self, url: str, user: str, password: str) -> None:
        auth = httpx.BasicAuth(user, password) if user else None
        self.client = httpx.AsyncClient(base_url=url, auth=auth, timeout=httpx.Timeout(120, connect=10))

    async def close(self) -> None:
        await self.client.aclose()

    async def _json(self, method: str, path: str, **kwargs) -> dict:
        r = await self.client.request(method, path, **kwargs)
        if r.status_code >= 400:
            raise OrthancError(f"Orthanc {method} {path} answered {r.status_code}: {r.text[:300]}")
        return r.json()

    async def store_dicom(self, data: bytes) -> str:
        r = await self._json("POST", "/instances", content=data, headers={"Content-Type": "application/dicom"})
        return r["ID"]

    async def create_dicom(self, image: bytes, mime: str, tags: dict) -> str:
        content = f"data:{mime};base64,{base64.b64encode(image).decode()}"
        r = await self._json("POST", "/tools/create-dicom", json={"Tags": tags, "Content": content, "Force": True})
        return r["ID"]

    async def tags(self, instance_id: str) -> dict:
        return await self._json("GET", f"/instances/{instance_id}/simplified-tags")

    async def forward(self, method: str, path: str, params, headers: dict) -> httpx.Response:
        request = self.client.build_request(method, path, params=params, headers=headers)
        return await self.client.send(request, stream=True)

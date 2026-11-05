import os
from dataclasses import dataclass

MIN_SECRET_LENGTH = 32


@dataclass(frozen=True)
class Settings:
    orthanc_url: str
    orthanc_user: str
    orthanc_password: str
    database_url: str
    api_key: str
    token_secret: bytes
    token_ttl_seconds: int
    public_url: str
    viewer_dist: str
    max_file_bytes: int
    allowed_file_hosts: frozenset[str]
    slide_dir: str


def _secret(name: str) -> str:
    value = os.environ.get(name, "")
    if len(value) < MIN_SECRET_LENGTH:
        raise RuntimeError(f"{name} must be set to at least {MIN_SECRET_LENGTH} characters")
    return value


def load() -> Settings:
    env = os.environ
    return Settings(
        orthanc_url=env.get("ORTHANC_URL", "http://orthanc:8042").rstrip("/"),
        orthanc_user=env.get("ORTHANC_USER", ""),
        orthanc_password=env.get("ORTHANC_PASSWORD", ""),
        database_url=env["DATABASE_URL"],
        api_key=_secret("BRIDGE_API_KEY"),
        token_secret=_secret("BRIDGE_TOKEN_SECRET").encode(),
        token_ttl_seconds=int(env.get("VIEWER_TOKEN_TTL_SECONDS", "28800")),
        public_url=env.get("PUBLIC_URL", "").rstrip("/"),
        viewer_dist=env.get("VIEWER_DIST", "/app/viewer"),
        max_file_bytes=int(env.get("MAX_FILE_BYTES", str(2 * 1024**3))),
        allowed_file_hosts=frozenset(h.strip() for h in env.get("ALLOWED_FILE_HOSTS", "").split(",") if h.strip()),
        slide_dir=env.get("SLIDE_DIR", "/data/slides"),
    )

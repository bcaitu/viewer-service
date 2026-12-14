import os
from dataclasses import dataclass

MIN_SECRET_LENGTH = 32


@dataclass(frozen=True)
class Settings:
    database_url: str
    api_key: str
    token_secret: bytes
    token_ttl_seconds: int
    public_url: str
    viewer_dist: str
    max_file_bytes: int
    object_store_url: str
    object_store_access_key: str
    object_store_secret_key: str
    object_store_region: str
    default_bucket: str
    frame_ancestors: str
    cache_bytes: int
    backup_bucket: str
    backup_prefix: str
    backup_access_key: str
    backup_secret_key: str
    backup_interval_hours: float
    alert_telegram_token: str
    alert_telegram_chat: str


def _secret(name: str) -> str:
    value = os.environ.get(name, "")
    if len(value) < MIN_SECRET_LENGTH:
        raise RuntimeError(f"{name} must be set to at least {MIN_SECRET_LENGTH} characters")
    return value


def _required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"{name} must be set")
    return value


def load() -> Settings:
    env = os.environ
    backup_bucket = env.get("BACKUP_BUCKET", "").strip()
    return Settings(
        database_url=env["DATABASE_URL"],
        api_key=_secret("BRIDGE_API_KEY"),
        token_secret=_secret("BRIDGE_TOKEN_SECRET").encode(),
        token_ttl_seconds=int(env.get("VIEWER_TOKEN_TTL_SECONDS", "28800")),
        public_url=env.get("PUBLIC_URL", "").rstrip("/"),
        viewer_dist=env.get("VIEWER_DIST", "/app/viewer"),
        max_file_bytes=int(env.get("MAX_FILE_BYTES", str(2 * 1024**3))),
        object_store_url=_required("OBJECT_STORE_URL").rstrip("/"),
        object_store_access_key=_required("OBJECT_STORE_ACCESS_KEY"),
        object_store_secret_key=_required("OBJECT_STORE_SECRET_KEY"),
        object_store_region=env.get("OBJECT_STORE_REGION", "us-east-1"),
        default_bucket=env.get("OBJECT_STORE_BUCKET", "").strip(),
        frame_ancestors=" ".join(env.get("FRAME_ANCESTORS", "").split()),
        cache_bytes=int(env.get("CACHE_MB", "512")) * 1024**2,
        backup_bucket=backup_bucket,
        backup_prefix=env.get("BACKUP_PREFIX", "viewer-service-backups").strip("/"),
        backup_access_key=_required("BACKUP_ACCESS_KEY") if backup_bucket else "",
        backup_secret_key=_required("BACKUP_SECRET_KEY") if backup_bucket else "",
        backup_interval_hours=float(env.get("BACKUP_INTERVAL_HOURS", "24")),
        alert_telegram_token=env.get("ALERT_TELEGRAM_TOKEN", ""),
        alert_telegram_chat=env.get("ALERT_TELEGRAM_CHAT", ""),
    )

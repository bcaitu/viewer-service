import asyncio
import datetime as dt
import gzip
import io
import json
import time

import psycopg
from starlette.concurrency import run_in_threadpool

from .metrics import alerts, metrics
from .objstore import Location, ObjectStore, ObjectStoreError
from .settings import Settings

# in the order a restore loads them, so every foreign key finds its row
TABLES = ("study", "study_file", "ai_result", "finding", "decision")


# the doctors' decisions are the asset: every table goes to the object store as gzipped CSV, then a manifest marks the copy complete
async def run_backup(s: Settings) -> str:
    store = ObjectStore(s.object_store_url, s.backup_access_key, s.backup_secret_key, s.object_store_region)
    stamp = dt.datetime.now(dt.UTC).strftime("%Y%m%dT%H%M%SZ")
    folder = f"{s.backup_prefix}/{stamp}"
    rows: dict[str, int] = {}
    try:
        async with await psycopg.AsyncConnection.connect(s.database_url) as conn:
            for table in TABLES:
                buf = io.BytesIO()
                with gzip.GzipFile(fileobj=buf, mode="wb") as gz:
                    async with conn.cursor().copy(f"COPY {table} TO STDOUT WITH (FORMAT csv, HEADER true)") as copy:
                        async for chunk in copy:
                            gz.write(chunk)
                rows[table] = (await (await conn.execute(f"select count(*) from {table}")).fetchone())[0]
                await run_in_threadpool(store.write, Location(s.backup_bucket, f"{folder}/{table}.csv.gz"), buf.getvalue(), "application/gzip")
        manifest = json.dumps({"created_at": stamp, "tables": list(TABLES), "rows": rows}).encode()
        await run_in_threadpool(store.write, Location(s.backup_bucket, f"{folder}/manifest.json"), manifest, "application/json")
    finally:
        store.close()
    metrics.gauge("omni_backup_last_success_timestamp", time.time())
    return f"s3://{s.backup_bucket}/{folder}/"


async def backup_loop(s: Settings) -> None:
    while True:
        await asyncio.sleep(s.backup_interval_hours * 3600)
        try:
            await run_backup(s)
        except (psycopg.Error, ObjectStoreError, OSError) as e:
            metrics.count("omni_backup_failures_total")
            alerts.send("backup failed", str(e))

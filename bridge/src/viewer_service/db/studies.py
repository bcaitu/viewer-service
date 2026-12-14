from psycopg.types.json import Jsonb


async def upsert_study(conn, study_id: str, modality: str) -> None:
    await conn.execute(
        "insert into study (platform_study_id, modality) values (%s, %s) "
        "on conflict (platform_study_id) do update set modality = excluded.modality",
        (study_id, modality),
    )


async def get_study(conn, study_id: str) -> dict | None:
    cur = await conn.execute("select * from study where platform_study_id = %s", (study_id,))
    return await cur.fetchone()


async def owners_elsewhere(conn, study_id: str, file_ids: list[str]) -> dict[str, str]:
    cur = await conn.execute(
        "select platform_file_id, platform_study_id from study_file "
        "where platform_study_id <> %s and (platform_file_id = any(%s) or split_part(platform_file_id, '/', 1) = any(%s))",
        (study_id, file_ids, file_ids),
    )
    return {r["platform_file_id"].split("/", 1)[0]: r["platform_study_id"] for r in await cur.fetchall()}


async def add_file(conn, study_id: str, row: dict) -> None:
    await conn.execute(
        "insert into study_file (platform_file_id, platform_study_id, file_name, study_uid, series_uid, "
        "sop_instance_uid, rows, columns, repaired_uids, kind, location, frames, transfer_syntax, metadata) "
        "values (%(file_id)s, %(study)s, %(name)s, %(study_uid)s, %(series_uid)s, %(sop_uid)s, %(rows)s, %(columns)s, "
        "%(repaired)s, %(kind)s, %(location)s, %(frames)s, %(transfer_syntax)s, %(metadata)s) "
        "on conflict (platform_file_id) do update set platform_study_id = excluded.platform_study_id, "
        "file_name = excluded.file_name, study_uid = excluded.study_uid, series_uid = excluded.series_uid, "
        "sop_instance_uid = excluded.sop_instance_uid, rows = excluded.rows, columns = excluded.columns, "
        "repaired_uids = excluded.repaired_uids, kind = excluded.kind, location = excluded.location, "
        "frames = excluded.frames, transfer_syntax = excluded.transfer_syntax, metadata = excluded.metadata",
        {**row, "study": study_id, "repaired": Jsonb(row.get("repaired_uids") or {}), "location": Jsonb(row["location"]),
         "frames": Jsonb(row["frames"]) if row.get("frames") is not None else None,
         "metadata": Jsonb(row["metadata"]) if row.get("metadata") is not None else None},
    )


async def images(conn, study_id: str, study_uid: str, series_uid: str | None = None, sop_uid: str | None = None) -> list[dict]:
    cur = await conn.execute(
        "select * from study_file where platform_study_id = %s and study_uid = %s and kind in ('dicom', 'image') "
        "and (%s::text is null or series_uid = %s) and (%s::text is null or sop_instance_uid = %s)",
        (study_id, study_uid, series_uid, series_uid, sop_uid, sop_uid),
    )
    return await cur.fetchall()


async def files_by_id(conn, study_id: str) -> dict[str, dict]:
    cur = await conn.execute("select * from study_file where platform_study_id = %s", (study_id,))
    return {r["platform_file_id"]: r for r in await cur.fetchall()}


async def study_uids(conn, study_id: str) -> list[str]:
    cur = await conn.execute(
        "select distinct study_uid from study_file where platform_study_id = %s order by study_uid", (study_id,)
    )
    return [r["study_uid"] for r in await cur.fetchall()]

from collections.abc import AsyncIterator

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

SCHEMA = """
create table if not exists study (
    platform_study_id text primary key,
    modality text not null,
    created_at timestamptz not null default now()
);
create table if not exists study_file (
    platform_file_id text primary key,
    platform_study_id text not null references study on delete cascade,
    file_name text,
    study_uid text not null,
    series_uid text not null,
    sop_instance_uid text not null,
    rows integer,
    columns integer,
    repaired_uids jsonb not null default '{}',
    stored_at timestamptz not null default now()
);
create table if not exists ai_result (
    id bigserial primary key,
    platform_study_id text not null references study on delete cascade,
    model_name text,
    model_version text,
    raw jsonb not null,
    warnings jsonb not null default '[]',
    received_at timestamptz not null default now()
);
create table if not exists finding (
    platform_study_id text not null references study on delete cascade,
    key text not null,
    ai_result_id bigint not null references ai_result on delete cascade,
    sop_instance_uid text not null,
    frame integer not null default 1,
    box double precision[] not null,
    label text,
    class_id integer,
    confidence double precision,
    current boolean not null default true,
    primary key (platform_study_id, key)
);
create table if not exists decision (
    id bigserial primary key,
    platform_study_id text not null references study on delete cascade,
    finding_key text not null,
    reviewer_id text not null,
    reviewer_name text,
    decision text not null check (decision in ('accept', 'reject', 'adjust', 'added', 'removed', 'undecided')),
    reason text,
    comment text,
    sop_instance_uid text,
    frame integer,
    box double precision[],
    decided_at timestamptz not null default now()
);
alter table study_file add column if not exists repaired_uids jsonb not null default '{}';
alter table ai_result add column if not exists content_hash text;
alter table finding add column if not exists kind text not null default 'box2d';
alter table finding add column if not exists geometry jsonb;
alter table finding alter column box drop not null;
alter table ai_result add column if not exists model_info jsonb;
alter table decision add column if not exists overlay_visible boolean;
alter table decision add column if not exists reading_ms integer;
alter table decision add column if not exists case_ms integer;
alter table decision drop constraint if exists decision_decision_check;
alter table decision add constraint decision_decision_check
    check (decision in ('accept', 'reject', 'adjust', 'uncertain', 'added', 'removed', 'undecided'));
alter table study_file add column if not exists slide_path text;
alter table decision add column if not exists mask jsonb;
alter table study_file add column if not exists kind text;
alter table study_file add column if not exists location jsonb;
alter table study_file add column if not exists frames jsonb;
alter table study_file add column if not exists transfer_syntax text;
alter table study_file add column if not exists metadata jsonb;
alter table decision add column if not exists station text;
create index if not exists decision_lookup on decision (platform_study_id, reviewer_id, finding_key, id desc);
"""


async def connect(url: str) -> AsyncIterator[psycopg.AsyncConnection]:
    async with await psycopg.AsyncConnection.connect(url, row_factory=dict_row) as conn:
        yield conn


async def create_schema(url: str) -> None:
    async with await psycopg.AsyncConnection.connect(url) as conn:
        await conn.execute(SCHEMA)


async def upsert_study(conn, study_id: str, modality: str) -> None:
    await conn.execute(
        "insert into study (platform_study_id, modality) values (%s, %s) "
        "on conflict (platform_study_id) do update set modality = excluded.modality",
        (study_id, modality),
    )


async def get_study(conn, study_id: str) -> dict | None:
    cur = await conn.execute("select * from study where platform_study_id = %s", (study_id,))
    return await cur.fetchone()


# one row per image: where its bytes are in the object store, where each frame sits in them, and its DICOM metadata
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


async def store_ai_result(conn, study_id: str, model: dict, raw: dict, findings: list[dict], warnings: list,
                          content_hash: str) -> tuple[int, bool]:
    cur = await conn.execute(
        "select id, content_hash from ai_result where platform_study_id = %s order by id desc limit 1", (study_id,)
    )
    latest = await cur.fetchone()
    # the same result sent again must keep its findings, or the doctors' decisions would no longer show
    if latest and latest["content_hash"] == content_hash:
        return latest["id"], False
    cur = await conn.execute(
        "insert into ai_result (platform_study_id, model_name, model_version, model_info, raw, warnings, content_hash) "
        "values (%s, %s, %s, %s, %s, %s, %s) returning id",
        (study_id, model.get("name"), model.get("version"), Jsonb(model), Jsonb(raw), Jsonb(warnings), content_hash),
    )
    result_id = (await cur.fetchone())["id"]
    await conn.execute("update finding set current = false where platform_study_id = %s", (study_id,))
    for f in findings:
        await conn.execute(
            "insert into finding (platform_study_id, key, ai_result_id, sop_instance_uid, frame, box, label, "
            "class_id, confidence, kind, geometry) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (study_id, f"A{result_id}-{f['n']}", result_id, f["sop_instance_uid"], f["frame"], f.get("box"),
             f["label"], f["class_id"], f["confidence"], f.get("kind", "box2d"),
             Jsonb(f["geometry"]) if f.get("geometry") else None),
        )
    return result_id, True


async def latest_ai_result(conn, study_id: str) -> dict | None:
    cur = await conn.execute(
        "select id, model_name, model_version, model_info, warnings, received_at from ai_result "
        "where platform_study_id = %s order by id desc limit 1",
        (study_id,),
    )
    return await cur.fetchone()


async def current_findings(conn, study_id: str) -> list[dict]:
    cur = await conn.execute(
        "select * from finding where platform_study_id = %s and current "
        "order by ai_result_id, split_part(key, '-', 2)::int", (study_id,)
    )
    return await cur.fetchall()


async def latest_decisions(conn, study_id: str, reviewer_id: str | None = None) -> list[dict]:
    cur = await conn.execute(
        "select distinct on (reviewer_id, finding_key) * from decision where platform_study_id = %s "
        "and (%s::text is null or reviewer_id = %s) order by reviewer_id, finding_key, id desc",
        (study_id, reviewer_id, reviewer_id),
    )
    return await cur.fetchall()


async def add_decision(conn, study_id: str, reviewer: dict, key: str, body: dict) -> None:
    await conn.execute(
        "insert into decision (platform_study_id, finding_key, reviewer_id, reviewer_name, decision, reason, "
        "comment, sop_instance_uid, frame, box, overlay_visible, reading_ms, case_ms, mask, station) "
        "values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
        (study_id, key, reviewer["id"], reviewer.get("name"), body["decision"], body.get("reason"),
         body.get("comment"), body.get("sop_instance_uid"), body.get("frame"), body.get("box"),
         body.get("overlay_visible"), body.get("reading_ms"), body.get("case_ms"),
         Jsonb(body["mask"]) if body.get("mask") else None, body.get("station")),
    )

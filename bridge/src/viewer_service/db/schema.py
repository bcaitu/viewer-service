import asyncio
import os
from collections.abc import AsyncIterator

import psycopg
from psycopg.rows import dict_row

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
alter table study_file drop column if exists slide_path;
alter table decision add column if not exists mask jsonb;
alter table study_file add column if not exists kind text;
alter table study_file add column if not exists location jsonb;
alter table study_file add column if not exists frames jsonb;
alter table study_file add column if not exists transfer_syntax text;
alter table study_file add column if not exists metadata jsonb;
alter table decision add column if not exists station text;
create index if not exists decision_lookup on decision (platform_study_id, reviewer_id, finding_key, id desc);
create table if not exists heatmap (
    platform_study_id text not null references study on delete cascade,
    finding_key text not null,
    png bytea not null,
    primary key (platform_study_id, finding_key)
);
"""


_slots = asyncio.Semaphore(int(os.environ.get("DB_MAX_CONNECTIONS", "30")))


async def connect(url: str) -> AsyncIterator[psycopg.AsyncConnection]:
    async with _slots:
        async with await psycopg.AsyncConnection.connect(url, row_factory=dict_row) as conn:
            yield conn


async def create_schema(url: str) -> None:
    async with await psycopg.AsyncConnection.connect(url) as conn:
        await conn.execute(SCHEMA)

from psycopg.types.json import Jsonb


async def store_ai_result(conn, study_id: str, model: dict, raw: dict, findings: list[dict], warnings: list,
                          content_hash: str) -> tuple[int, bool]:
    cur = await conn.execute(
        "select id, content_hash from ai_result where platform_study_id = %s order by id desc limit 1", (study_id,)
    )
    latest = await cur.fetchone()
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
        geometry = dict(f.get("geometry") or {})
        ai_id = f.get("ai_finding_id") or (geometry.get("pipeline") or {}).get("finding_id")
        if ai_id:
            geometry["ai_finding_id"] = ai_id
        await conn.execute(
            "insert into finding (platform_study_id, key, ai_result_id, sop_instance_uid, frame, box, label, "
            "class_id, confidence, kind, geometry) values (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)",
            (study_id, f"A{result_id}-{f['n']}", result_id, f["sop_instance_uid"], f["frame"], f.get("box"),
             f["label"], f["class_id"], f["confidence"], f.get("kind", "box2d"),
             Jsonb(geometry) if geometry else None),
        )
        if f.get("layer"):
            await conn.execute("insert into heatmap (platform_study_id, finding_key, png) values (%s, %s, %s)",
                               (study_id, f"A{result_id}-{f['n']}", f["layer"]))
    return result_id, True


async def heatmap_png(conn, study_id: str, key: str, sop: str) -> bytes | None:
    cur = await conn.execute(
        "select h.png from heatmap h join finding f on f.platform_study_id = h.platform_study_id and f.key = h.finding_key "
        "where h.platform_study_id = %s and h.finding_key = %s and f.sop_instance_uid = %s", (study_id, key, sop))
    row = await cur.fetchone()
    return bytes(row["png"]) if row else None


async def latest_ai_result(conn, study_id: str) -> dict | None:
    cur = await conn.execute(
        "select id, model_name, model_version, model_info, warnings, received_at, raw from ai_result "
        "where platform_study_id = %s order by id desc limit 1",
        (study_id,),
    )
    return await cur.fetchone()


async def ai_results(conn, study_id: str) -> list[dict]:
    cur = await conn.execute(
        "select id, model_name, model_version, coalesce(raw->>'request_id', raw->'findings_json'->>'request_id') as request_id, "
        "received_at from ai_result "
        "where platform_study_id = %s order by id", (study_id,)
    )
    return await cur.fetchall()


async def all_findings(conn, study_id: str) -> list[dict]:
    cur = await conn.execute(
        "select * from finding where platform_study_id = %s order by ai_result_id, split_part(key, '-', 2)::int", (study_id,)
    )
    return await cur.fetchall()


async def current_findings(conn, study_id: str) -> list[dict]:
    cur = await conn.execute(
        "select * from finding where platform_study_id = %s and current "
        "order by ai_result_id, split_part(key, '-', 2)::int", (study_id,)
    )
    return await cur.fetchall()

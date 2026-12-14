from psycopg.types.json import Jsonb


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

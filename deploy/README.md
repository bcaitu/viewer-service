# Omni viewer service

## Installation

The service is two containers: `bridge` (the viewer and its API) and `db` (Postgres with findings and the doctors'
decisions). It keeps no copy of the images: it reads them from the platform's MinIO with a read-only key.

1. Load the image (or build it from the repository with `docker compose build`):
   ```bash
   docker load < omni-viewer-0.3.0.tar.gz
   ```
2. Create `.env` from `.env.example` and fill every value. MinIO needs two keys:
   - read-only on the studies (`s3:GetObject` on the bucket or folder the platform writes to) for `OBJECT_STORE_*`;
   - write-only on the backup folder (`s3:PutObject` on `BACKUP_BUCKET/BACKUP_PREFIX/*`) for `BACKUP_*`.
3. Start it and check it:
   ```bash
   docker compose up -d
   curl http://127.0.0.1:8130/api/v1/ready      # {"ready": true} once Postgres and MinIO answer
   ```
4. Put `nginx-viewer.conf` into the platform's nginx (subdomain, certificate, iframe only from the platform) and reload nginx.

## Usage

The .NET back-end calls four endpoints with the header `X-API-Key: <BRIDGE_API_KEY>`; the full schema is at `/docs`.

| Call | When |
|---|---|
| `POST /api/v1/studies/{id}/files` `{modality, files: [{file_id, url}]}` | the study's files, or the AI result zip, are in MinIO; `url` is a link into MinIO (a presigned link is fine, it is only used to name the object), or send `bucket` and `key` instead |
| `POST /api/v1/studies/{id}/ai-results` `{model: {name, version}, result}` | mammography, ultrasound and pathology: the AI's boxes |
| `POST /api/v1/sessions` `{platform_study_id, user: {id, name}}` | a doctor opens the results; returns `viewer_url` for the iframe |
| `GET /api/v1/studies/{id}/reviews` | to read the doctors' decisions back |

The viewer link carries its token after `#`, so the token never reaches a server log or another site.

Monitoring: `/api/v1/ready` for health, `/metrics` for Prometheus. Telegram alerts are optional (`ALERT_TELEGRAM_*`).

Backups: every `BACKUP_INTERVAL_HOURS` each table is written to `s3://BACKUP_BUCKET/BACKUP_PREFIX/<time>/<table>.csv.gz`,
then `manifest.json`. Run one now with `POST /api/v1/admin/backup`. To restore into an empty database, start the service
once (it creates the tables), stop `bridge`, then load the tables in this order:
```bash
for t in study study_file ai_result finding decision; do
  gunzip -c $t.csv.gz | docker compose exec -T db psql -U omni -d omni -c "\copy $t from stdin with (format csv, header true)"
done
docker compose exec -T db psql -U omni -d omni -c "select setval(pg_get_serial_sequence('decision','id'), max(id)) from decision; select setval(pg_get_serial_sequence('ai_result','id'), max(id)) from ai_result;"
```

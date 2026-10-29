FROM node:24-bookworm-slim@sha256:c86ecead9e55a5210ac1727de38a4ca840bf03dcaf34dc9749addbf383b1920c AS viewer
RUN apt-get update && apt-get install -y --no-install-recommends git rsync ca-certificates \
    && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@12.8.1
WORKDIR /src
COPY ohif ohif
COPY scripts/build-viewer.sh scripts/build-viewer.sh
RUN ./scripts/build-viewer.sh

FROM python:3.12-slim@sha256:ec948fa5f90f4f8907e89f4800cfd2d2e91e391a4bce4a6afa77ba265bc3a2fe
RUN pip install --no-cache-dir uv==0.10.4 && useradd --create-home --uid 10001 omni
WORKDIR /app
COPY bridge/pyproject.toml bridge/uv.lock ./
RUN uv export --frozen --no-dev --no-emit-project -o requirements.txt \
    && pip install --no-cache-dir -r requirements.txt
COPY bridge/src src
RUN pip install --no-cache-dir --no-deps .
COPY --from=viewer /src/dist/viewer /app/viewer
USER omni
ENV VIEWER_DIST=/app/viewer
EXPOSE 8080
CMD ["uvicorn", "omni_bridge.app:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers"]

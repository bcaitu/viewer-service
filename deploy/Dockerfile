FROM python:3.12-slim@sha256:ec948fa5f90f4f8907e89f4800cfd2d2e91e391a4bce4a6afa77ba265bc3a2fe
RUN pip install --no-cache-dir uv==0.10.4 && useradd --create-home --uid 10001 omni
WORKDIR /app
COPY bridge/pyproject.toml bridge/uv.lock ./
RUN uv export --frozen --no-dev --no-emit-project -o requirements.txt \
    && pip install --no-cache-dir -r requirements.txt
COPY bridge/src src
RUN pip install --no-cache-dir --no-deps .
COPY app /app/viewer
RUN mkdir -p /data/slides && chown omni /data/slides
USER omni
ENV VIEWER_DIST=/app/viewer
EXPOSE 8080
CMD ["uvicorn", "omni_bridge.app:app", "--host", "0.0.0.0", "--port", "8080", "--proxy-headers"]

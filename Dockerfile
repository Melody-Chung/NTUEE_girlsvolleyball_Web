# Team court manager — production image
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8000 \
    VBT_DATA_DIR=/data \
    TZ=Asia/Taipei

WORKDIR /app

COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt

COPY app.py ./
COPY vbt ./vbt
COPY templates ./templates
COPY static ./static
COPY scripts ./scripts

# Run as an unprivileged user; /data holds the database, uploads and keys.
RUN useradd --create-home --uid 10001 vbt \
    && mkdir -p /data \
    && chown -R vbt:vbt /data
USER vbt
VOLUME ["/data"]

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD python -c "import urllib.request,os; urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"PORT\",\"8000\")}/healthz', timeout=4)" || exit 1

# One worker process (the embedded scheduler and SQLite like a single writer),
# threads for concurrency.
CMD ["sh", "-c", "exec gunicorn app:app --bind 0.0.0.0:${PORT} --workers 1 --threads 8 --timeout 120 --forwarded-allow-ips='*' --access-logfile -"]

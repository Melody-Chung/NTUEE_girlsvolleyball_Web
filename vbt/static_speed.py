"""Faster first visits: gzip for the page, scripts and styles, and long browser caching for
static files whose address carries a version (``?v=``, which changes whenever a file changes).

API answers are left alone: they are small and some hold private data.
"""
from __future__ import annotations

import gzip
import threading

from flask import request

COMPRESSIBLE = {"text/html", "text/css", "text/javascript", "application/javascript", "image/svg+xml"}
MIN_BYTES = 1024
_cache: dict[tuple[str, str], bytes] = {}  # (path, etag) -> gzipped static file
_lock = threading.Lock()


def init_app(app) -> None:
    @app.after_request
    def _speed(response):
        static = request.path.startswith("/static/")
        if static and request.args.get("v") and response.status_code in (200, 304):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        if (response.status_code != 200 or response.mimetype not in COMPRESSIBLE
                or request.method != "GET" or response.headers.get("Content-Encoding")):
            return response
        response.vary.add("Accept-Encoding")
        if request.accept_encodings["gzip"] <= 0:
            return response

        etag = response.get_etag()[0] if static else None
        key = (request.path, etag) if etag else None
        packed = _cache.get(key) if key else None
        if packed is None:
            response.direct_passthrough = False
            body = response.get_data()
            if len(body) < MIN_BYTES:
                return response
            packed = gzip.compress(body, 6)
            if key:
                with _lock:
                    for old in [k for k in _cache if k[0] == key[0]]:
                        del _cache[old]
                    _cache[key] = packed
        else:
            response.close()  # the file was opened but isn't needed
        response.direct_passthrough = False
        response.set_data(packed)
        response.headers["Content-Encoding"] = "gzip"
        if etag:
            response.set_etag(etag, weak=True)
        return response

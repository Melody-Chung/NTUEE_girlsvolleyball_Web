"""Authentication, authorization, CSRF and login throttling.

* Logins create a server-signed, HttpOnly session cookie (no more trusting a
  role stored in localStorage).
* Every state-changing request must carry the per-session CSRF token in the
  ``X-CSRF-Token`` header (the frontend fetch wrapper adds it).
* Repeated failed logins from one IP / username are throttled.
"""
from __future__ import annotations

import hmac
import secrets
import threading
import time
from functools import wraps

from flask import abort, g, jsonify, request, session

from . import config, db

SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
ROLES = {"member": 1, "captain": 2}
MIN_PASSWORD_LENGTH = 8

_attempts: dict[str, list[float]] = {}
_attempts_lock = threading.Lock()
LOGIN_WINDOW_SECONDS = 15 * 60
LOGIN_MAX_FAILURES = 8


# ---------------------------------------------------------------------------
# current user
# ---------------------------------------------------------------------------

def load_current_user():
    g.user = None
    user_id = session.get("uid")
    if not user_id:
        return
    row = db.select_one("users", "id, username, role, status, member_type, temp_password", [("eq", "id", user_id)])
    # Session is revoked as soon as the account is removed, rejected or its
    # password changes (pw_stamp mismatch).
    if not row or row["status"] != "approved" or session.get("pw") != password_stamp(user_id):
        session.clear()
        return
    g.user = row


def password_stamp(user_id) -> str:
    row = db.select_one("users", "password", [("eq", "id", user_id)])
    return (row or {}).get("password", "")[-12:]


def current_user():
    return getattr(g, "user", None)


def current_username() -> str:
    user = current_user()
    return user["username"] if user else ""


def is_captain() -> bool:
    user = current_user()
    return bool(user and user["role"] == "captain")


def login_user(user_row, remember: bool, session_days: int):
    session.clear()
    session["uid"] = user_row["id"]
    session["pw"] = password_stamp(user_row["id"])
    session["csrf"] = secrets.token_urlsafe(32)
    session.permanent = bool(remember)
    from datetime import timedelta
    from flask import current_app

    current_app.permanent_session_lifetime = timedelta(days=session_days)


def logout_user():
    session.clear()


def login_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if not current_user():
            return jsonify({"error": "請先登入。", "code": "auth_required"}), 401
        return view(*args, **kwargs)

    return wrapper


def captain_required(view):
    @wraps(view)
    def wrapper(*args, **kwargs):
        if not current_user():
            return jsonify({"error": "請先登入。", "code": "auth_required"}), 401
        if not is_captain():
            return jsonify({"error": "只有隊長可以進行這個操作。", "code": "forbidden"}), 403
        return view(*args, **kwargs)

    return wrapper


# ---------------------------------------------------------------------------
# CSRF
# ---------------------------------------------------------------------------

def csrf_token() -> str:
    token = session.get("csrf")
    if not token:
        token = secrets.token_urlsafe(32)
        session["csrf"] = token
    return token


def check_csrf():
    if request.method in SAFE_METHODS:
        return None
    expected = session.get("csrf")
    supplied = request.headers.get("X-CSRF-Token", "")
    if not expected or not supplied or not hmac.compare_digest(expected, supplied):
        return jsonify({"error": "頁面已過期，請重新整理後再試一次。", "code": "csrf"}), 400
    return None


# ---------------------------------------------------------------------------
# throttling
# ---------------------------------------------------------------------------

def client_ip() -> str:
    # Behind the reverse proxy ProxyFix sets remote_addr correctly.
    return request.remote_addr or "unknown"


def _prune(key):
    now = time.time()
    _attempts[key] = [t for t in _attempts.get(key, []) if now - t < LOGIN_WINDOW_SECONDS]
    return _attempts[key]


def is_throttled(username: str) -> bool:
    with _attempts_lock:
        return (len(_prune(f"ip:{client_ip()}")) >= LOGIN_MAX_FAILURES * 3
                or len(_prune(f"user:{username.lower()}")) >= LOGIN_MAX_FAILURES)


def record_failure(username: str):
    with _attempts_lock:
        for key in (f"ip:{client_ip()}", f"user:{username.lower()}"):
            _prune(key).append(time.time())


def clear_failures(username: str):
    with _attempts_lock:
        _attempts.pop(f"user:{username.lower()}", None)


def validate_new_password(password: str) -> str | None:
    if len(password or "") < MIN_PASSWORD_LENGTH:
        return f"密碼太短：現在 {len(password or '')} 個字，至少要 {MIN_PASSWORD_LENGTH} 個。"
    if password.isdigit():
        return "密碼只有數字，請加上英文字母。"
    if password.isalpha():
        return "密碼只有英文字母，請加上數字。"
    return None


_rate_lock = threading.Lock()
_rate_hits: dict[str, list[float]] = {}


def rate_limited(key: str, limit: int, window_seconds: int) -> bool:
    """Sliding-window limiter (per process). True when ``key`` exceeded ``limit`` hits in the window."""
    now = time.time()
    with _rate_lock:
        hits = [t for t in _rate_hits.get(key, []) if now - t < window_seconds]
        limited = len(hits) >= limit
        if not limited:
            hits.append(now)
        _rate_hits[key] = hits
        if len(_rate_hits) > 5000:  # keep memory bounded
            for stale in [k for k, v in _rate_hits.items() if not v or now - v[-1] > 3600][:2500]:
                _rate_hits.pop(stale, None)
        return limited


def audit(action: str, detail: str = ""):
    db.audit(current_username() or None, action, detail, client_ip())


def configure_app(app):
    app.config.update(
        SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Lax",
        SESSION_COOKIE_SECURE=config.COOKIE_SECURE,
        SESSION_COOKIE_NAME="vbt_session",
        MAX_CONTENT_LENGTH=config.MAX_UPLOAD_MB * 1024 * 1024,
    )

    @app.before_request
    def _before():
        load_current_user()
        if request.path.startswith("/api/") or request.method not in SAFE_METHODS:
            failure = check_csrf()
            if failure is not None:
                return failure
        return None

    @app.after_request
    def _headers(response):
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if request.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        if response.mimetype == "text/html":
            response.headers.setdefault("Content-Security-Policy", CONTENT_SECURITY_POLICY)
        if config.COOKIE_SECURE:
            response.headers.setdefault("Strict-Transport-Security", "max-age=15552000; includeSubDomains")
        return response


# 'unsafe-inline' scripts are still needed for the inline onclick handlers in the templates;
# everything else is limited to this site plus the few CDNs / YouTube embeds the pages use.
CONTENT_SECURITY_POLICY = "; ".join([
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com https://www.youtube.com https://s.ytimg.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com",
    "font-src 'self' data: https://fonts.gstatic.com https://cdnjs.cloudflare.com",
    "img-src 'self' data: blob: https://i.ytimg.com https://img.youtube.com",
    "media-src 'self' blob:",
    "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
    "connect-src 'self' https://fonts.googleapis.com https://fonts.gstatic.com",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
])


def forbid_unless(condition: bool):
    if not condition:
        abort(403)

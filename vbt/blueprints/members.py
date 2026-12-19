"""Per-member home: attendance (leave / "I'm coming") and the team board.

Attendance model
  * active members (現役) are expected at every practice; they record status="absent" (請假) per slot.
  * retired members (退休) are not expected; they record status="attend" (會來) per slot.
  A missing row therefore means "default" for that member type.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta

from flask import Blueprint, jsonify, request

from .. import config, db
from ..security import audit, captain_required, current_user, current_username, is_captain, login_required
from ..team_config import get_config

bp = Blueprint("members", __name__)
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
MAX_REASON = 200
MAX_POST = 2000


def _today() -> str:
    try:
        from zoneinfo import ZoneInfo
        return datetime.now(ZoneInfo(config.TIMEZONE)).date().isoformat()
    except Exception:  # noqa: BLE001 - tz database missing: fall back to local time
        return date.today().isoformat()


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def _slot_keys() -> list[str]:
    return [slot["key"] for slot in get_config()["venue"]["slots"]]


def _member_type(user) -> str:
    return (user or {}).get("member_type") or "active"


def _status_for(user) -> str:
    return "attend" if _member_type(user) == "retired" else "absent"


def _team_users() -> list[dict]:
    filters = [("eq", "status", "approved")]
    if config.BOOTSTRAP_ADMIN_USERNAME:
        filters.append(("neq", "username", config.BOOTSTRAP_ADMIN_USERNAME))
    return db.select("users", "id, username, role, member_type", filters, order_by="username")


def _public_row(row, viewer_is_captain: bool, viewer: str):
    item = {k: row.get(k) for k in ("id", "username", "date", "slot_key", "status", "updated_at")}
    private = bool(row.get("private"))
    item["private"] = private
    item["reason"] = row.get("reason") or ""
    if private and not viewer_is_captain and row.get("username") != viewer:
        item["reason"] = ""
    return item


# ---------------------------------------------------------------------------
# attendance
# ---------------------------------------------------------------------------

@bp.route("/api/attendance", methods=["GET"])
@login_required
def list_attendance():
    start = request.args.get("from") or _today()
    end = request.args.get("to") or (date.fromisoformat(start) + timedelta(days=60)).isoformat()
    if not DATE_RE.match(start) or not DATE_RE.match(end):
        return jsonify({"error": "日期格式錯誤。"}), 400
    rows = db.select("attendance", "*", [("gte", "date", start), ("lte", "date", end)], order_by="date")
    viewer = current_username()
    captain = is_captain()
    return jsonify([_public_row(r, captain, viewer) for r in rows])


@bp.route("/api/attendance", methods=["POST"])
@login_required
def save_attendance():
    data = request.json or {}
    day = str(data.get("date") or "")
    slots = data.get("slots") or []
    if not DATE_RE.match(day):
        return jsonify({"error": "請選擇日期。"}), 400
    try:
        date.fromisoformat(day)
    except ValueError:
        return jsonify({"error": "日期格式錯誤。"}), 400
    if day < _today():
        return jsonify({"error": "不能登記過去的日期。"}), 400
    valid = set(_slot_keys())
    slots = [s for s in slots if s in valid]
    if not slots:
        return jsonify({"error": "請至少選一個時段。"}), 400
    user = current_user()
    status = _status_for(user)
    reason = str(data.get("reason") or "").strip()[:MAX_REASON]
    if status == "absent" and not reason:
        return jsonify({"error": "請填寫請假原因。"}), 400
    private = 1 if data.get("private") else 0
    conn = db.connect()
    with conn:
        for slot in slots:
            conn.execute(
                "INSERT INTO attendance (username, date, slot_key, status, reason, private, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(username, date, slot_key) DO UPDATE SET status=excluded.status, "
                "reason=excluded.reason, private=excluded.private, updated_at=excluded.updated_at",
                (user["username"], day, slot, status, reason, private, _now(), _now()),
            )
    audit("attendance_set", f"{day} {','.join(slots)} {status}")
    return jsonify({"status": "success"})


@bp.route("/api/attendance", methods=["DELETE"])
@login_required
def cancel_attendance():
    data = request.json or {}
    day = str(data.get("date") or "")
    slots = data.get("slots") or _slot_keys()
    if not DATE_RE.match(day):
        return jsonify({"error": "日期格式錯誤。"}), 400
    db.delete("attendance", [("eq", "username", current_username()), ("eq", "date", day), ("in", "slot_key", slots)])
    return jsonify({"status": "success"})


@bp.route("/api/attendance/roster", methods=["GET"])
@captain_required
def roster():
    day = request.args.get("date") or _today()
    if not DATE_RE.match(day):
        return jsonify({"error": "日期格式錯誤。"}), 400
    users = _team_users()
    rows = db.select("attendance", "*", [("eq", "date", day)])
    by_key = {(r["username"], r["slot_key"]): r for r in rows}
    slots = []
    for slot in get_config()["venue"]["slots"]:
        coming, absent, retired = [], [], []
        for user in users:
            record = by_key.get((user["username"], slot["key"]))
            if _member_type(user) == "retired":
                if record and record["status"] == "attend":
                    retired.append({"username": user["username"], "note": record.get("reason") or ""})
            elif record and record["status"] == "absent":
                absent.append({"username": user["username"], "reason": record.get("reason") or ""})
            else:
                coming.append({"username": user["username"]})
        slots.append({"key": slot["key"], "label": slot["label"], "coming": coming, "absent": absent,
                      "retired": retired})
    return jsonify({"date": day, "slots": slots})


# ---------------------------------------------------------------------------
# board
# ---------------------------------------------------------------------------

@bp.route("/api/board", methods=["GET"])
@login_required
def board():
    posts = db.select("board_posts", "*", [("is", "parent_id", None)], order_by="id", desc=True, limit=60)
    ids = [p["id"] for p in posts]
    replies = db.select("board_posts", "*", [("in", "parent_id", ids)], order_by="id") if ids else []
    by_parent: dict[int, list] = {}
    for reply in replies:
        by_parent.setdefault(reply["parent_id"], []).append(reply)
    for post in posts:
        post["replies"] = by_parent.get(post["id"], [])
    viewer = current_username()
    captain = is_captain()
    rows = db.select("attendance", "*", [("gte", "date", _today())], order_by="date", limit=300)
    types = {u["username"]: _member_type(u) for u in _team_users()}
    attendance = [dict(_public_row(r, captain, viewer), member_type=types.get(r["username"], "active"))
                  for r in rows]
    return jsonify({"posts": posts, "attendance": attendance, "today": _today()})


@bp.route("/api/board", methods=["POST"])
@login_required
def create_post():
    data = request.json or {}
    body = str(data.get("body") or "").strip()
    if not body:
        return jsonify({"error": "內容不能是空的。"}), 400
    if len(body) > MAX_POST:
        return jsonify({"error": f"內容最多 {MAX_POST} 字。"}), 400
    parent_id = data.get("parent_id")
    if parent_id is not None:
        parent = db.select_one("board_posts", "id, parent_id", [("eq", "id", parent_id)])
        if not parent or parent.get("parent_id") is not None:
            return jsonify({"error": "找不到要回覆的貼文。"}), 404
    row = db.insert("board_posts", {"username": current_username(), "body": body, "parent_id": parent_id,
                                    "created_at": _now()})[0]
    return jsonify({"status": "success", "post": row})


@bp.route("/api/board/<int:post_id>", methods=["DELETE"])
@login_required
def delete_post(post_id):
    post = db.select_one("board_posts", "id, username", [("eq", "id", post_id)])
    if not post:
        return jsonify({"error": "找不到貼文。"}), 404
    if post["username"] != current_username() and not is_captain():
        return jsonify({"error": "只能刪除自己的貼文。"}), 403
    db.delete("board_posts", [("eq", "parent_id", post_id)])
    db.delete("board_posts", [("eq", "id", post_id)])
    return jsonify({"status": "success"})

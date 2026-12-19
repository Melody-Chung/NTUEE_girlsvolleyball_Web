"""Per-member home: attendance (leave / "I'm coming") and the team board.

Attendance model (free time ranges inside the practice window)
  * active members (現役) are expected for the whole practice; they record status="absent" (請假) ranges.
  * retired members (退休) are not expected; they record status="attend" (會來) ranges.
  Anything not covered by a range is the default for that member type.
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
TIME_RE = re.compile(r"^(\d{1,2}):(\d{2})$")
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


def _practice_window() -> tuple[int, int]:
    slots = get_config()["venue"]["slots"]
    start = min(int(slot.get("start_hour", 18)) for slot in slots) * 60 if slots else 18 * 60
    end = max(int(slot.get("end_hour", 22)) for slot in slots) * 60 if slots else 22 * 60
    return start, end


def _parse_time(value) -> int | None:
    """'18:30' -> 1110; also accepts an int number of minutes."""
    if isinstance(value, int):
        return value
    match = TIME_RE.match(str(value or "").strip())
    if not match:
        return None
    hours, minutes = int(match.group(1)), int(match.group(2))
    if hours > 24 or minutes > 59 or (hours == 24 and minutes):
        return None
    return hours * 60 + minutes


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
    item = {k: row.get(k) for k in ("id", "username", "date", "start_min", "end_min", "status", "created_at")}
    private = bool(row.get("private"))
    item["private"] = private
    item["reason"] = row.get("reason") or ""
    if private and not viewer_is_captain and row.get("username") != viewer:
        item["reason"] = ""
    return item


# ---------------------------------------------------------------------------
# attendance (free time ranges)
# ---------------------------------------------------------------------------

@bp.route("/api/attendance", methods=["GET"])
@login_required
def list_attendance():
    start = request.args.get("from") or _today()
    end = request.args.get("to") or (date.fromisoformat(start) + timedelta(days=60)).isoformat()
    if not DATE_RE.match(start) or not DATE_RE.match(end):
        return jsonify({"error": "日期格式錯誤。"}), 400
    rows = db.select("attendance_ranges", "*", [("gte", "date", start), ("lte", "date", end)], order_by="date")
    viewer = current_username()
    captain = is_captain()
    return jsonify([_public_row(r, captain, viewer) for r in rows])


@bp.route("/api/attendance", methods=["POST"])
@login_required
def save_attendance():
    data = request.json or {}
    day = str(data.get("date") or "")
    if not DATE_RE.match(day):
        return jsonify({"error": "請選擇日期。"}), 400
    try:
        date.fromisoformat(day)
    except ValueError:
        return jsonify({"error": "日期格式錯誤。"}), 400
    if day < _today():
        return jsonify({"error": "不能登記過去的日期。"}), 400
    start, end = _parse_time(data.get("start")), _parse_time(data.get("end"))
    window_start, window_end = _practice_window()
    if start is None or end is None:
        return jsonify({"error": "請選擇開始與結束時間。"}), 400
    if end <= start:
        return jsonify({"error": "結束時間要晚於開始時間。"}), 400
    start, end = max(start, window_start), min(end, window_end)
    if end <= start:
        return jsonify({"error": "時間不在練球時段內。"}), 400
    user = current_user()
    status = _status_for(user)
    reason = str(data.get("reason") or "").strip()[:MAX_REASON]
    if status == "absent" and not reason:
        return jsonify({"error": "請填寫請假原因。"}), 400
    private = 1 if data.get("private") else 0

    # Merge with this member's overlapping or touching ranges on the same day.
    conn = db.connect()
    with conn:
        existing = conn.execute(
            "SELECT id, start_min, end_min FROM attendance_ranges WHERE username=? AND date=? AND status=?",
            (user["username"], day, status),
        ).fetchall()
        merged_ids = []
        for row in existing:
            if row["start_min"] <= end and row["end_min"] >= start:
                start, end = min(start, row["start_min"]), max(end, row["end_min"])
                merged_ids.append(row["id"])
        if merged_ids:
            conn.execute(f"DELETE FROM attendance_ranges WHERE id IN ({','.join('?' for _ in merged_ids)})", merged_ids)
        cursor = conn.execute(
            "INSERT INTO attendance_ranges (username, date, start_min, end_min, status, reason, private, created_at) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            (user["username"], day, start, end, status, reason, private, _now()),
        )
    audit("attendance_set", f"{day} {start}-{end} {status}")
    return jsonify({"status": "success", "id": cursor.lastrowid, "start_min": start, "end_min": end})


@bp.route("/api/attendance/<int:record_id>", methods=["DELETE"])
@login_required
def cancel_attendance(record_id):
    row = db.select_one("attendance_ranges", "id, username", [("eq", "id", record_id)])
    if not row:
        return jsonify({"error": "找不到這筆登記。"}), 404
    if row["username"] != current_username() and not is_captain():
        return jsonify({"error": "只能取消自己的登記。"}), 403
    db.delete("attendance_ranges", [("eq", "id", record_id)])
    return jsonify({"status": "success"})


@bp.route("/api/attendance/roster", methods=["GET"])
@captain_required
def roster():
    """Everyone's ranges for one day; the browser draws the headcount timeline from it."""
    day = request.args.get("date") or _today()
    if not DATE_RE.match(day):
        return jsonify({"error": "日期格式錯誤。"}), 400
    rows = db.select("attendance_ranges", "*", [("eq", "date", day)], order_by="start_min")
    by_user: dict[str, list] = {}
    for row in rows:
        by_user.setdefault(row["username"], []).append(
            {"id": row["id"], "start_min": row["start_min"], "end_min": row["end_min"], "status": row["status"],
             "reason": row.get("reason") or ""})
    members = []
    for user in _team_users():
        member_type = _member_type(user)
        wanted = "attend" if member_type == "retired" else "absent"
        ranges = [r for r in by_user.get(user["username"], []) if r["status"] == wanted]
        if member_type == "retired" and not ranges:
            continue  # retired members only appear when they said they are coming
        members.append({"username": user["username"], "member_type": member_type, "ranges": ranges})
    window_start, window_end = _practice_window()
    slots = [{"key": s["key"], "label": s["label"], "start_min": int(s["start_hour"]) * 60,
              "end_min": int(s["end_hour"]) * 60} for s in get_config()["venue"]["slots"]]
    return jsonify({"date": day, "window": {"start_min": window_start, "end_min": window_end},
                    "slots": slots, "members": members})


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
    rows = db.select("attendance_ranges", "*", [("gte", "date", _today())], order_by="date", limit=300)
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

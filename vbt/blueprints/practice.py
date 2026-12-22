"""Practice calendar API: everyone can see it, the captain edits this month and next.

Matches (盃賽 / 時間 / 對手) are marked on the same calendar; each has a post to comment on."""
from __future__ import annotations

import re
from datetime import date, timedelta

from flask import Blueprint, jsonify, request

from .. import db
from ..security import audit, captain_required, current_username, login_required
from ..services import cup_matches as cm
from ..services import practice_days as pd
from ..services import posts as posts_svc
from .members import _parse_time, _today
from .posts import delete_post_rows

bp = Blueprint("practice", __name__)
MONTH_RE = re.compile(r"^\d{4}-\d{2}$")


def _editable_months() -> list[str]:
    today = date.fromisoformat(_today())
    nxt = date(today.year + (today.month == 12), today.month % 12 + 1, 1)
    return [today.isoformat()[:7], nxt.isoformat()[:7]]


@bp.route("/api/practice_calendar", methods=["GET"])
def calendar_month():
    month = request.args.get("month") or _today()[:7]
    if not MONTH_RE.match(month) or not 1 <= int(month[5:]) <= 12:
        return jsonify({"error": "月份格式錯誤。"}), 400
    view = pd.month_view(month)
    matches = cm.by_date(f"{month}-01", f"{month}-31")
    for day in view["days"]:
        day["week"] = posts_svc.week_label(date.fromisoformat(day["date"]))  # 'W16' / '寒訓' / '暑訓'
        day["matches"] = [{k: m[k] for k in ("id", "date", "time", "cup", "opponent", "note", "post_id", "friendly", "end_time")}
                          for m in matches.get(day["date"], [])]
    view["editable"] = month in _editable_months()
    view["semester"] = posts_svc.semester_info(date.fromisoformat(_today()))
    view["today"] = _today()
    return jsonify(view)


@bp.route("/api/practice_calendar/upcoming", methods=["GET"])
@login_required
def calendar_upcoming():
    """Next practice days, each with whether its 練球文 is out (leave only on those)."""
    today = _today()
    out = []
    for info in pd.upcoming(count=8):
        publish = posts_svc.practice_publish_date(info["date"])
        out.append({**info, "published": posts_svc.is_practice_published(info["date"], today),
                    "publish_on": publish.isoformat()})
    return jsonify(out)


@bp.route("/api/practice_calendar/<day>", methods=["PUT"])
@captain_required
def calendar_set(day):
    try:
        date.fromisoformat(day)
    except ValueError:
        return jsonify({"error": "日期格式錯誤。"}), 400
    if day[:7] not in _editable_months():
        return jsonify({"error": "只能排這個月和下個月。"}), 400
    data = request.json or {}
    practice = bool(data.get("practice"))
    start, end = pd.default_window()
    if practice:
        start = _parse_time(data.get("start")) if data.get("start") is not None else start
        end = _parse_time(data.get("end")) if data.get("end") is not None else end
        if start is None or end is None or end <= start:
            return jsonify({"error": "結束時間要晚於開始時間。"}), 400
    info = pd.set_day(day, practice, start, end, current_username())
    if practice:
        posts_svc.refresh_practice_post(day)  # time changed -> the 練球文 shows the new time
        posts_svc.publish_due_practice_posts(_today(), [day])  # a 寒訓 / 暑訓 day goes out right away
    else:
        posts_svc.withdraw_practice_posts([day])  # no practice: its 練球文 goes (kept if anyone commented)
    audit("practice_day", f"{day} {'on' if practice else 'off'} {start}-{end}")
    return jsonify(info)


@bp.route("/api/practice_calendar/semester_start", methods=["PUT"])
@captain_required
def calendar_semester_start():
    """Week 1 of a semester (16 weeks; after that the 練球文 are 寒訓 / 暑訓)."""
    try:
        picked = date.fromisoformat(str((request.json or {}).get("date") or ""))
    except ValueError:
        return jsonify({"error": "日期格式錯誤。"}), 400
    start = posts_svc.week_sunday(picked)  # weeks run Sunday to Saturday
    posts_svc.set_semester_start(start)
    # retitle that semester's 練球文 ([W..] / 寒訓 / 暑訓); captain-edited ones are left alone
    until = (start + timedelta(weeks=30)).isoformat()
    days = db.select("posts", "event_date", [("eq", "category", "practice"), ("eq", "auto", 1),
                                             ("gte", "event_date", start.isoformat()), ("lte", "event_date", until)])
    for row in days:
        posts_svc.refresh_practice_post(row["event_date"])
    posts_svc.retract_early_practice_posts(_today())  # the break may have moved: take back /
    posts_svc.publish_due_practice_posts(_today())    # put out what that changes
    audit("semester_start", start.isoformat())
    return jsonify(posts_svc.semester_info(date.fromisoformat(_today())) | {"set": start.isoformat()})


@bp.route("/api/practice_calendar/<month>/reset", methods=["POST"])
@captain_required
def calendar_reset(month):
    if month not in _editable_months():
        return jsonify({"error": "只能排這個月和下個月。"}), 400
    pd.reset_month(month)
    days = [r["event_date"] for r in db.select("posts", "event_date", [
        ("eq", "category", "practice"), ("eq", "auto", 1),
        ("gte", "event_date", f"{month}-01"), ("lte", "event_date", f"{month}-31")])]
    posts_svc.withdraw_practice_posts(days)  # back to the weekly days: drop the ones that aren't
    posts_svc.publish_due_practice_posts(_today())
    audit("practice_month_reset", month)
    return jsonify(pd.month_view(month))


# --- matches on the calendar ---------------------------------------------------------

def _match_fields(data) -> tuple[dict | None, str | None]:
    day = str(data.get("date") or "")
    try:
        date.fromisoformat(day)
    except ValueError:
        return None, "日期格式錯誤。"
    friendly = 1 if data.get("friendly") else 0
    cup = "友誼賽" if friendly else str(data.get("cup") or "").strip()[:cm.MAX_CUP]
    if not cup:
        return None, "請填盃賽名稱。"
    time = str(data.get("time") or "").strip()
    if time and _parse_time(time) is None:
        return None, "時間格式錯誤（例如 13:00）。"
    if time:
        minutes = _parse_time(time)
        time = f"{minutes // 60:02d}:{minutes % 60:02d}"
    end_time = ""
    if friendly:  # a friendly takes part of the evening: from when until when
        start, end = _parse_time(time) if time else None, _parse_time(str(data.get("end_time") or "").strip())
        if start is None or end is None:
            return None, "請選友誼賽幾點到幾點。"
        if end <= start:
            return None, "友誼賽的結束時間要比開始晚。"
        end_time = f"{end // 60:02d}:{end % 60:02d}"
    return {"date": day, "time": time, "cup": cup, "friendly": friendly, "end_time": end_time,
            "opponent": str(data.get("opponent") or "").strip()[:cm.MAX_OPPONENT],
            "note": str(data.get("note") or "").replace("\r\n", "\n").strip()[:cm.MAX_NOTE]}, None


def _friendly_overlap(fields: dict, match_id: int = 0):
    """409 when another friendly has (part of) this time; maybe the other captain arranged it a minute ago."""
    if not fields["friendly"] or (request.json or {}).get("again"):
        return None
    for other in cm.by_date(fields["date"], fields["date"]).get(fields["date"], []):
        if other["friendly"] and other["id"] != match_id and other["time"] < fields["end_time"] and fields["time"] < other["end_time"]:
            who = f"跟{other['opponent']}" if other["opponent"] else ""
            return jsonify({"error": f"{other['time']}–{other['end_time']} 已經{who}約了友誼賽。", "code": "friendly_taken"}), 409
    return None


@bp.route("/api/cup_matches", methods=["POST"])
@captain_required
def match_create():
    fields, error = _match_fields(request.json or {})
    if error:
        return jsonify({"error": error}), 400
    taken = _friendly_overlap(fields)
    if taken:
        return taken
    match_id = db.insert("cup_matches", {**fields, "created_by": current_username(), "created_at": cm._now(),
                                         "updated_at": cm._now()})[0]["id"]
    post_id = cm.sync_post(match_id)
    audit("cup_match_create", f"{fields['date']} {fields['cup']}")
    return jsonify({**db.select_one("cup_matches", "*", [("eq", "id", match_id)]), "post_id": post_id}), 201


@bp.route("/api/cup_matches/<int:match_id>", methods=["PUT"])
@captain_required
def match_update(match_id):
    existing = db.select_one("cup_matches", "*", [("eq", "id", match_id)])
    if not existing:
        return jsonify({"error": "找不到這場比賽。"}), 404
    fields, error = _match_fields({**existing, **(request.json or {})})
    if error:
        return jsonify({"error": error}), 400
    taken = _friendly_overlap(fields, match_id)
    if taken:
        return taken
    db.update("cup_matches", {**fields, "updated_at": cm._now()}, [("eq", "id", match_id)])
    cm.sync_post(match_id)
    audit("cup_match_update", f"{match_id} {fields['cup']}")
    return jsonify(db.select_one("cup_matches", "*", [("eq", "id", match_id)]))


@bp.route("/api/cup_matches/<int:match_id>", methods=["DELETE"])
@captain_required
def match_delete(match_id):
    existing = db.select_one("cup_matches", "*", [("eq", "id", match_id)])
    if not existing:
        return jsonify({"error": "找不到這場比賽。"}), 404
    if existing.get("post_id"):
        delete_post_rows(existing["post_id"])  # the match post and its comments go with it
    db.delete("cup_matches", [("eq", "id", match_id)])
    audit("cup_match_delete", f"{match_id} {existing['cup']}")
    return jsonify({"status": "success"})

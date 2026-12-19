"""Practice calendar API: everyone can see it, the captain edits this month and next."""
from __future__ import annotations

import re
from datetime import date

from flask import Blueprint, jsonify, request

from ..security import audit, captain_required, current_username, login_required
from ..services import practice_days as pd
from ..services import posts as posts_svc
from .members import _parse_time, _today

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
    view["editable"] = month in _editable_months()
    view["today"] = _today()
    return jsonify(view)


@bp.route("/api/practice_calendar/upcoming", methods=["GET"])
@login_required
def calendar_upcoming():
    return jsonify(pd.upcoming(count=8))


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
    audit("practice_day", f"{day} {'on' if practice else 'off'} {start}-{end}")
    return jsonify(info)


@bp.route("/api/practice_calendar/<month>/reset", methods=["POST"])
@captain_required
def calendar_reset(month):
    if month not in _editable_months():
        return jsonify({"error": "只能排這個月和下個月。"}), 400
    pd.reset_month(month)
    audit("practice_month_reset", month)
    return jsonify(pd.month_view(month))

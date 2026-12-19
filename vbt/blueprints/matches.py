"""Match scouting: live score + per-player event log (stats are derived in the
browser from the event log, so the stored content is just JSON)."""
from __future__ import annotations

import json
from datetime import datetime

from flask import Blueprint, jsonify, request

from .. import db
from ..security import current_username, is_captain, login_required

bp = Blueprint("matches", __name__)
MAX_CONTENT_BYTES = 2_000_000


def _now():
    return datetime.now().isoformat(timespec="seconds")


def _row(row, with_content=False):
    item = {k: row.get(k) for k in ("id", "title", "opponent", "match_date", "status", "created_by", "created_at",
                                    "updated_at")}
    content = {}
    try:
        content = json.loads(row.get("content") or "{}")
    except json.JSONDecodeError:
        pass
    sets = content.get("sets") or []
    item["sets_won"] = sum(1 for s in sets if s.get("winner") == "us")
    item["sets_lost"] = sum(1 for s in sets if s.get("winner") == "them")
    item["set_scores"] = [[s.get("us", 0), s.get("them", 0)] for s in sets]
    if with_content:
        item["content"] = content
    return item


def _clean(data):
    content = data.get("content") if isinstance(data.get("content"), dict) else {}
    encoded = json.dumps(content, ensure_ascii=False)
    if len(encoded.encode()) > MAX_CONTENT_BYTES:
        raise ValueError("比賽紀錄太大了。")
    status = data.get("status") if data.get("status") in {"live", "finished"} else "live"
    return {
        "title": str(data.get("title") or "").strip()[:80],
        "opponent": str(data.get("opponent") or "").strip()[:80],
        "match_date": str(data.get("match_date") or "")[:10] or datetime.now().strftime("%Y-%m-%d"),
        "status": status,
        "content": encoded,
    }


@bp.route("/api/matches", methods=["GET", "POST"])
@login_required
def matches():
    if request.method == "GET":
        rows = db.select("matches", "*", order_by="match_date", desc=True, limit=200)
        return jsonify([_row(r) for r in rows])
    try:
        values = _clean(request.json or {})
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    values.update({"created_by": current_username(), "created_at": _now(), "updated_at": _now()})
    row = db.insert("matches", values)[0]
    return jsonify(_row(row, with_content=True))


@bp.route("/api/matches/<int:match_id>", methods=["GET", "PUT", "DELETE"])
@login_required
def match_detail(match_id):
    row = db.select_one("matches", "*", [("eq", "id", match_id)])
    if not row:
        return jsonify({"error": "找不到這場比賽。"}), 404
    if request.method == "GET":
        return jsonify(_row(row, with_content=True))
    if request.method == "DELETE":
        if not is_captain() and row.get("created_by") != current_username():
            return jsonify({"error": "只有隊長或建立者可以刪除。"}), 403
        db.delete("matches", [("eq", "id", match_id)])
        return jsonify({"status": "success"})
    data = request.json or {}
    if data.get("base_updated_at") and data["base_updated_at"] != row.get("updated_at") and not data.get("force"):
        return jsonify({"error": "這場比賽已在其他裝置更新。", "code": "conflict",
                        "match": _row(row, with_content=True)}), 409
    try:
        values = _clean(data)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400
    values["updated_at"] = _now()
    updated = db.update("matches", values, [("eq", "id", match_id)])[0]
    return jsonify(_row(updated, with_content=True))

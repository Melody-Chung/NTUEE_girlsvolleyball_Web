"""Lineup board (排隊形): saved formations with several steps to walk through a play.

Anyone on the team can open the board and play with it (the working copy stays on their device);
saving to the team's list, renaming and deleting are captain-only, like the rest of 比賽."""
from __future__ import annotations

import json

from flask import Blueprint, jsonify, request

from .. import db
from ..security import audit, captain_required, current_username, login_required
from .members import _member_type, _now, _team_users

bp = Blueprint("lineups", __name__)

MAX_NAME = 40
MAX_BYTES = 200_000
MAX_PLAYERS = 14
MAX_FRAMES = 30
ROLES = {"S", "OH", "MB", "OP", "BK", "L", ""}  # 舉球 大砲 攔中 對角 背 自由


def _payload(row) -> dict:
    try:
        data = json.loads(row.get("data") or "{}")
    except ValueError:
        data = {}
    return {"id": row["id"], "name": row["name"], "data": data, "created_by": row.get("created_by"),
            "updated_at": row.get("updated_at")}


def _clean(body) -> tuple[dict | None, str | None]:
    name = str(body.get("name") or "").strip()
    if not name:
        return None, "請幫隊形取個名字。"
    if len(name) > MAX_NAME:
        return None, f"名字最多 {MAX_NAME} 個字。"
    data = body.get("data")
    if not isinstance(data, dict):
        return None, "隊形資料格式錯誤。"
    players, frames = data.get("players"), data.get("frames")
    if not isinstance(players, list) or not isinstance(frames, list) or not frames:
        return None, "隊形資料格式錯誤。"
    if len(players) > MAX_PLAYERS or len(frames) > MAX_FRAMES:
        return None, f"最多 {MAX_PLAYERS} 位球員、{MAX_FRAMES} 個步驟。"
    if any(not isinstance(p, dict) or p.get("role", "") not in ROLES or len(str(p.get("name") or "")) > 20
           for p in players):
        return None, "球員資料格式錯誤。"
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    if len(text.encode("utf-8")) > MAX_BYTES:
        return None, "隊形太大了（線條太多），請清掉一些再存。"
    return {"name": name, "data": text}, None


@bp.route("/api/lineups", methods=["GET"])
@login_required
def list_lineups():
    rows = db.select("lineups", "*", order_by="updated_at", desc=True)
    return jsonify([_payload(r) for r in rows])


@bp.route("/api/lineups/members", methods=["GET"])
@login_required
def lineup_members():
    """Names to pick from: active members first, then retired ones."""
    users = [{"username": u["username"], "member_type": _member_type(u)} for u in _team_users()]
    return jsonify(sorted(users, key=lambda u: (u["member_type"] != "active", u["username"])))


@bp.route("/api/lineups", methods=["POST"])
@captain_required
def create_lineup():
    values, error = _clean(request.json or {})
    if error:
        return jsonify({"error": error}), 400
    row = db.insert("lineups", {**values, "created_by": current_username(), "created_at": _now(),
                                "updated_at": _now()})[0]
    audit("lineup_create", f"{row['id']} {values['name']}")
    return jsonify(_payload(row)), 201


@bp.route("/api/lineups/<int:lineup_id>", methods=["PUT"])
@captain_required
def update_lineup(lineup_id):
    if not db.select_one("lineups", "id", [("eq", "id", lineup_id)]):
        return jsonify({"error": "找不到這個隊形。"}), 404
    values, error = _clean(request.json or {})
    if error:
        return jsonify({"error": error}), 400
    db.update("lineups", {**values, "updated_at": _now()}, [("eq", "id", lineup_id)])
    audit("lineup_update", str(lineup_id))
    return jsonify(_payload(db.select_one("lineups", "*", [("eq", "id", lineup_id)])))


@bp.route("/api/lineups/<int:lineup_id>", methods=["DELETE"])
@captain_required
def delete_lineup(lineup_id):
    if not db.select_one("lineups", "id", [("eq", "id", lineup_id)]):
        return jsonify({"error": "找不到這個隊形。"}), 404
    db.delete("lineups", [("eq", "id", lineup_id)])
    audit("lineup_delete", str(lineup_id))
    return jsonify({"status": "success"})

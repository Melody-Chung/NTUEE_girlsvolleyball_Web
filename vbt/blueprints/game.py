"""小遊戲 (排球派對): rooms for playing with teammates who are online.

The host's browser runs the game; the server only relays: the host posts the game state and
reads everyone's buttons, the others post their buttons and read the state (about 15 times a
second while playing). Rooms live in memory - the site runs as one gunicorn process - and go
away when the host stops syncing."""
from __future__ import annotations

import secrets
import threading
import time

from flask import Blueprint, jsonify, request

from ..security import current_username, login_required
from .members import _team_users

bp = Blueprint("game", __name__)

ROOM_TTL = 30          # host silent this long = room closed
MEMBER_TTL = 12        # a player silent this long has left
INVITE_TTL = 120       # an invitation shows for this long
MAX_MEMBERS = 5        # besides the host
MAX_STATE_BYTES = 24_000
INPUT_KEYS = {"l", "r", "j", "h", "jc", "hc"}

_rooms: dict[str, dict] = {}
_lock = threading.Lock()


def _prune(now: float) -> None:
    for room_id in [rid for rid, room in _rooms.items() if now - room["host_seen"] > ROOM_TTL]:
        _rooms.pop(room_id, None)
    for room in _rooms.values():
        room["members"] = {u: m for u, m in room["members"].items() if now - m["seen"] < MEMBER_TTL}
        room["invited"] = {u: t for u, t in room["invited"].items() if now - t < INVITE_TTL}


def _room_for(room_id: str):
    return _rooms.get(room_id)


def _public(room: dict, _now: float = 0) -> dict:
    return {
        "id": room["id"], "host": room["host"], "status": room["status"], "lobby": room["lobby"],
        "members": sorted(room["members"]), "invited": sorted(room["invited"]),
    }


def _clean_input(raw) -> dict:
    if not isinstance(raw, dict):
        return {}
    out = {}
    for key in INPUT_KEYS:
        value = raw.get(key)
        if key in ("jc", "hc"):
            out[key] = int(value) if isinstance(value, (int, float)) and 0 <= value < 10**9 else 0
        else:
            out[key] = bool(value)
    return out


@bp.route("/api/game/rooms", methods=["POST"])
@login_required
def create_room():
    me = current_username()
    now = time.time()
    with _lock:
        _prune(now)
        for room_id in [rid for rid, r in _rooms.items() if r["host"] == me]:
            _rooms.pop(room_id)  # one room per host
        room_id = secrets.token_urlsafe(6)
        _rooms[room_id] = {"id": room_id, "host": me, "status": "lobby", "lobby": {}, "state": None, "seq": 0,
                           "members": {}, "invited": {}, "declined": set(), "host_seen": now}
        return jsonify(_public(_rooms[room_id], now))


@bp.route("/api/game/rooms/<room_id>/invite", methods=["POST"])
@login_required
def invite(room_id):
    username = str((request.json or {}).get("username") or "")
    if username not in {u["username"] for u in _team_users()} or username == current_username():
        return jsonify({"error": "找不到這位隊友。"}), 400
    now = time.time()
    with _lock:
        _prune(now)
        room = _room_for(room_id)
        if not room or room["host"] != current_username():
            return jsonify({"error": "房間已經關了。"}), 404
        if len(room["members"]) >= MAX_MEMBERS:
            return jsonify({"error": f"最多 {MAX_MEMBERS + 1} 個人一起玩。"}), 400
        room["invited"][username] = now
        room["declined"].discard(username)
        return jsonify(_public(room, now))


@bp.route("/api/game/invites", methods=["GET"])
@login_required
def my_invites():
    me = current_username()
    now = time.time()
    with _lock:
        _prune(now)
        out = [{"room": r["id"], "host": r["host"], "status": r["status"], "at": r["invited"][me]}
               for r in _rooms.values() if me in r["invited"] and me not in r["members"]]
    return jsonify(sorted(out, key=lambda i: -i["at"]))


@bp.route("/api/game/rooms/<room_id>/join", methods=["POST"])
@login_required
def join(room_id):
    me = current_username()
    now = time.time()
    with _lock:
        _prune(now)
        room = _room_for(room_id)
        if not room:
            return jsonify({"error": "房間已經關了。"}), 404
        if me not in room["invited"] and me not in room["members"]:
            return jsonify({"error": "要先被邀請才能加入。"}), 403
        if len(room["members"]) >= MAX_MEMBERS and me not in room["members"]:
            return jsonify({"error": "房間滿了。"}), 400
        room["invited"].pop(me, None)
        room["members"][me] = {"seen": now, "input": {}}
        return jsonify(_public(room, now))


@bp.route("/api/game/rooms/<room_id>/decline", methods=["POST"])
@login_required
def decline(room_id):
    me = current_username()
    with _lock:
        room = _room_for(room_id)
        if room:
            room["invited"].pop(me, None)
            room["declined"].add(me)
    return jsonify({"status": "ok"})


@bp.route("/api/game/rooms/<room_id>/leave", methods=["POST"])
@login_required
def leave(room_id):
    me = current_username()
    with _lock:
        room = _room_for(room_id)
        if room and room["host"] == me:
            _rooms.pop(room_id, None)  # the host leaving closes the room
        elif room:
            room["members"].pop(me, None)
    return jsonify({"status": "ok"})


@bp.route("/api/game/rooms/<room_id>/sync", methods=["POST"])
@login_required
def sync(room_id):
    """Host: posts {lobby, status, state}, gets everyone's buttons.
    Player: posts {input}, gets the room and the latest state."""
    me = current_username()
    now = time.time()
    if request.content_length and request.content_length > MAX_STATE_BYTES:
        return jsonify({"error": "too large"}), 413
    data = request.get_json(silent=True) or {}
    with _lock:
        room = _room_for(room_id)
        if not room or now - room["host_seen"] > ROOM_TTL:
            _rooms.pop(room_id, None)
            return jsonify({"error": "房間已經關了。", "closed": True}), 404
        if room["host"] == me:
            room["host_seen"] = now
            if isinstance(data.get("lobby"), dict):
                room["lobby"] = data["lobby"]
            if data.get("status") in ("lobby", "playing", "ended"):
                room["status"] = data["status"]
            if "state" in data:
                room["state"] = data["state"]
                room["seq"] += 1
            _prune(now)
            return jsonify({**_public(room, now), "declined": sorted(room["declined"]),
                            "inputs": {u: m["input"] for u, m in room["members"].items()}})
        member = room["members"].get(me)
        if not member:
            return jsonify({"error": "你不在這個房間。", "closed": True}), 403
        member["seen"] = now
        member["input"] = _clean_input(data.get("input"))
        return jsonify({**_public(room, now), "state": room["state"], "seq": room["seq"]})

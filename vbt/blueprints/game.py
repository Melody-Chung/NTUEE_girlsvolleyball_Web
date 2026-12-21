"""小遊戲 (排球派對): rooms for playing with teammates who are online.

The host's browser runs the game; the server only relays: the host posts the game state and
reads everyone's buttons, the others post their buttons and read the state (about 15 times a
second while playing). Rooms live in memory - the site runs as one gunicorn process - and go
away when the host stops syncing.

The leaderboard keeps solo games (one person against the computer): 合作挑戰 by score, 對戰電腦 by
精彩分 of a match, a top 5 for each level (簡單 / 普通 / 困難 / 地獄). Scores come from the player's browser,
so they are capped, not proven."""
from __future__ import annotations

import json
import re
import secrets
import threading
import time
from datetime import datetime

from flask import Blueprint, jsonify, request

from .. import db
from ..security import current_username, login_required, rate_limited
from .members import _team_users

bp = Blueprint("game", __name__)

ROOM_TTL = 30          # host silent this long = room closed
MEMBER_TTL = 12        # a player silent this long has left
INVITE_TTL = 120       # an invitation shows for this long
MAX_MEMBERS = 5        # besides the host
MAX_STATE_BYTES = 24_000
INPUT_KEYS = {"l", "r", "j", "h", "b", "u", "jc", "hc", "bc", "uc"}  # move, jump, 扣, 下手, 上手 + press counters

SCORE_MODES = {"coop", "versus"}
SCORE_LEVELS = ("easy", "normal", "hard", "hell")
SCORE_CAP = 50_000
BOARD_SIZE = 5  # per level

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
        if key in ("jc", "hc", "bc", "uc"):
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


# --- leaderboard ---------------------------------------------------------------------------

@bp.route("/api/game/scores", methods=["POST"])
@login_required
def submit_score():
    me = current_username()
    data = request.json or {}
    mode, level, score = data.get("mode"), data.get("level"), data.get("score")
    if mode not in SCORE_MODES or level not in SCORE_LEVELS or not isinstance(score, (int, float)) or isinstance(score, bool):
        return jsonify({"error": "分數格式不對。"}), 400
    if rate_limited(f"game-score:{me}", 30, 3600):
        return jsonify({"error": "太多次了，等一下再來。"}), 429
    score = max(0, min(SCORE_CAP, int(score)))
    detail = {"won": bool(data.get("won"))}
    if mode == "versus":
        margin = _margin(data.get("points"))
        if margin is None:
            return jsonify({"error": "比數格式不對。"}), 400
        detail["won"] = margin > 0
    for key in ("points", "orders", "stars"):
        value = data.get(key)
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            detail[key] = max(0, min(999, int(value)))
        elif key == "points" and isinstance(value, str) and len(value) <= 9:
            detail[key] = value
    db.insert("game_scores", {"username": me, "mode": mode, "level": level, "score": score,
                              "detail": json.dumps(detail, ensure_ascii=False),
                              "created_at": datetime.now().isoformat(timespec="seconds")})
    board = _board(mode, me)
    board["level"] = level
    board["me"] = board["levels"][level]["me"]  # where this game's level puts you
    return jsonify(board)


@bp.route("/api/game/leaderboard", methods=["GET"])
@login_required
def leaderboard():
    mode = request.args.get("mode") or "coop"
    if mode not in SCORE_MODES:
        return jsonify({"error": "沒有這種排行榜。"}), 400
    return jsonify(_board(mode, current_username()))


def _margin(points) -> int | None:
    """"11-9" (mine-theirs) -> 2; None when it isn't a match score."""
    found = re.fullmatch(r"([0-9]{1,2})-([0-9]{1,2})", points) if isinstance(points, str) else None
    return int(found[1]) - int(found[2]) if found else None


def _order(mode: str, row: dict) -> tuple:
    """Sort key, best first: 合作挑戰 by score; 對戰 by the match score (a win, then the margin), then the total."""
    if mode == "coop":
        return (-row["score"], row["created_at"] or "")
    margin = _margin(json.loads(row["detail"] or "{}").get("points"))
    margin = -100 if margin is None else margin  # any win has a positive margin, so wins come first
    return (-margin, -row["score"], row["created_at"] or "")


def _board(mode: str, me: str) -> dict:
    """For each level, everyone's best game, best first (top 5); ``me`` = the viewer's best and rank."""
    team = {u["username"] for u in _team_users()}
    best: dict[tuple[str, str], dict] = {}
    for row in db.select("game_scores", "*", [("eq", "mode", mode)]):
        if row["username"] not in team or row["level"] not in SCORE_LEVELS:
            continue
        key = (row["level"], row["username"])
        held = best.get(key)
        if not held or _order(mode, row) < _order(mode, held):
            best[key] = row
    levels = {}
    for level in SCORE_LEVELS:
        rows = sorted((r for (lv, _), r in best.items() if lv == level), key=lambda r: _order(mode, r))
        entries = [{"rank": i + 1, "username": r["username"], "score": r["score"], "level": level,
                    "detail": json.loads(r["detail"] or "{}"), "at": (r["created_at"] or "")[:10]}
                   for i, r in enumerate(rows)]
        levels[level] = {"entries": entries[:BOARD_SIZE], "me": next((e for e in entries if e["username"] == me), None)}
    return {"mode": mode, "levels": levels}

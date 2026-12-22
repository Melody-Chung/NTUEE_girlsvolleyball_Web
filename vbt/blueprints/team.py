"""隊員: the team roster with everyone's profile (頭貼, 暱稱, 系級, 位置…) and a Discord-like
online status. Everyone edits their own profile, except 職位 (隊長、器材…), which only a captain
sets; the roster is for logged-in members only.

Online status comes from a heartbeat the page sends about once a minute: seen recently and
used in the last few minutes = 上線, seen but idle = 閒置, otherwise 離線. Someone who hides
their status always shows as 離線 to others."""
from __future__ import annotations

import json
import time

from flask import Blueprint, jsonify, request

from .. import db
from ..images import ImageRejected
from ..security import audit, captain_required, current_username, login_required, rate_limited
from .media import AVATARS_BUCKET, delete_photo_files, photo_urls, save_clean_image
from .members import _member_type, _now, _team_users

bp = Blueprint("team", __name__)

POSITIONS = ["S", "OH", "MB", "OP", "BK", "L"]  # 舉球 大砲 攔中 對角 背 自由 (as on the lineup board)
LIMITS = {"nickname": 20, "motto": 60, "intro": 600, "dept_year": 20}  # what people edit themselves
TITLE_LIMIT = 20
ONLINE_SECONDS = 150   # heartbeat about every 60 s; background tabs may be slower
IDLE_SECONDS = 5 * 60  # no mouse / keys / touch for this long = 閒置


def _profiles() -> dict[str, dict]:
    return {r["username"]: r for r in db.select("member_profiles", "*")}


def _avatars() -> dict[str, dict]:
    return {r["username"]: r for r in db.select("member_avatars", "*")}


def _avatar_url(row) -> str:
    if not row:
        return ""
    full, thumb = photo_urls(AVATARS_BUCKET, row, version=str(row["id"]))
    return thumb or full


def _statuses(viewer: str) -> dict[str, str]:
    now = time.time()
    hidden = {r["username"] for r in db.select("member_profiles", "username", [("eq", "show_presence", 0)])}
    out = {}
    for row in db.select("presence", "*", [("gte", "seen_at", now - ONLINE_SECONDS)]):
        name = row["username"]
        if name in hidden and name != viewer:
            continue  # 隱藏: others see 離線
        out[name] = "online" if now - row["active_at"] < IDLE_SECONDS else "idle"
    return out


def _profile_payload(user, profile, avatar) -> dict:
    profile = profile or {}
    try:
        positions = [p for p in json.loads(profile.get("positions") or "[]") if p in POSITIONS]
    except ValueError:
        positions = []
    return {
        "username": user["username"], "role": user.get("role") or "member", "member_type": _member_type(user),
        "nickname": profile.get("nickname") or "", "motto": profile.get("motto") or "",
        "intro": profile.get("intro") or "", "dept_year": profile.get("dept_year") or "",
        "title": profile.get("title") or "", "positions": positions,
        "show_presence": bool(profile.get("show_presence", 1)), "avatar_url": _avatar_url(avatar),
    }


def own_profile(user) -> dict:
    """What the page needs to greet and draw the person signed in, before any request."""
    name = user["username"]
    profile = db.select_one("member_profiles", "*", [("eq", "username", name)])
    return _profile_payload(user, profile, _avatars().get(name))


@bp.route("/api/team", methods=["GET"])
@login_required
def team_list():
    profiles, avatars = _profiles(), _avatars()
    members = [_profile_payload(u, profiles.get(u["username"]), avatars.get(u["username"])) for u in _team_users()]
    for m in members:
        if m["username"] != current_username():
            m.pop("show_presence")
    return jsonify({"members": members, "statuses": _statuses(current_username()), "me": current_username()})


@bp.route("/api/profile", methods=["PUT"])
@login_required
def update_profile():
    data = request.json or {}
    me = current_username()
    values = {}
    for key, limit in LIMITS.items():
        if key in data:
            text = str(data.get(key) or "").strip()
            if len(text) > limit:
                return jsonify({"error": f"{ {'nickname': '暱稱', 'motto': '勵志短句', 'intro': '自我介紹', 'dept_year': '系級'}[key] }最多 {limit} 個字。"}), 400
            values[key] = text
    if "positions" in data:
        picked = data.get("positions") or []
        if not isinstance(picked, list) or any(p not in POSITIONS for p in picked):
            return jsonify({"error": "位置不正確。"}), 400
        values["positions"] = json.dumps([p for p in POSITIONS if p in picked])
    if "show_presence" in data:
        values["show_presence"] = 1 if data.get("show_presence") else 0
    if "member_type" in data:
        if data.get("member_type") not in ("active", "retired"):
            return jsonify({"error": "請選現役或退休。"}), 400
        db.update("users", {"member_type": data["member_type"]}, [("eq", "username", me)])
    if values:
        values["updated_at"] = _now()
        if db.select_one("member_profiles", "username", [("eq", "username", me)]):
            db.update("member_profiles", values, [("eq", "username", me)])
        else:
            db.insert("member_profiles", {"username": me, **values})
    audit("profile_update", me)
    return _me()


@bp.route("/api/team/<username>/title", methods=["PUT"])
@captain_required
def set_title(username):
    if not db.select_one("users", "username", [("eq", "username", username)]):
        return jsonify({"error": "找不到這個隊員。"}), 404
    title = str((request.json or {}).get("title") or "").strip()
    if len(title) > TITLE_LIMIT:
        return jsonify({"error": f"職位最多 {TITLE_LIMIT} 個字。"}), 400
    if db.select_one("member_profiles", "username", [("eq", "username", username)]):
        db.update("member_profiles", {"title": title, "updated_at": _now()}, [("eq", "username", username)])
    else:
        db.insert("member_profiles", {"username": username, "title": title, "updated_at": _now()})
    audit("member_title", f"{username}: {title or '(none)'}")
    return jsonify({"username": username, "title": title})


def _me():
    me = current_username()
    user = db.select_one("users", "username, role, member_type", [("eq", "username", me)])
    return jsonify(_profile_payload(user, db.select_one("member_profiles", "*", [("eq", "username", me)]),
                                    db.select_one("member_avatars", "*", [("eq", "username", me)])))


@bp.route("/api/profile", methods=["GET"])
@login_required
def get_profile():
    return _me()


@bp.route("/api/profile/avatar", methods=["POST"])
@login_required
def upload_avatar():
    me = current_username()
    if rate_limited(f"avatar:{me}", 20, 3600):
        return jsonify({"error": "換太多次了，請稍後再試。"}), 429
    file = request.files.get("file")
    if not file or not file.filename:
        return jsonify({"error": "請選一張照片。"}), 400
    try:
        filename, _mime, extra = save_clean_image(AVATARS_BUCKET, file, "頭貼", suffix=me[:20])
    except ImageRejected as error:
        return jsonify({"error": str(error)}), 400
    old = db.select("member_avatars", "*", [("eq", "username", me)])
    if old:
        delete_photo_files(AVATARS_BUCKET, old)
        db.delete("member_avatars", [("eq", "username", me)])
    db.insert("member_avatars", {"username": me, "filename": filename, "created_at": _now(), **extra})
    audit("avatar_update", me)
    return _me()


@bp.route("/api/profile/avatar", methods=["DELETE"])
@login_required
def delete_avatar():
    me = current_username()
    old = db.select("member_avatars", "*", [("eq", "username", me)])
    if old:
        delete_photo_files(AVATARS_BUCKET, old)
        db.delete("member_avatars", [("eq", "username", me)])
    return _me()


@bp.route("/api/presence", methods=["POST"])
@login_required
def heartbeat():
    """The page says it is open (and how long since the last mouse / key / touch); answers with
    everyone's status."""
    me = current_username()
    now = time.time()
    try:
        idle = max(0.0, min(float((request.json or {}).get("idle_seconds") or 0), 24 * 3600))
    except (TypeError, ValueError):
        idle = 0.0
    values = {"seen_at": now, "active_at": now - idle}
    if db.select_one("presence", "username", [("eq", "username", me)]):
        db.update("presence", values, [("eq", "username", me)])
    else:
        db.insert("presence", {"username": me, **values})
    return jsonify({"statuses": _statuses(me)})

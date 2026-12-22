"""Site accounts: register / login / logout / password / approval / roles."""
from __future__ import annotations

import secrets
from datetime import datetime

from flask import Blueprint, jsonify, request
from werkzeug.security import check_password_hash, generate_password_hash

from .. import config, db
from ..security import (
    audit,
    captain_required,
    clear_failures,
    csrf_token,
    current_user,
    is_throttled,
    login_required,
    login_user,
    logout_user,
    record_failure,
    validate_new_password,
)
from ..services import notify
from ..team_config import get_config

bp = Blueprint("auth", __name__)
# never says which of the two: that would tell a stranger who has an account
GENERIC_LOGIN_ERROR = "帳號或密碼不對。帳號是註冊時填的姓名，忘記密碼請隊長重設。"
# Pre-computed hash so failed lookups take as long as real password checks.
_DUMMY_HASH = generate_password_hash("dummy-password-for-timing")


def _hash(password: str) -> str:
    return generate_password_hash(password)


def has_any_captain() -> bool:
    return bool(db.select_one("users", "id", [("eq", "role", "captain"), ("eq", "status", "approved")]))


def ensure_bootstrap_admin():
    """Optional env-provided first captain (VBT_BOOTSTRAP_ADMIN_*)."""
    username, password = config.BOOTSTRAP_ADMIN_USERNAME, config.BOOTSTRAP_ADMIN_PASSWORD
    if not username or not password or password == "change-me":
        return
    if not db.select_one("users", "id", [("eq", "username", username)]):
        db.insert("users", {"username": username, "password": _hash(password), "role": "captain",
                            "status": "approved"})


def user_payload(user):
    if not user:
        return None
    return {"id": user["id"], "username": user["username"], "role": user["role"],
            "member_type": user.get("member_type") or "active", "temp_password": bool(user.get("temp_password"))}


def session_payload() -> dict:
    return {
        "user": user_payload(current_user()),
        "needs_setup": not has_any_captain(),
        "registration_open": get_config()["security"]["registration_open"],
    }


@bp.route("/api/me", methods=["GET"])
def me():
    return jsonify({**session_payload(), "csrf_token": csrf_token()})


@bp.route("/api/register", methods=["POST"])
def register():
    data = request.json or {}
    username = str(data.get("username") or "").strip()
    password = str(data.get("password") or "")
    if not username or not password:
        return jsonify({"error": "請輸入姓名與密碼。"}), 400
    if len(username) > 40:
        return jsonify({"error": "姓名太長了，最多 40 個字。", "field": "username"}), 400
    first_captain = not has_any_captain()
    if not first_captain and not get_config()["security"]["registration_open"]:
        return jsonify({"error": "現在沒有開放註冊，請找隊長。"}), 403
    problem = validate_new_password(password)
    if problem:
        return jsonify({"error": problem, "field": "password"}), 400
    taken = db.select_one("users", "id, status", [("eq", "username", username)])
    if taken and taken["status"] != "rejected":
        waiting = "，正在等隊長通過" if taken["status"] == "pending" else "，如果是你就直接登入"
        return jsonify({"error": f"「{username}」已經註冊過了{waiting}。", "field": "username"}), 400
    if taken:  # turned down before: they may ask again
        db.delete("users", [("eq", "id", taken["id"])])
    db.insert("users", {
        "username": username,
        "password": _hash(password),
        # The very first account of a fresh install becomes the captain.
        "role": "captain" if first_captain else "member",
        "status": "approved" if first_captain else "pending",
        "created_at": datetime.now().isoformat(timespec="seconds"),
    })
    db.audit(username, "register", "first captain" if first_captain else "")
    if not first_captain:
        notify.on_signup(username, datetime.now().isoformat(timespec="seconds"))
    if first_captain:
        return jsonify({"status": "success", "first_captain": True, "message": "已建立管理員（隊長）帳號，請登入。"})
    return jsonify({"status": "success", "message": "註冊成功，等待隊長審核。"})


@bp.route("/api/login", methods=["POST"])
def login():
    data = request.json or {}
    username = str(data.get("username") or "").strip()
    password = str(data.get("password") or "")
    remember = bool(data.get("remember", True))
    if is_throttled(username):
        return jsonify({"error": "錯太多次，先鎖住了，15 分鐘後再試。"}), 429

    user = db.select_one("users", "id, username, password, role, status, member_type, temp_password",
                         [("eq", "username", username)])
    if not user or not check_password_hash(user["password"], password):
        if not user:
            check_password_hash(_DUMMY_HASH, password)
        record_failure(username)
        db.audit(username, "login_failed", "", request.remote_addr or "")
        return jsonify({"error": GENERIC_LOGIN_ERROR}), 401
    if user["status"] == "pending":
        return jsonify({"error": "隊長還沒通過你的申請，通過後就能登入。"}), 403
    if user["status"] != "approved":
        return jsonify({"error": "隊長沒有通過這個申請。可以重新註冊一次，或直接問隊長。"}), 403

    clear_failures(username)
    # Transparently upgrade old hashes to the current algorithm.
    if not user["password"].startswith("scrypt:"):
        db.update("users", {"password": _hash(password)}, [("eq", "id", user["id"])])
    db.update("users", {"last_login_at": datetime.now().isoformat(timespec="seconds")}, [("eq", "id", user["id"])])
    login_user(user, remember, get_config()["security"]["session_days"])
    db.audit(username, "login", "", request.remote_addr or "")
    return jsonify({"status": "success", "user": user_payload(user), "role": user["role"], "username": username,
                    "csrf_token": csrf_token()})


@bp.route("/api/logout", methods=["POST"])
def logout():
    user = current_user()
    if user:
        db.delete("presence", [("eq", "username", user["username"])])  # shows offline right away
    logout_user()
    return jsonify({"status": "success", "csrf_token": csrf_token()})


@bp.route("/api/change_password", methods=["POST"])
@login_required
def change_password():
    data = request.get_json() or {}
    old_password = str(data.get("old_password") or "")
    new_password = str(data.get("new_password") or "")
    user = db.select_one("users", "id, username, password, role, status", [("eq", "id", current_user()["id"])])
    if not check_password_hash(user["password"], old_password):
        return jsonify({"error": "目前密碼不對，請再輸入一次。", "field": "old"}), 401
    problem = validate_new_password(new_password)
    if problem:
        return jsonify({"error": problem, "field": "new"}), 400
    db.update("users", {"password": _hash(new_password), "temp_password": 0}, [("eq", "id", user["id"])])
    # Other devices are signed out (their session stamp no longer matches).
    login_user(user, True, get_config()["security"]["session_days"])
    audit("change_password")
    return jsonify({"message": "密碼已更新。", "csrf_token": csrf_token()})


def _temporary_password() -> str:
    """Easy to read out loud: no 0/o/1/l, always letters and digits."""
    letters, digits = "abcdefghjkmnpqrstuvwxyz", "23456789"
    return "".join(secrets.choice(letters) for _ in range(5)) + "".join(secrets.choice(digits) for _ in range(5))


@bp.route("/api/reset_password", methods=["POST"])
@captain_required
def reset_password():
    """A member forgot their password: a captain gets a temporary one to pass on (shown once, never stored)."""
    user_id = (request.json or {}).get("user_id")
    user = db.select_one("users", "id, username", [("eq", "id", user_id), ("eq", "status", "approved")]) if user_id else None
    if not user:
        return jsonify({"error": "找不到這個帳號。"}), 404
    if user["id"] == current_user()["id"]:
        return jsonify({"error": "自己的密碼請從右上角頭像 → 更改密碼。"}), 400
    password = _temporary_password()
    db.update("users", {"password": _hash(password), "temp_password": 1}, [("eq", "id", user["id"])])
    clear_failures(user["username"])
    audit("reset_password", user["username"])
    return jsonify({"status": "success", "password": password})


@bp.route("/api/pending_users", methods=["GET"])
@captain_required
def pending_users():
    rows = db.select("users", "id, username, role, created_at", [("eq", "status", "pending")])
    return jsonify(rows)


@bp.route("/api/approve_user", methods=["POST"])
@captain_required
def approve_user():
    data = request.json or {}
    user_id, action = data.get("user_id"), data.get("action")
    if not user_id or action not in {"approve", "reject"}:
        return jsonify({"error": "資料格式不對，重新整理再試一次。"}), 400
    user = db.select_one("users", "id, username", [("eq", "id", user_id), ("eq", "status", "pending")])
    if not user:
        return jsonify({"error": "這個申請已經處理過了。"}), 404
    if action == "approve":
        db.update("users", {"status": "approved"}, [("eq", "id", user["id"])])
    else:
        db.delete("users", [("eq", "id", user["id"])])  # they can sign up again
    notify.on_signup_answered(user["username"], action == "approve", current_user()["username"],
                              datetime.now().isoformat(timespec="seconds"))
    audit(f"user_{action}", user["username"])
    return jsonify({"status": "success"})


@bp.route("/api/team_members", methods=["GET"])
@login_required
def team_members():
    filters = [("eq", "status", "approved")]
    if config.BOOTSTRAP_ADMIN_USERNAME:
        filters.append(("neq", "username", config.BOOTSTRAP_ADMIN_USERNAME))
    rows = db.select("users", "id, username, role, member_type, last_login_at", filters, order_by="username")
    titles = {r["username"]: r.get("title") or "" for r in db.select("member_profiles", "username, title")}
    return jsonify([dict(r, title=titles.get(r["username"], "")) for r in rows])


def _would_remove_last_captain(user_id) -> bool:
    captains = db.select("users", "id", [("eq", "role", "captain"), ("eq", "status", "approved")])
    return len(captains) <= 1 and any(str(c["id"]) == str(user_id) for c in captains)


@bp.route("/api/update_role", methods=["POST"])
@captain_required
def update_role():
    data = request.json or {}
    user_id, new_role = data.get("user_id"), data.get("new_role")
    if not user_id or new_role not in {"member", "captain"}:
        return jsonify({"error": "資料格式不對，重新整理再試一次。"}), 400
    if new_role == "member" and _would_remove_last_captain(user_id):
        return jsonify({"error": "至少需要保留一位隊長。"}), 400
    db.update("users", {"role": new_role}, [("eq", "id", user_id)])
    audit("update_role", f"{user_id}->{new_role}")
    return jsonify({"status": "success"})


@bp.route("/api/update_member_type", methods=["POST"])
@captain_required
def update_member_type():
    data = request.json or {}
    user_id, member_type = data.get("user_id"), data.get("member_type")
    if not user_id or member_type not in {"active", "retired"}:
        return jsonify({"error": "資料格式不對，重新整理再試一次。"}), 400
    db.update("users", {"member_type": member_type}, [("eq", "id", user_id)])
    audit("update_member_type", f"{user_id}->{member_type}")
    return jsonify({"status": "success"})


@bp.route("/api/delete_user", methods=["POST"])
@captain_required
def delete_user():
    user_id = (request.json or {}).get("user_id")
    if not user_id:
        return jsonify({"error": "資料格式不對，重新整理再試一次。"}), 400
    if _would_remove_last_captain(user_id):
        return jsonify({"error": "至少需要保留一位隊長。"}), 400
    db.delete("users", [("eq", "id", user_id)])
    audit("delete_user", str(user_id))
    return jsonify({"status": "success"})

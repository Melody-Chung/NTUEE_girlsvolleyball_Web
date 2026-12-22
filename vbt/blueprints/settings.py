"""Settings page API (captains only) + the public config endpoint."""
from __future__ import annotations

from flask import Blueprint, jsonify, request
from werkzeug.security import check_password_hash

from .. import db
from ..security import audit, captain_required, current_user, is_throttled, record_failure
from ..services import facebook, jobs, ntu_rent, scheduler
from ..services import lottery_data as ld
from ..services.lottery_analysis import bump_version
from ..team_config import (
    find_problem,
    get_config,
    get_secret,
    public_config,
    save_config,
    secret_presence,
    set_secret,
)

bp = Blueprint("settings", __name__)


@bp.route("/api/public_config", methods=["GET"])
def get_public_config():
    return jsonify(public_config())


@bp.route("/api/settings", methods=["GET", "POST"])
@captain_required
def settings():
    if request.method == "POST":
        problem = find_problem(request.json)
        if problem:
            return jsonify({"tab": problem[0], "error": problem[1]}), 400
        before = get_config()
        cfg = save_config(request.json or {})
        if before["venue"] != cfg["venue"] or before["lottery"] != cfg["lottery"]:
            bump_version()
        audit("save_settings")
    return jsonify({
        "config": get_config(),
        "secrets": secret_presence(),
        "schedule": scheduler.planned_runs(),
        "recent_runs": jobs.recent_runs(15),
    })


def _confirm_own_password(password) -> bool:
    user = current_user()
    if is_throttled(user["username"]):
        return False
    row = db.select_one("users", "password", [("eq", "id", user["id"])])
    if row and check_password_hash(row["password"], password or ""):
        return True
    record_failure(user["username"])
    return False


@bp.route("/api/settings/ntu_password", methods=["POST"])
@captain_required
def set_ntu_password():
    data = request.json or {}
    label = str(data.get("label") or "")
    if label not in {a["label"] for a in get_config()["lottery"]["accounts"]}:
        return jsonify({"error": "找不到這個帳號。"}), 404
    set_secret("ntu_passwords", str(data.get("password") or "") or None, key=label)
    audit("set_ntu_password", label)
    return jsonify({"status": "success", "secrets": secret_presence()})


@bp.route("/api/settings/ntu_password/reveal", methods=["POST"])
@captain_required
def reveal_ntu_password():
    """Show a stored rent-account password after re-entering the captain's own password."""
    data = request.json or {}
    if not _confirm_own_password(data.get("confirm_password")):
        return jsonify({"error": "你的網站密碼不正確。"}), 403
    label = str(data.get("label") or "")
    password = get_secret("ntu_passwords", key=label)
    audit("reveal_ntu_password", label)
    return jsonify({"label": label, "password": password})


@bp.route("/api/settings/fb_token", methods=["POST"])
@captain_required
def set_fb_token():
    token = str((request.json or {}).get("token") or "").strip()
    set_secret("fb_page_token", token or None)
    audit("set_fb_token", "set" if token else "cleared")
    return jsonify({"status": "success", "secrets": secret_presence()})


@bp.route("/api/settings/discover_venues", methods=["POST"])
@captain_required
def discover_venues():
    category_k = str((request.json or {}).get("category_k") or get_config()["venue"]["category_k"])
    try:
        return jsonify({"venues": ntu_rent.discover_venues(category_k)})
    except ntu_rent.RentSystemError as error:
        return jsonify({"error": str(error)}), 502


@bp.route("/api/settings/run_job", methods=["POST"])
@captain_required
def run_job():
    data = request.json or {}
    job = data.get("job")
    month = ld.normalize_month_id(data.get("month_id")) or ld.month_offset(1)
    if job == "pull":
        jobs.pull_results_async(month, source="manual")
        audit("run_job", f"pull {month}")
        return jsonify({"status": "started", "message": f"開始更新 {month} 的中籤結果。"})
    if job == "fb_post":
        try:
            result = jobs.post_schedule_to_facebook(month)
        except Exception as error:  # noqa: BLE001
            return jsonify({"error": str(error)}), 400
        audit("run_job", f"fb_post {month}")
        return jsonify({"status": "success", "result": result})
    return jsonify({"error": "unknown job"}), 400


@bp.route("/api/facebook/post_preview/<month_id>", methods=["GET"])
@captain_required
def fb_post_preview(month_id):
    month = ld.normalize_month_id(month_id)
    if not month:
        return jsonify({"error": "月份格式不對。"}), 400
    post = facebook.build_post(month)
    post["last_post"] = facebook.last_post(month)
    return jsonify(post)

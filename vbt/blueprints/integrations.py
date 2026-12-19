"""Google Drive / YouTube connection (captains only)."""
from __future__ import annotations

import time
from urllib.parse import quote

from flask import Blueprint, jsonify, redirect, request, session, url_for

from ..security import audit, captain_required, is_captain
from ..services import google
from ..team_config import get_config, secret_presence, set_secret

bp = Blueprint("integrations", __name__)
FLOW_KEY = "google_oauth_flow"
FLOW_MAX_AGE = 600


def _back_with_error(message: str):
    return redirect("/?google_error=" + quote(message))


def _redirect_uri() -> str:
    return url_for("integrations.google_callback", _external=True)


@bp.route("/api/google/status", methods=["GET"])
@captain_required
def google_status():
    return jsonify({**google.status(), "redirect_uri": _redirect_uri(), "secrets": secret_presence()})


@bp.route("/api/google/credentials", methods=["POST"])
@captain_required
def google_credentials():
    data = request.json or {}
    changed = []
    for field in ("google_client_secret", "youtube_api_key"):
        if field in data:
            value = str(data.get(field) or "").strip()
            if len(value) > 300:
                return jsonify({"error": "內容太長。"}), 400
            set_secret(field, value or None)
            changed.append(f"{field}:{'set' if value else 'cleared'}")
    audit("google_credentials", ",".join(changed))
    return jsonify({"status": "success", "secrets": secret_presence()})


@bp.route("/google/connect", methods=["GET"])
@captain_required
def google_connect():
    try:
        url, flow = google.build_auth_url(_redirect_uri())
    except google.GoogleError as error:
        return _back_with_error(str(error)[:120])
    session[FLOW_KEY] = flow
    audit("google_connect_start")
    return redirect(url)


@bp.route("/google/callback", methods=["GET"])
def google_callback():
    flow = session.pop(FLOW_KEY, None)
    if not is_captain():
        return _back_with_error("請先以隊長身分登入。")
    if request.args.get("error"):
        return _back_with_error("已取消授權。")
    if not flow or request.args.get("state") != flow.get("state") or time.time() - flow.get("at", 0) > FLOW_MAX_AGE:
        audit("google_connect_bad_state")
        return _back_with_error("授權流程已過期或無效，請重新連結。")
    try:
        result = google.finish_auth(request.args.get("code", ""), flow)
        if get_config()["google"]["drive_enabled"]:
            google.ensure_root_folder()
    except google.GoogleError as error:
        return _back_with_error(str(error)[:160])
    audit("google_connected", result.get("email", ""))
    return redirect("/?google=connected")


@bp.route("/api/google/disconnect", methods=["POST"])
@captain_required
def google_disconnect():
    google.disconnect()
    audit("google_disconnected")
    return jsonify({"status": "success", **google.status()})


@bp.route("/api/google/sync_youtube", methods=["POST"])
@captain_required
def google_sync_youtube():
    try:
        result = google.sync_youtube()
    except (google.GoogleError, Exception) as error:  # noqa: BLE001 - shown to the captain
        return jsonify({"error": str(error)}), 400
    audit("youtube_sync", result.get("message", ""))
    return jsonify(result)


@bp.route("/api/google/drive", methods=["POST"])
@captain_required
def google_drive_action():
    action = (request.json or {}).get("action")
    if action == "retry":
        count = google.retry_failed()
        return jsonify({"status": "success", "message": f"重新排入 {count} 個失敗項目。"})
    if action == "backfill":
        if not google.mirror_enabled():
            return jsonify({"error": "請先連結 Google 帳號並開啟「自動複製到雲端硬碟」，儲存後再試。"}), 400
        from ..services.posts import backfill_drive
        count = backfill_drive()
        audit("drive_backfill", str(count))
        return jsonify({"status": "success", "message": f"已排入 {count} 個項目，稍後會陸續上傳。"})
    if action == "migrate_photos":
        if not (google.is_configured() and google.is_connected()):
            return jsonify({"error": "請先連結 Google 帳號。"}), 400
        if not google.photos_on_drive():
            return jsonify({"error": "請先把「照片存放位置」改成 Google 雲端硬碟並儲存。"}), 400
        import threading
        threading.Thread(target=google.migrate_local_photos, name="vbt-photo-migrate", daemon=True).start()
        audit("photo_migration_start", str(google.local_photo_count()))
        return jsonify({"status": "started", "message": "開始搬移，照片會一張張移到雲端硬碟，可以重新整理看進度。"})
    if action == "create_folder":
        try:
            google.ensure_root_folder()
        except google.GoogleError as error:
            return jsonify({"error": str(error)}), 400
        return jsonify({"status": "success", **google.status()})
    return jsonify({"error": "unknown action"}), 400

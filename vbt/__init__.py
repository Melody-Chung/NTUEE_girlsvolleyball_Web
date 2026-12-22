"""Team court & training manager - Flask application factory."""
from __future__ import annotations

import os
from datetime import date, timedelta

from flask import Flask, jsonify, make_response, render_template
from werkzeug.middleware.proxy_fix import ProxyFix

from . import config, db, security, static_speed


# Pages that were merged: old addresses still work (bookmarks, banners, the saved last page).
SECTION_ALIASES = {
    "approval": "settings", "strategy": "schedule", "menu": "training-menu", "team-videos": "team-data",
    "team-docs": "team-data", "video-analysis": "videos", "court-status": "schedule",
}


def asset_version(app) -> int:
    latest = 0
    for folder in ("static", "templates"):
        root = os.path.join(app.root_path, folder)
        for current, _dirs, files in os.walk(root):
            for name in files:
                try:
                    latest = max(latest, int(os.path.getmtime(os.path.join(current, name))))
                except OSError:
                    pass
    return latest


def create_app() -> Flask:
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    app = Flask(__name__, root_path=root, static_folder="static", template_folder="templates")
    app.secret_key = config.SECRET_KEY
    app.permanent_session_lifetime = timedelta(days=30)
    # Trust one reverse proxy (nginx / the school's gateway) for client IP + https.
    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1, x_host=1)
    security.configure_app(app)
    static_speed.init_app(app)

    db.init_schema()
    from .blueprints import auth, content, integrations, lineups, lottery, matches, media, members, posts, practice, settings, team, game

    auth.ensure_bootstrap_admin()
    for module in (auth, content, integrations, lineups, lottery, matches, media, members, posts, practice, settings, team, game):
        app.register_blueprint(module.bp)

    version = {"value": asset_version(app)}

    @app.route("/")
    def index():
        from .team_config import public_config

        if app.debug:
            version["value"] = asset_version(app)
        # The page starts as the person's own: who is signed in is in it already, so nothing flashes
        # as "visitor" first. (The CSRF token is not: scripts ask for it when they first need it.)
        user = security.current_user()
        response = make_response(render_template(
            "index.html",
            server_today=date.today().isoformat(),
            static_asset_version=version["value"],
            app_config=public_config(),
            session=auth.session_payload(),
            profile=team.own_profile(user) if user else None,
            section_aliases=SECTION_ALIASES,
            has_showcase=bool(media.get_showcase_photos()),
        ))
        response.headers["Cache-Control"] = "private, no-cache"
        return response

    @app.route("/manifest.webmanifest")
    def manifest():
        """Lets phones put the site on the home screen with its own name and icon."""
        from .team_config import public_config

        team_info = public_config()["team"]
        response = jsonify({
            "name": team_info["name"],
            "short_name": team_info.get("short_name") or team_info["name"],
            "lang": "zh-Hant",
            "start_url": "/",
            "scope": "/",
            "display": "standalone",
            "background_color": "#f5f3ef",
            "theme_color": "#ffffff",
            "icons": [{"src": f"/static/img/icon-{size}.png", "sizes": f"{size}x{size}", "type": "image/png",
                       "purpose": purpose} for size in (192, 512) for purpose in ("any", "maskable")],
        })
        response.mimetype = "application/manifest+json"
        return response

    @app.route("/api/ping", methods=["GET", "HEAD"])
    def ping():
        return "ok", 200, {"Content-Type": "text/plain; charset=utf-8"}

    @app.route("/healthz")
    def healthz():
        db.select_one("system_data", "key")
        return jsonify({"status": "ok"})

    @app.errorhandler(413)
    def too_large(_error):
        return jsonify({"error": f"檔案太大（上限 {config.MAX_UPLOAD_MB} MB）。"}), 413

    from .services import scheduler

    scheduler.start()
    return app

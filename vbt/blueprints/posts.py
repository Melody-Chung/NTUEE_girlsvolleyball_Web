"""Team posts: 練球文 (auto) / 比賽文 / 寒暑訓文 / 隊遊文, with a searchable archive."""
from __future__ import annotations

import json
import re
from datetime import date, datetime

from flask import Blueprint, jsonify, request

from .. import db
from ..images import ImageRejected
from ..security import audit, captain_required, current_user, current_username, is_captain, login_required, rate_limited
from ..services import posts as svc
from .media import POSTS_BUCKET, delete_photo_files, save_clean_image
from .members import _today

bp = Blueprint("posts", __name__)

PAGE_SIZE = 12
MAX_TITLE = 120
MAX_BODY = 20_000
MAX_PHOTOS_PER_POST = 60
MEMBER_CATEGORIES = {"match", "camp", "trip", "other"}  # practice posts: auto or captain


def _now():
    return datetime.now().isoformat(timespec="seconds")


def _iso(value) -> str | None:
    text = str(value or "").strip()
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", text):
        return None
    try:
        return date.fromisoformat(text).isoformat()
    except ValueError:
        return None


def _visible_filters():
    """Logged-out visitors only see public posts."""
    return [] if current_user() else [("eq", "visibility", "public")]


def _can_edit(post) -> bool:
    return is_captain() or (post.get("author") and post["author"] == current_username())


def _load(post_id):
    post = db.select_one("posts", "*", [("eq", "id", post_id), *_visible_filters()])
    return post


def _validate(data, existing=None) -> tuple[dict | None, str | None]:
    category = str(data.get("category") or (existing or {}).get("category") or "")
    if category not in svc.CATEGORIES:
        return None, "請選擇貼文分類。"
    if category == "practice" and not is_captain() and (not existing or existing["category"] != "practice"):
        return None, "練球文由系統自動發布，或由隊長發布。"
    title = str(data.get("title") or "").strip()
    if not title:
        return None, "請填寫標題。"
    body = str(data.get("body") or "").replace("\r\n", "\n").strip()
    event_date = _iso(data.get("event_date"))
    if not event_date:
        return None, "日期格式不正確。"
    end_date = _iso(data.get("end_date")) if data.get("end_date") else None
    if end_date and end_date < event_date:
        return None, "結束日期不能早於開始日期。"
    visibility = data.get("visibility") or "members"
    if visibility not in svc.VISIBILITY:
        return None, "可見範圍不正確。"
    return {
        "category": category,
        "title": title[:MAX_TITLE],
        "body": body[:MAX_BODY],
        "event_date": event_date,
        "end_date": end_date,
        "visibility": visibility,
        "videos": json.dumps(svc.youtube_ids(data.get("videos") or []), ensure_ascii=False),
    }, None


def _full(post_id):
    row = db.select_one("posts", "*", [("eq", "id", post_id)])
    if not row:
        return None
    post = svc.row_to_post(row, svc.photos_for([post_id]).get(post_id, []))
    post["can_edit"] = _can_edit(row)
    return post


@bp.route("/api/posts", methods=["GET"])
def list_posts():
    where, params = ["1=1"], []
    if not current_user():
        where.append("visibility = 'public'")
    category = request.args.get("category") or ""
    if category in svc.CATEGORIES:
        where.append("category = ?")
        params.append(category)
    year = request.args.get("year") or ""
    if re.fullmatch(r"\d{4}", year):
        month = request.args.get("month") or ""
        prefix = f"{year}-{int(month):02d}" if re.fullmatch(r"\d{1,2}", month) and 1 <= int(month) <= 12 else year
        where.append("event_date LIKE ?")
        params.append(prefix + "%")
    query = (request.args.get("q") or "").strip()[:60]
    if query:
        escaped = query.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        where.append("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\')")
        params += [f"%{escaped}%", f"%{escaped}%"]
    page = max(1, min(500, int(request.args.get("page") or 1) if str(request.args.get("page") or "1").isdigit() else 1))
    conn = db.connect()
    clause = " AND ".join(where)
    total = conn.execute(f"SELECT COUNT(*) FROM posts WHERE {clause}", params).fetchone()[0]
    rows = [dict(r) for r in conn.execute(
        f"SELECT * FROM posts WHERE {clause} ORDER BY event_date DESC, id DESC LIMIT ? OFFSET ?",
        params + [PAGE_SIZE, (page - 1) * PAGE_SIZE])]
    photos = svc.photos_for([r["id"] for r in rows])
    posts = []
    for row in rows:
        post = svc.row_to_post(row, photos.get(row["id"], []))
        post["can_edit"] = _can_edit(row)
        posts.append(post)
    return jsonify({"posts": posts, "total": total, "page": page, "page_size": PAGE_SIZE})


@bp.route("/api/posts/archive", methods=["GET"])
def posts_archive():
    """Counts per category / year / month, for the archive navigation."""
    visible = "" if current_user() else "WHERE visibility = 'public'"
    rows = db.connect().execute(
        f"SELECT category, substr(event_date, 1, 7) AS ym, COUNT(*) AS n FROM posts {visible} GROUP BY category, ym"
    ).fetchall()
    tree: dict = {}
    for row in rows:
        year, month = row["ym"][:4], row["ym"][5:7]
        tree.setdefault(year, {}).setdefault(month, {})[row["category"]] = row["n"]
    return jsonify({"categories": svc.CATEGORIES, "years": tree})


@bp.route("/api/posts/<int:post_id>", methods=["GET"])
def get_post(post_id):
    if not _load(post_id):
        return jsonify({"error": "找不到貼文。"}), 404
    return jsonify(_full(post_id))


@bp.route("/api/posts", methods=["POST"])
@login_required
def create_post():
    if rate_limited(f"post:{current_username()}", 20, 3600):
        return jsonify({"error": "發文太頻繁，請稍後再試。"}), 429
    values, error = _validate(request.json or {})
    if error:
        return jsonify({"error": error}), 400
    row = db.insert("posts", {**values, "author": current_username(), "auto": 0, "meta": "{}",
                              "created_at": _now(), "updated_at": _now()})[0]
    svc.queue_post(row["id"])
    audit("post_create", f"{row['id']} {values['category']}")
    return jsonify(_full(row["id"])), 201


@bp.route("/api/posts/<int:post_id>", methods=["PUT"])
@login_required
def update_post(post_id):
    existing = db.select_one("posts", "*", [("eq", "id", post_id)])
    if not existing:
        return jsonify({"error": "找不到貼文。"}), 404
    if not _can_edit(existing):
        return jsonify({"error": "只有作者或隊長可以編輯。"}), 403
    values, error = _validate(request.json or {}, existing)
    if error:
        return jsonify({"error": error}), 400
    if existing["category"] == "practice" and values["category"] != "practice" and not is_captain():
        return jsonify({"error": "只有隊長可以改練球文的分類。"}), 403
    db.update("posts", {**values, "updated_at": _now()}, [("eq", "id", post_id)])
    svc.queue_post(post_id)
    audit("post_update", str(post_id))
    return jsonify(_full(post_id))


@bp.route("/api/posts/<int:post_id>", methods=["DELETE"])
@login_required
def delete_post(post_id):
    existing = db.select_one("posts", "*", [("eq", "id", post_id)])
    if not existing:
        return jsonify({"error": "找不到貼文。"}), 404
    if not _can_edit(existing):
        return jsonify({"error": "只有作者或隊長可以刪除。"}), 403
    photos = db.select("post_photos", "*", [("eq", "post_id", post_id)])
    delete_photo_files(POSTS_BUCKET, photos)
    db.delete("post_photos", [("eq", "post_id", post_id)])
    db.delete("posts", [("eq", "id", post_id)])
    audit("post_delete", f"{post_id} {existing['title'][:40]}")
    return jsonify({"status": "success"})


@bp.route("/api/posts/<int:post_id>/photos", methods=["POST"])
@login_required
def upload_post_photos(post_id):
    post = db.select_one("posts", "*", [("eq", "id", post_id)])
    if not post:
        return jsonify({"error": "找不到貼文。"}), 404
    if rate_limited(f"upload:{current_username()}", 120, 600):
        return jsonify({"error": "上傳太頻繁，請稍後再試。"}), 429
    existing = db.connect().execute("SELECT COUNT(*) FROM post_photos WHERE post_id = ?", (post_id,)).fetchone()[0]
    files = request.files.getlist("file")
    room = MAX_PHOTOS_PER_POST - existing
    if room <= 0:
        return jsonify({"error": f"每篇最多 {MAX_PHOTOS_PER_POST} 張照片。"}), 400
    saved, rejected = [], []
    for file in files[:room]:
        if not file or not file.filename:
            continue
        try:
            filename, mime, extra = save_clean_image(POSTS_BUCKET, file,
                                                     f"{svc.drive_folder(post)}/{svc.doc_name(post)}")
        except ImageRejected as error:
            rejected.append(f"{file.filename}：{error}")
            continue
        db.insert("post_photos", {"post_id": post_id, "filename": filename, "uploaded_by": current_username(),
                                  "created_at": _now(), **extra})
        if not extra:
            svc.queue_photo(post, filename, mime)  # server copy -> optional Drive backup
        saved.append(filename)
    if len(files) > room:
        rejected.append(f"超過每篇 {MAX_PHOTOS_PER_POST} 張的上限，多的沒有上傳。")
    if saved:
        svc.queue_post(post_id)
        audit("post_photos", f"{post_id} +{len(saved)}")
    return jsonify({"saved": len(saved), "rejected": rejected, "post": _full(post_id)})


@bp.route("/api/post_photos/<int:photo_id>", methods=["DELETE"])
@login_required
def delete_post_photo(photo_id):
    photo = db.select_one("post_photos", "*", [("eq", "id", photo_id)])
    if not photo:
        return jsonify({"error": "找不到照片。"}), 404
    post = db.select_one("posts", "*", [("eq", "id", photo["post_id"])]) or {}
    if not (_can_edit(post) or photo.get("uploaded_by") == current_username()):
        return jsonify({"error": "只有上傳者、作者或隊長可以刪除照片。"}), 403
    delete_photo_files(POSTS_BUCKET, [photo])
    db.delete("post_photos", [("eq", "id", photo_id)])
    audit("post_photo_delete", str(photo_id))
    return jsonify({"status": "success", "post": _full(photo["post_id"]) if post else None})


@bp.route("/api/posts/practice_now", methods=["POST"])
@captain_required
def practice_post_now():
    day = _iso((request.json or {}).get("date")) or _today()
    post = svc.create_practice_post(day, force=True)
    audit("practice_post_manual", day)
    return jsonify(post)

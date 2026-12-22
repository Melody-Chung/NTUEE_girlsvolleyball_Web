"""Team posts, FB-group style (text + photos + comments), auto 練球文, and a searchable archive.

Leave / "I'm coming" records show up as comments under the day's 練球文 (post_comments.attendance_id)."""
from __future__ import annotations

import json
import re
from datetime import date, datetime

from flask import Blueprint, jsonify, request

from .. import db
from ..images import ImageRejected
from ..security import audit, captain_required, current_user, current_username, is_captain, login_required, rate_limited
from ..services import posts as svc
from ..services import cup_matches, notify, practice_days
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
    """Posts work like a FB group: just text (+ photos). Title/category/date are optional."""
    existing = existing or {}
    category = str(data.get("category") or existing.get("category") or "other")
    if category not in svc.CATEGORIES:
        return None, "分類不正確。"
    if category == "practice" and not is_captain() and existing.get("category") != "practice":
        return None, "練球文由系統自動發布，或由隊長發布。"
    body = str(data.get("body") if "body" in data else existing.get("body") or "").replace("\r\n", "\n").strip()
    title = str(data.get("title") or "").strip()
    if not title:
        keeps_title = existing and (existing.get("auto") or existing.get("title") != svc.derive_title(existing.get("body")))
        title = existing["title"] if keeps_title else ("" if not body and not data.get("with_photos") else
                                                         svc.derive_title(body))
    if not title:
        return None, "寫點什麼，或附上照片。"
    event_date = _iso(data.get("event_date")) if data.get("event_date") else (existing.get("event_date") or _today())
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
        "videos": json.dumps(svc.youtube_ids(list(data.get("videos") or []) + [body]), ensure_ascii=False),
    }, None


MAX_COMMENT = 2000


def _comment_payload(row, roles):
    return {**row, "role": roles.get(row["username"], ""),
            "can_delete": is_captain() or row["username"] == current_username()}


def _attach(posts_rows):
    """Photos for everyone who can see the post; comments only for logged-in members."""
    ids = [r["id"] for r in posts_rows]
    photos = svc.photos_for(ids)
    comments = svc.comments_for(ids) if current_user() else {}
    names = {r.get("author") for r in posts_rows} | {c["username"] for cs in comments.values() for c in cs}
    names.discard(None)
    roles = {u["username"]: u["role"] for u in db.select("users", "username, role", [("in", "username", list(names))])} \
        if names else {}
    following = notify.following_map(posts_rows, current_username()) if current_user() else {}
    out = []
    for row in posts_rows:
        post = svc.row_to_post(row, photos.get(row["id"], []))
        post["following"] = following.get(row["id"], False)
        post["can_edit"] = _can_edit(row)
        post["author_role"] = roles.get(row.get("author"), "")
        post["comments"] = [_comment_payload(c, roles) for c in comments.get(row["id"], [])]
        out.append(post)
    return out


def _full(post_id):
    row = db.select_one("posts", "*", [("eq", "id", post_id)])
    if not row:
        return None
    return _attach([row])[0]


@bp.route("/api/posts", methods=["GET"])
def list_posts():
    where, params = ["1=1"], []
    if not current_user():
        where.append("visibility = 'public'")
    category = request.args.get("category") or ""
    if category == "general":  # what people wrote: no auto 練球文 / 比賽文
        where.append("auto = 0 AND category != 'practice'")
    elif category == "plain":  # the 貼文 page's 一般貼文 filter: neither 練球文 nor 比賽文
        where.append("category NOT IN ('practice', 'match')")
    elif category in svc.CATEGORIES:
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
    # practice and match posts follow their day; everything together follows when it was posted
    order = "event_date DESC, id DESC" if category in ("practice", "match") else "created_at DESC, id DESC"
    conn = db.connect()
    clause = " AND ".join(where)
    total = conn.execute(f"SELECT COUNT(*) FROM posts WHERE {clause}", params).fetchone()[0]
    rows = [dict(r) for r in conn.execute(
        f"SELECT * FROM posts WHERE {clause} ORDER BY {order} LIMIT ? OFFSET ?",
        params + [PAGE_SIZE, (page - 1) * PAGE_SIZE])]
    posts = _attach(rows)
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
    if existing.get("auto"):
        meta = svc.row_to_post(existing)["meta"]
        values["meta"] = json.dumps({**meta, "edited": True}, ensure_ascii=False)  # stop auto-refreshing it
    db.update("posts", {**values, "updated_at": _now()}, [("eq", "id", post_id)])
    svc.queue_post(post_id)
    audit("post_update", str(post_id))
    return jsonify(_full(post_id))


def delete_post_rows(post_id: int) -> None:
    """A post with its photos (files too) and comments."""
    photos = db.select("post_photos", "*", [("eq", "post_id", post_id)])
    delete_photo_files(POSTS_BUCKET, photos)
    db.delete("post_photos", [("eq", "post_id", post_id)])
    db.delete("post_comments", [("eq", "post_id", post_id)])
    db.delete("posts", [("eq", "id", post_id)])
    notify.forget_post(post_id)


@bp.route("/api/posts/<int:post_id>", methods=["DELETE"])
@login_required
def delete_post(post_id):
    existing = db.select_one("posts", "*", [("eq", "id", post_id)])
    if not existing:
        return jsonify({"error": "找不到貼文。"}), 404
    if not _can_edit(existing):
        return jsonify({"error": "只有作者或隊長可以刪除。"}), 403
    delete_post_rows(post_id)
    db.update("cup_matches", {"post_id": None}, [("eq", "post_id", post_id)])  # re-created if edited later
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


@bp.route("/api/posts/<int:post_id>/comments", methods=["POST"])
@login_required
def add_comment(post_id):
    post = db.select_one("posts", "id, author", [("eq", "id", post_id)])
    if not post:
        return jsonify({"error": "找不到貼文。"}), 404
    if rate_limited(f"comment:{current_username()}", 60, 3600):
        return jsonify({"error": "留言太頻繁，請稍後再試。"}), 429
    body = str((request.json or {}).get("body") or "").strip()
    if not body:
        return jsonify({"error": "留言是空的。"}), 400
    # a reply hangs under the top comment of its thread (one level), naming whom it answers
    parent_id, reply_to = None, None
    if (request.json or {}).get("parent_id"):
        parent = db.select_one("post_comments", "id, post_id, parent_id, username",
                               [("eq", "id", int((request.json or {})["parent_id"]))])
        if not parent or parent["post_id"] != post_id:
            return jsonify({"error": "找不到要回覆的留言。"}), 404
        parent_id, reply_to = parent["parent_id"] or parent["id"], parent["username"]
    comment = db.insert("post_comments", {"post_id": post_id, "username": current_username(), "body": body[:MAX_COMMENT],
                                          "parent_id": parent_id, "reply_to": reply_to, "created_at": _now()})[0]
    notify.on_comment(post, comment, _now())
    return jsonify(_full(post_id)), 201


@bp.route("/api/post_comments/<int:comment_id>", methods=["DELETE"])
@login_required
def delete_comment(comment_id):
    row = db.select_one("post_comments", "*", [("eq", "id", comment_id)])
    if not row:
        return jsonify({"error": "找不到留言。"}), 404
    if not (is_captain() or row["username"] == current_username()):
        return jsonify({"error": "只有留言者或隊長可以刪除。"}), 403
    replies = [r["id"] for r in db.select("post_comments", "id", [("eq", "parent_id", comment_id)])]
    if replies:
        db.delete("post_comments", [("in", "id", replies)])
    db.delete("post_comments", [("eq", "id", comment_id)])
    notify.forget_comments([comment_id, *replies])
    if row.get("attendance_id"):  # the comment *is* the leave: cancelling one cancels the other
        db.delete("attendance_ranges", [("eq", "id", row["attendance_id"])])
        audit("attendance_cancel", str(row["attendance_id"]))
    return jsonify(_full(row["post_id"]))


@bp.route("/api/posts/<int:post_id>/follow", methods=["PUT"])
@login_required
def follow_post(post_id):
    """Turn notifications for new comments on this post on / off."""
    if not db.select_one("posts", "id", [("eq", "id", post_id)]):
        return jsonify({"error": "找不到貼文。"}), 404
    notify.set_following(post_id, current_username(), bool((request.json or {}).get("on")))
    return jsonify(_full(post_id))


@bp.route("/api/notifications", methods=["GET"])
@login_required
def list_notifications():
    name = current_username()
    if request.args.get("count_only"):
        return jsonify({"unread": notify.unread_count(name)})
    return jsonify({"unread": notify.unread_count(name), "items": notify.recent(name)})


@bp.route("/api/notifications/read", methods=["POST"])
@login_required
def read_notifications():
    ids = [int(i) for i in (request.json or {}).get("ids") or [] if str(i).isdigit()]
    notify.mark_read(current_username(), _now(), ids or None)
    return jsonify({"unread": notify.unread_count(current_username())})


@bp.route("/api/posts/next_practice", methods=["GET"])
@login_required
def next_practice_post():
    """The 練球文 of an upcoming practice day (default: the next one), created now if needed.

    The home page shows it pinned as the practice card itself: leave form inside, leaves as its
    comments; picking another date in the card switches to that day's post. Only upcoming practice
    days are allowed, so nobody can create posts for arbitrary dates."""
    today = _today()
    upcoming = [d["date"] for d in practice_days.upcoming()]
    svc.publish_due_practice_posts(today, upcoming)  # in case the scheduler hasn't run yet
    days = [d for d in upcoming if svc.is_practice_published(d, today)]
    if not days:
        return jsonify({"date": "", "post": None})
    day = request.args.get("date") or days[0]
    if day in upcoming and day not in days:
        return jsonify({"error": "這天的練球文還沒發。"}), 400
    if day not in days:
        return jsonify({"error": "這天沒有排練球。"}), 400
    return jsonify({"date": day, "post": _full(svc.ensure_practice_post(day))})


@bp.route("/api/posts/upcoming_matches", methods=["GET"])
@login_required
def upcoming_match_posts():
    """Match posts from 14 days before the match: the home page shows them under the 練球文."""
    out = []
    for match in cup_matches.upcoming():
        post = _full(match["post_id"]) if match.get("post_id") else None
        if not post:  # never created, or the captain deleted it: make it again
            post = _full(cup_matches.sync_post(match["id"]))
        out.append({"match": match, "post": post})
    return jsonify(out)


@bp.route("/api/posts/practice_now", methods=["POST"])
@captain_required
def practice_post_now():
    day = _iso((request.json or {}).get("date")) or _today()
    post = svc.create_practice_post(day, force=True)
    audit("practice_post_manual", day)
    return jsonify(post)

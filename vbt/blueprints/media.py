"""Photo gallery and home-page showcase slider.

Photos live either on the server's disk or, with photo_storage = "drive", only in Google Drive
(served through ``/media/...`` so the same permission checks apply)."""
from __future__ import annotations

import os
from datetime import datetime
from uuid import uuid4

from flask import Blueprint, Response, abort, jsonify, request, send_from_directory, url_for
from werkzeug.utils import secure_filename

from .. import config, db
from ..images import ImageRejected, clean_image, make_thumbnail
from ..services import google
from ..security import captain_required, current_user, current_username, is_captain, login_required, rate_limited

bp = Blueprint("media", __name__)
GALLERY_BUCKET = "gallery"
SHOWCASE_BUCKET = "showcase"
POSTS_BUCKET = "posts"
AVATARS_BUCKET = "avatars"
ALLOWED_IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}


def bucket_dir(bucket):
    path = config.UPLOAD_DIR / bucket
    path.mkdir(parents=True, exist_ok=True)
    return path


def storage_upload(bucket, filename, content, _content_type=None):
    (bucket_dir(bucket) / secure_filename(filename)).write_bytes(content)


def storage_remove(bucket, filenames):
    for filename in filenames or []:
        try:
            (bucket_dir(bucket) / secure_filename(filename)).unlink(missing_ok=True)
        except OSError:
            pass


def storage_public_url(bucket, filename):
    return url_for("media.serve_media", bucket=bucket, filename=filename)


PHOTO_TABLES = {GALLERY_BUCKET: "gallery", POSTS_BUCKET: "post_photos", AVATARS_BUCKET: "member_avatars"}
MEDIA_CSP = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'"


@bp.route("/media/<bucket>/<path:filename>")
def serve_media(bucket, filename):
    if bucket not in {GALLERY_BUCKET, SHOWCASE_BUCKET, POSTS_BUCKET, AVATARS_BUCKET}:
        abort(404)
    private = False
    row = None
    if bucket in PHOTO_TABLES:
        row = db.select_one(PHOTO_TABLES[bucket], "*", [("eq", "filename", filename)])
        if not row:
            abort(404)
    if bucket == POSTS_BUCKET:
        # Post photos follow the post's visibility: members-only posts need a login.
        post = db.select_one("posts", "visibility", [("eq", "id", row["post_id"])])
        if not post:
            abort(404)
        if post["visibility"] != "public":
            if not current_user():
                abort(404)
            private = True
    if bucket == AVATARS_BUCKET:  # 頭貼 are for the team only
        if not current_user():
            abort(404)
        private = True
    if row and row.get("drive_file_id"):
        file_id = row["drive_file_id"]
        if request.args.get("size") == "thumb" and row.get("drive_thumb_id"):
            file_id = row["drive_thumb_id"]
        try:
            content, mime = google.fetch_photo(file_id)
        except Exception:  # noqa: BLE001 - Google down / connection revoked
            return Response("photo temporarily unavailable", status=503, mimetype="text/plain",
                            headers={"Retry-After": "60", "Cache-Control": "no-store"})
        response = Response(content, mimetype=mime if mime.startswith("image/") else "application/octet-stream")
        response.headers["Cache-Control"] = ("private" if private else "public") + ", max-age=2592000, immutable"
        response.headers["Content-Security-Policy"] = MEDIA_CSP
        return response
    response = send_from_directory(bucket_dir(bucket), secure_filename(filename), max_age=60 * 60 * 24 * 30)
    if private:
        response.headers["Cache-Control"] = "private, max-age=86400"
    response.headers["Content-Security-Policy"] = MEDIA_CSP
    return response


def save_clean_image(bucket, file_storage, drive_folder="照片", suffix=""):
    """Validate + strip metadata, then store on Drive or on disk.

    Returns (filename, mime, extra_columns). Raises ImageRejected (bad image or Drive unavailable)."""
    content, ext, mime = clean_image(file_storage.read())
    base = os.path.splitext(secure_filename(file_storage.filename or ""))[0][:40] or "photo"
    filename = f"{base}{'_' + suffix if suffix else ''}_{uuid4().hex[:12]}.{ext}"
    if google.photos_on_drive():
        try:
            return filename, mime, google.store_photo(content, filename, mime, make_thumbnail(content), drive_folder)
        except google.GoogleError as error:
            raise ImageRejected(str(error)) from error
        except Exception as error:  # noqa: BLE001 - network
            raise ImageRejected("上傳到 Google 雲端硬碟失敗，請稍後再試。") from error
    storage_upload(bucket, filename, content, mime)
    return filename, mime, {}


def photo_urls(bucket, row, version=""):
    url = storage_public_url(bucket, row["filename"])
    query = f"?v={version}" if version else ""
    thumb = f"{url}{query}{'&' if query else '?'}size=thumb" if row.get("drive_thumb_id") else f"{url}{query}"
    return f"{url}{query}", thumb


def delete_photo_files(bucket, rows):
    storage_remove(bucket, [r["filename"] for r in rows])
    for r in rows:
        if r.get("drive_file_id"):
            google.forget_photo(r["drive_file_id"], r.get("drive_thumb_id"))


def build_storage_key(original_name, suffix=""):
    safe_name = secure_filename(original_name or "")
    base_name, extension = os.path.splitext(safe_name)
    extension = extension or ".jpg"
    unique_id = uuid4().hex[:12]
    if suffix:
        return f"{base_name or 'file'}_{suffix}_{unique_id}{extension}"
    return f"{base_name or 'file'}_{unique_id}{extension}"


def get_showcase_photos():
    photos = db.get_json("showcase_photos", [])
    return photos if isinstance(photos, list) else []


def set_showcase_photos(photos):
    db.set_json("showcase_photos", photos)


GALLERY_PHOTO_ORDER_KEY = "gallery_photo_order"


def normalize_filename_list(items, allowed=None):
    allowed_set = set(allowed or [])
    filtered = []
    seen = set()
    for item in items or []:
        filename = str(item or "").strip()
        if not filename or filename in seen:
            continue
        if allowed is not None and filename not in allowed_set:
            continue
        seen.add(filename)
        filtered.append(filename)
    return filtered


def get_gallery_photo_order():
    order = db.get_json(GALLERY_PHOTO_ORDER_KEY, [])
    return normalize_filename_list(order)


def save_gallery_photo_order(order):
    db.set_json(GALLERY_PHOTO_ORDER_KEY, normalize_filename_list(order))


def sort_gallery_rows_by_saved_order(rows):
    rows = rows or []
    saved_order = get_gallery_photo_order()
    if not saved_order:
        return rows

    row_map = {row.get("filename"): row for row in rows if row.get("filename")}
    ordered_filenames = normalize_filename_list(saved_order, allowed=row_map.keys())
    ordered_rows = [row_map[filename] for filename in ordered_filenames]
    remaining_rows = [row for row in rows if row.get("filename") not in set(ordered_filenames)]
    return ordered_rows + remaining_rows


def sort_filenames_by_gallery_order(filenames):
    normalized = normalize_filename_list(filenames)
    if not normalized:
        return []

    order_map = {filename: index for index, filename in enumerate(get_gallery_photo_order())}
    fallback_map = {filename: index for index, filename in enumerate(normalized)}
    return sorted(normalized, key=lambda filename: (order_map.get(filename, 10**9), fallback_map.get(filename, 10**9)))


def get_showcase_crop_map():
    crop_map = db.get_json("showcase_photo_crops", {})
    return crop_map if isinstance(crop_map, dict) else {}


def set_showcase_crop_map(crop_map):
    db.set_json("showcase_photo_crops", crop_map)


@bp.route("/api/upload-photo", methods=["POST"])
@login_required
def upload_photo():
    if "file" not in request.files:
        return jsonify({"status": "error", "message": "No file part"}), 400

    files = request.files.getlist("file")
    uploader = current_username()
    if rate_limited(f"upload:{uploader}", 120, 600):
        return jsonify({"status": "error", "message": "上傳太頻繁，請稍後再試。"}), 429

    from ..services.posts import queue_gallery_photo
    saved_files, rejected = [], []
    for file in files[:40]:
        if file.filename == "":
            continue
        try:
            filename, mime, extra = save_clean_image(GALLERY_BUCKET, file, f"照片/相簿/{datetime.now():%Y-%m}")
        except ImageRejected as error:
            rejected.append(f"{file.filename}：{error}")
            continue
        db.insert("gallery", {"filename": filename, "uploaded_by": uploader, **extra})
        if not extra:
            queue_gallery_photo(filename, mime)  # server copy -> optional Drive backup
        saved_files.append(filename)

    if saved_files:
        current_order = get_gallery_photo_order()
        save_gallery_photo_order(saved_files + [item for item in current_order if item not in set(saved_files)])

    return jsonify(
        {
            "status": "success",
            "message": f"{len(saved_files)} files uploaded successfully.",
            "rejected": rejected,
        }
    )


@bp.route("/api/gallery", methods=["GET"])
def get_gallery():
    rows = db.select("gallery", columns="filename, uploaded_date, uploaded_by, drive_thumb_id", order_by="id", desc=True)
    me, captain = current_username(), is_captain()
    rows = sort_gallery_rows_by_saved_order(rows)
    photos = []
    for row in rows:
        if not row.get("filename"):
            continue
        src, thumb = photo_urls(GALLERY_BUCKET, row, row.get("uploaded_date") or "")
        photos.append({
            "filename": row["filename"], "src": src, "thumb": thumb,
            "can_delete": bool(captain or (me and row.get("uploaded_by") == me)),
        })
    return jsonify(photos)


@bp.route("/api/gallery/order", methods=["POST"])
@captain_required
def save_gallery_order():
    data = request.get_json() or {}
    requested_order = data.get("photos", [])
    known_rows = db.select("gallery", columns="filename", order_by="id", desc=True)
    known_filenames = [row.get("filename") for row in known_rows if row.get("filename")]
    normalized = normalize_filename_list(requested_order, allowed=known_filenames)
    remaining = [filename for filename in known_filenames if filename not in set(normalized)]
    save_gallery_photo_order(normalized + remaining)
    return jsonify({"message": "Gallery order updated successfully"}), 200


@bp.route("/api/delete-photo", methods=["POST"])
@login_required
def delete_photo():
    data = request.json or {}
    filename = data.get("filename")

    if not filename:
        return jsonify({"error": "No filename provided"}), 400
    owner = db.select_one("gallery", "*", [("eq", "filename", filename)])
    if not is_captain() and (not owner or owner.get("uploaded_by") != current_username()):
        return jsonify({"error": "只有隊長或上傳者可以刪除照片。"}), 403

    db.delete("gallery", [("eq", "filename", filename)])

    delete_photo_files(GALLERY_BUCKET, [owner] if owner else [{"filename": filename}])

    selected_photos = get_showcase_photos()
    if filename in selected_photos:
        selected_photos = [item for item in selected_photos if item != filename]
        set_showcase_photos(selected_photos)

    save_gallery_photo_order([item for item in get_gallery_photo_order() if item != filename])

    crop_map = get_showcase_crop_map()
    cropped_filename = crop_map.pop(filename, None)
    if cropped_filename:
        storage_remove(SHOWCASE_BUCKET, [cropped_filename])
        set_showcase_crop_map(crop_map)

    return jsonify({"status": "success", "message": "Photo deleted."})


@bp.route('/api/showcase_photos', methods=['GET', 'POST'])
def handle_showcase_photos():
    if request.method != "GET" and not is_captain():
        return jsonify({"error": "只有隊長可以進行這個操作。"}), 403
    if request.method == 'GET':
        return jsonify(sort_filenames_by_gallery_order(get_showcase_photos()))

    if request.method == 'POST':
        data = request.get_json() or {}
        selected_photos = normalize_filename_list(data.get('photos', []))
        set_showcase_photos(selected_photos)
        return jsonify({"message": "Showcase photos updated successfully"}), 200


@bp.route('/api/showcase_photo_assets', methods=['GET'])
def get_showcase_photo_assets():
    selected_photos = sort_filenames_by_gallery_order(get_showcase_photos())
    crop_map = get_showcase_crop_map()
    gallery_rows = {
        row["filename"]: row
        for row in db.select("gallery", columns="filename, uploaded_date")
        if row.get("filename")
    }
    assets = []
    for filename in selected_photos:
        if not filename or not isinstance(filename, str):
            print(f"Skipping invalid photo filename: {filename}")
            continue
        cropped_filename = crop_map.get(filename)
        if cropped_filename:
            src = storage_public_url(SHOWCASE_BUCKET, cropped_filename)
        else:
            row = gallery_rows.get(filename, {})
            src = f"{storage_public_url(GALLERY_BUCKET, filename)}?v={row.get('uploaded_date', '')}"
        assets.append({"filename": filename, "src": src})
    return jsonify(assets)


@bp.route('/api/showcase_photo_crop', methods=['POST'])
@captain_required
def save_showcase_photo_crop():
    filename = request.form.get("filename", "").strip()
    file = request.files.get("crop")
    if not filename or file is None:
        return jsonify({"error": "Missing filename or crop file"}), 400

    safe_name = secure_filename(filename)
    base_name, _ = os.path.splitext(safe_name)
    crop_map = get_showcase_crop_map()
    previous_cropped_filename = crop_map.get(safe_name)
    if not db.select_one("gallery", "id", [("eq", "filename", safe_name)]):
        return jsonify({"error": "找不到原始照片。"}), 404
    try:
        content, ext, mime = clean_image(file.read())
    except ImageRejected as error:
        return jsonify({"error": str(error)}), 400
    cropped_filename = build_storage_key(f"{base_name}.{ext}", suffix="showcase")
    storage_upload(SHOWCASE_BUCKET, cropped_filename, content, mime)
    if previous_cropped_filename:
        storage_remove(SHOWCASE_BUCKET, [previous_cropped_filename])

    crop_map[safe_name] = cropped_filename
    set_showcase_crop_map(crop_map)
    return jsonify({"message": "Showcase crop saved", "src": storage_public_url(SHOWCASE_BUCKET, cropped_filename)})

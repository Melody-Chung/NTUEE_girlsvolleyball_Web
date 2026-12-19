"""Google Drive mirror + YouTube playlist sync.

Security notes
  * OAuth "web server" flow with state + PKCE; the refresh token is stored Fernet-encrypted and never
    leaves the server.  Scopes are the minimum: ``drive.file`` (only files this app creates),
    ``youtube.readonly`` (read playlists) and ``openid email`` (show which account is connected).
  * Uploads are always kept on the site first; Drive is an archive copy filled by a retrying queue,
    so a Google outage or an expired connection never loses data.
"""
from __future__ import annotations

import base64
import hashlib
import json
import mimetypes
import secrets
import threading
import time
from collections import OrderedDict
from datetime import datetime
from pathlib import Path
from urllib.parse import urlencode

import requests

from .. import config, db
from ..team_config import get_config, get_secret, set_secret

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
DRIVE_FILES = "https://www.googleapis.com/drive/v3/files"
DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files"
YT_PLAYLIST_ITEMS = "https://www.googleapis.com/youtube/v3/playlistItems"
SCOPES = [
    "openid",
    "email",
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/youtube.readonly",
]
STATE_KEY = "google_state_v1"
FOLDER_MIME = "application/vnd.google-apps.folder"
DOC_MIME = "application/vnd.google-apps.document"
TIMEOUT = 30
MAX_ATTEMPTS = 6

_token_cache = {"token": "", "expires": 0.0}
_token_lock = threading.Lock()
_queue_lock = threading.Lock()


class GoogleError(RuntimeError):
    pass


def _now():
    return datetime.now().isoformat(timespec="seconds")


def state() -> dict:
    return db.get_json(STATE_KEY, {}) or {}


def _save_state(**changes) -> dict:
    current = state()
    current.update(changes)
    db.set_json(STATE_KEY, current)
    return current


def is_configured() -> bool:
    return bool(get_config()["google"]["client_id"] and get_secret("google_client_secret"))


def is_connected() -> bool:
    return bool(get_secret("google_refresh_token"))


# ---------------------------------------------------------------------------
# OAuth
# ---------------------------------------------------------------------------

def build_auth_url(redirect_uri: str) -> tuple[str, dict]:
    """Return (url, session_data). session_data must be kept in the user's session until the callback."""
    if not is_configured():
        raise GoogleError("請先在設定填入 Google OAuth Client ID 與 Client Secret。")
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    flow_state = secrets.token_urlsafe(32)
    params = {
        "client_id": get_config()["google"]["client_id"],
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": " ".join(SCOPES),
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "false",
        "state": flow_state,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    return f"{AUTH_URL}?{urlencode(params)}", {"state": flow_state, "verifier": verifier, "redirect_uri": redirect_uri,
                                               "at": time.time()}


def finish_auth(code: str, flow: dict) -> dict:
    response = requests.post(TOKEN_URL, data={
        "code": code,
        "client_id": get_config()["google"]["client_id"],
        "client_secret": get_secret("google_client_secret"),
        "redirect_uri": flow["redirect_uri"],
        "grant_type": "authorization_code",
        "code_verifier": flow["verifier"],
    }, timeout=TIMEOUT)
    if response.status_code != 200:
        raise GoogleError(f"Google 拒絕授權（{response.status_code}）。")
    data = response.json()
    granted = set((data.get("scope") or "").split())
    if "https://www.googleapis.com/auth/drive.file" not in granted:
        raise GoogleError("沒有勾選 Google Drive 權限，請重新連結並允許存取。")
    refresh = data.get("refresh_token")
    if not refresh:
        raise GoogleError("Google 沒有回傳 refresh token，請到 Google 帳號的「第三方存取」移除本網站後再連結一次。")
    set_secret("google_refresh_token", refresh)
    with _token_lock:
        _token_cache.update(token=data.get("access_token", ""), expires=time.time() + int(data.get("expires_in", 0)) - 60)
    email = ""
    try:
        info = requests.get(USERINFO_URL, headers=_auth_headers(), timeout=TIMEOUT).json()
        email = info.get("email", "")
    except requests.RequestException:
        pass
    _save_state(email=email, connected_at=_now(), scopes=sorted(granted), last_error="")
    return state()


def disconnect() -> None:
    token = get_secret("google_refresh_token")
    if token:
        try:
            requests.post(REVOKE_URL, data={"token": token}, timeout=TIMEOUT)
        except requests.RequestException:
            pass
    set_secret("google_refresh_token", None)
    with _token_lock:
        _token_cache.update(token="", expires=0)
    current = state()
    # Folder ids belong to the old account: forget them so a new account gets its own folder tree.
    db.set_json(STATE_KEY, {"disconnected_at": _now(), "previous_email": current.get("email", "")})


def _access_token() -> str:
    with _token_lock:
        if _token_cache["token"] and _token_cache["expires"] > time.time():
            return _token_cache["token"]
        refresh = get_secret("google_refresh_token")
        if not refresh:
            raise GoogleError("尚未連結 Google 帳號。")
        response = requests.post(TOKEN_URL, data={
            "client_id": get_config()["google"]["client_id"],
            "client_secret": get_secret("google_client_secret"),
            "refresh_token": refresh,
            "grant_type": "refresh_token",
        }, timeout=TIMEOUT)
        if response.status_code != 200:
            detail = (response.json() if response.headers.get("content-type", "").startswith("application/json") else {})
            if detail.get("error") == "invalid_grant":
                _save_state(last_error="Google 連結已失效（可能被撤銷或過期），請到設定重新連結。")
            raise GoogleError("無法更新 Google 存取權杖，請重新連結 Google 帳號。")
        data = response.json()
        _token_cache.update(token=data["access_token"], expires=time.time() + int(data.get("expires_in", 3600)) - 60)
        return _token_cache["token"]


def _auth_headers() -> dict:
    return {"Authorization": f"Bearer {_access_token()}"}


def _check(response, what):
    if response.status_code >= 400:
        try:
            message = response.json().get("error", {}).get("message", "")
        except ValueError:
            message = response.text[:200]
        raise GoogleError(f"{what}失敗（{response.status_code}）：{message}")
    return response


# ---------------------------------------------------------------------------
# Drive
# ---------------------------------------------------------------------------

def _root_folder_name() -> str:
    cfg = get_config()
    return cfg["google"]["drive_folder_name"] or f"{cfg['team']['name']} 網站資料"


def _create_folder(name: str, parent: str | None) -> str:
    body = {"name": name, "mimeType": FOLDER_MIME}
    if parent:
        body["parents"] = [parent]
    response = _check(requests.post(DRIVE_FILES, headers=_auth_headers(), json=body,
                                    params={"fields": "id,webViewLink"}, timeout=TIMEOUT), "建立資料夾")
    return response.json()["id"]


def _folder_alive(folder_id: str) -> bool:
    response = requests.get(f"{DRIVE_FILES}/{folder_id}", headers=_auth_headers(),
                            params={"fields": "id,trashed"}, timeout=TIMEOUT)
    return response.status_code == 200 and not response.json().get("trashed")


def ensure_root_folder() -> str:
    current = state()
    root = current.get("root_folder_id")
    if root and _folder_alive(root):
        return root
    root = _create_folder(_root_folder_name(), None)
    _save_state(root_folder_id=root, root_folder_url=f"https://drive.google.com/drive/folders/{root}", folders={})
    return root


def ensure_folder(path: str) -> str:
    """'照片/2026-12' -> folder id, creating missing folders under the app's root folder."""
    root = ensure_root_folder()
    folders = dict(state().get("folders") or {})
    parent = root
    walked = []
    for part in [p for p in path.split("/") if p.strip()]:
        walked.append(part.strip()[:100])
        key = "/".join(walked)
        folder_id = folders.get(key)
        if not folder_id:
            folder_id = _create_folder(walked[-1], parent)
            folders[key] = folder_id
            _save_state(folders=folders)
        parent = folder_id
    return parent


def upload_bytes(content: bytes, name: str, mime: str, folder_id: str, convert_to: str | None = None) -> str:
    """Resumable upload (works for any size). Returns the Drive file id."""
    metadata = {"name": name, "parents": [folder_id]}
    if convert_to:
        metadata["mimeType"] = convert_to
    start = _check(requests.post(
        DRIVE_UPLOAD, params={"uploadType": "resumable", "fields": "id"},
        headers={**_auth_headers(), "X-Upload-Content-Type": mime, "X-Upload-Content-Length": str(len(content))},
        json=metadata, timeout=TIMEOUT), "開始上傳")
    session_url = start.headers.get("Location")
    if not session_url:
        raise GoogleError("Google Drive 沒有回傳上傳網址。")
    done = _check(requests.put(session_url, data=content, headers={"Content-Type": mime},
                               timeout=max(TIMEOUT, len(content) // 200_000)), "上傳檔案")
    return done.json()["id"]


def trash_file(file_id: str) -> None:
    requests.patch(f"{DRIVE_FILES}/{file_id}", headers=_auth_headers(), json={"trashed": True}, timeout=TIMEOUT)


# ---------------------------------------------------------------------------
# Photos stored only in Drive (photo_storage = "drive")
# ---------------------------------------------------------------------------

PHOTO_CACHE_BYTES = 64 * 1024 * 1024  # in memory only: nothing is written to the server's disk
_photo_cache: "OrderedDict[str, tuple[bytes, str]]" = OrderedDict()
_photo_cache_size = 0
_photo_cache_lock = threading.Lock()


def photos_on_drive() -> bool:
    return get_config()["google"]["photo_storage"] == "drive"


def store_photo(content: bytes, filename: str, mime: str, thumb: bytes, folder_path: str) -> dict:
    """Upload a cleaned photo + its thumbnail. Returns the ids to keep in the database."""
    if not (is_configured() and is_connected()):
        raise GoogleError("照片設定為存在 Google 雲端硬碟，但還沒連結 Google 帳號（請隊長到 設定 → Google 與 YouTube）。")
    full_id = upload_bytes(content, filename, mime, ensure_folder(folder_path))
    try:
        thumb_id = upload_bytes(thumb, f"thumb_{filename.rsplit('.', 1)[0]}.jpg", "image/jpeg",
                                ensure_folder("網站縮圖（請勿刪除）"))
    except (GoogleError, requests.RequestException):
        thumb_id = None  # the full photo is enough; grids just load the bigger file
    _save_state(last_drive_sync=_now(), last_error="")
    return {"drive_file_id": full_id, "drive_thumb_id": thumb_id}


def fetch_photo(file_id: str) -> tuple[bytes, str]:
    global _photo_cache_size
    with _photo_cache_lock:
        hit = _photo_cache.get(file_id)
        if hit:
            _photo_cache.move_to_end(file_id)
            return hit
    response = requests.get(f"{DRIVE_FILES}/{file_id}", params={"alt": "media"}, headers=_auth_headers(),
                            timeout=TIMEOUT)
    _check(response, "讀取照片")
    item = (response.content, response.headers.get("content-type", "application/octet-stream").split(";")[0])
    with _photo_cache_lock:
        if file_id not in _photo_cache and len(item[0]) < PHOTO_CACHE_BYTES // 8:
            _photo_cache[file_id] = item
            _photo_cache_size += len(item[0])
            while _photo_cache_size > PHOTO_CACHE_BYTES and _photo_cache:
                _, (old, _mime) = _photo_cache.popitem(last=False)
                _photo_cache_size -= len(old)
    return item


def forget_photo(*file_ids) -> None:
    """Move a deleted photo (and thumbnail) to the Drive trash; recoverable there for 30 days."""
    global _photo_cache_size
    for file_id in [f for f in file_ids if f]:
        with _photo_cache_lock:
            old = _photo_cache.pop(file_id, None)
            if old:
                _photo_cache_size -= len(old[0])
        try:
            trash_file(file_id)
        except (GoogleError, requests.RequestException):
            pass


_migration_lock = threading.Lock()


def migrate_local_photos() -> dict:
    """Move every photo still on the server into Drive, then delete the server copy."""
    from ..images import make_thumbnail
    from .posts import drive_folder, doc_name

    if not _migration_lock.acquire(blocking=False):
        return state().get("photo_migration") or {}
    try:
        jobs = []
        for row in db.select("gallery", "id, filename, uploaded_date", [("is", "drive_file_id", None)]):
            month = str(row.get("uploaded_date") or "")[:7] or "未分類"
            jobs.append(("gallery", row["id"], "gallery", row["filename"], f"照片/相簿/{month}"))
        posts = {p["id"]: p for p in db.select("posts", "*")}
        for row in db.select("post_photos", "id, post_id, filename", [("is", "drive_file_id", None)]):
            post = posts.get(row["post_id"])
            if post:
                jobs.append(("post_photos", row["id"], "posts", row["filename"],
                             f"{drive_folder(post)}/{doc_name(post)}"))
        progress = {"total": len(jobs), "done": 0, "failed": 0, "started_at": _now(), "finished_at": ""}
        _save_state(photo_migration=progress)
        for table, row_id, bucket, filename, folder in jobs:
            path = local_path(bucket, filename)
            try:
                content = path.read_bytes()
                mime = mimetypes.guess_type(filename)[0] or "image/jpeg"
                ids = store_photo(content, filename, mime, make_thumbnail(content), folder)
                db.update(table, ids, [("eq", "id", row_id)])
                path.unlink(missing_ok=True)
                progress["done"] += 1
            except FileNotFoundError:
                progress["failed"] += 1
            except Exception as error:  # noqa: BLE001 - keep going, report at the end
                progress["failed"] += 1
                progress["last_error"] = str(error)[:200]
            _save_state(photo_migration=progress)
        progress["finished_at"] = _now()
        _save_state(photo_migration=progress)
        return progress
    finally:
        _migration_lock.release()


def local_photo_count() -> int:
    conn = db.connect()
    return sum(conn.execute(f"SELECT COUNT(*) FROM {t} WHERE drive_file_id IS NULL").fetchone()[0]
               for t in ("gallery", "post_photos"))


# ---------------------------------------------------------------------------
# Drive mirror queue
# ---------------------------------------------------------------------------

def enqueue(kind: str, ref: str, folder_path: str, name: str, mime: str = "") -> None:
    """Queue a copy to Drive.  kind: 'file' (ref = '<bucket>/<filename>') or 'post_doc' (ref = post id).

    Nothing is queued while Drive backup is off; "備份所有舊照片與貼文" catches up later."""
    if not get_config()["google"]["drive_enabled"]:
        return
    existing = db.select_one("drive_sync", "id", [("eq", "kind", kind), ("eq", "ref", str(ref)),
                                                  ("in", "status", ["pending", "error"])])
    if existing:
        db.update("drive_sync", {"folder_path": folder_path, "name": name, "mime": mime, "status": "pending",
                                 "attempts": 0, "updated_at": _now()}, [("eq", "id", existing["id"])])
    else:
        db.insert("drive_sync", {"kind": kind, "ref": str(ref), "folder_path": folder_path, "name": name,
                                 "mime": mime, "status": "pending", "created_at": _now(), "updated_at": _now()})
    kick()


def mirror_enabled() -> bool:
    return get_config()["google"]["drive_enabled"] and is_configured() and is_connected()


def kick() -> None:
    """Process the queue soon, off the request thread."""
    if not mirror_enabled() or not config.EMBEDDED_SCHEDULER:
        return
    threading.Thread(target=lambda: _safe_process(10), name="vbt-drive-kick", daemon=True).start()


def _safe_process(limit):
    try:
        process_queue(limit)
    except Exception as error:  # noqa: BLE001 - recorded in state
        _save_state(last_error=str(error)[:300])


def _file_bytes(ref: str) -> bytes | None:
    bucket, _, filename = ref.partition("/")
    path = (config.UPLOAD_DIR / bucket / filename).resolve()
    if config.UPLOAD_DIR.resolve() not in path.parents or not path.is_file():
        return None
    return path.read_bytes()


def process_queue(limit: int = 10) -> int:
    if not mirror_enabled():
        return 0
    if not _queue_lock.acquire(blocking=False):
        return 0
    done = 0
    try:
        rows = db.select("drive_sync", "*", [("eq", "status", "pending")], order_by="id", limit=limit)
        rows += db.select("drive_sync", "*", [("eq", "status", "error"), ("lt", "attempts", MAX_ATTEMPTS)],
                          order_by="id", limit=max(0, limit - len(rows)))
        for row in rows:
            try:
                if row["kind"] == "file":
                    content = _file_bytes(row["ref"])
                    if content is None:
                        db.update("drive_sync", {"status": "skipped", "error": "檔案已不存在", "updated_at": _now()},
                                  [("eq", "id", row["id"])])
                        continue
                    file_id = upload_bytes(content, row["name"], row["mime"] or "application/octet-stream",
                                           ensure_folder(row["folder_path"]))
                elif row["kind"] == "post_doc":
                    from .posts import post_as_html  # local import: posts imports this module
                    html = post_as_html(int(row["ref"]))
                    if html is None:
                        db.update("drive_sync", {"status": "skipped", "error": "貼文已刪除", "updated_at": _now()},
                                  [("eq", "id", row["id"])])
                        continue
                    previous = db.select_one("drive_sync", "drive_file_id",
                                             [("eq", "kind", "post_doc"), ("eq", "ref", row["ref"]),
                                              ("eq", "status", "done")], order_by="id", desc=True)
                    file_id = upload_bytes(html.encode("utf-8"), row["name"], "text/html",
                                           ensure_folder(row["folder_path"]), convert_to=DOC_MIME)
                    if previous and previous.get("drive_file_id"):
                        trash_file(previous["drive_file_id"])  # keep one current doc per post
                else:
                    continue
                db.update("drive_sync", {"status": "done", "drive_file_id": file_id, "error": None,
                                         "updated_at": _now()}, [("eq", "id", row["id"])])
                done += 1
            except (GoogleError, requests.RequestException, OSError) as error:
                db.update("drive_sync", {"status": "error", "attempts": int(row["attempts"] or 0) + 1,
                                         "error": str(error)[:500], "updated_at": _now()}, [("eq", "id", row["id"])])
                _save_state(last_error=str(error)[:300])
        if done:
            _save_state(last_drive_sync=_now(), last_error="")
        return done
    finally:
        _queue_lock.release()


def queue_stats() -> dict:
    conn = db.connect()
    rows = conn.execute("SELECT status, COUNT(*) AS n FROM drive_sync GROUP BY status").fetchall()
    stats = {row["status"]: row["n"] for row in rows}
    failed = db.select("drive_sync", "name, error, attempts, updated_at", [("eq", "status", "error")],
                       order_by="id", desc=True, limit=5)
    return {"pending": stats.get("pending", 0), "done": stats.get("done", 0), "error": stats.get("error", 0),
            "skipped": stats.get("skipped", 0), "recent_errors": failed}


def retry_failed() -> int:
    rows = db.update("drive_sync", {"status": "pending", "attempts": 0, "updated_at": _now()},
                     [("eq", "status", "error")])
    kick()
    return len(rows)


# ---------------------------------------------------------------------------
# YouTube playlist sync (YouTube is the source of truth: upload there, add to the playlist)
# ---------------------------------------------------------------------------

def _playlist_items(playlist_id: str) -> list[dict]:
    api_key = get_secret("youtube_api_key")
    items, page = [], None
    for _ in range(20):  # at most 1000 videos per playlist
        params = {"part": "snippet,contentDetails", "playlistId": playlist_id, "maxResults": 50}
        if page:
            params["pageToken"] = page
        if api_key:
            params["key"] = api_key
            response = requests.get(YT_PLAYLIST_ITEMS, params=params, timeout=TIMEOUT)
        else:
            response = requests.get(YT_PLAYLIST_ITEMS, params=params, headers=_auth_headers(), timeout=TIMEOUT)
        data = _check(response, "讀取播放清單").json()
        items.extend(data.get("items") or [])
        page = data.get("nextPageToken")
        if not page:
            break
    return items


def _section_id(title: str) -> int:
    row = db.select_one("video_sections", "id", [("eq", "title", title)])
    if row:
        return row["id"]
    return db.insert("video_sections", {"title": title, "notes_content": "[]"})[0]["id"]


def sync_youtube() -> dict:
    cfg = get_config()["google"]
    if not cfg["youtube_playlists"]:
        return {"added": 0, "message": "還沒有設定要同步的播放清單。"}
    if not get_secret("youtube_api_key") and not is_connected():
        raise GoogleError("請先連結 Google 帳號，或填入 YouTube API key。")
    added, seen = 0, 0
    for mapping in cfg["youtube_playlists"]:
        section = _section_id(mapping["section_title"])
        for item in _playlist_items(mapping["playlist_id"]):
            snippet = item.get("snippet") or {}
            video_id = (item.get("contentDetails") or {}).get("videoId") or (snippet.get("resourceId") or {}).get("videoId")
            title = snippet.get("title") or ""
            if not video_id or title in {"Private video", "Deleted video"}:
                continue
            seen += 1
            if db.select_one("videos", "id", [("eq", "yt_video_id", video_id), ("eq", "section_id", section)]):
                continue
            published = (item.get("contentDetails") or {}).get("videoPublishedAt") or snippet.get("publishedAt") or _now()
            db.insert("videos", {"url": f"https://www.youtube.com/watch?v={video_id}", "title": title[:200],
                                 "section_id": section, "yt_video_id": video_id, "source": "youtube",
                                 "added_date": published[:19].replace("T", " ")})
            added += 1
    _save_state(last_youtube_sync=_now(), last_youtube_result={"added": added, "seen": seen})
    return {"added": added, "seen": seen, "message": f"同步完成：新增 {added} 部，播放清單共 {seen} 部。"}


def status() -> dict:
    current = state()
    return {
        "configured": is_configured(),
        "connected": is_connected(),
        "email": current.get("email", ""),
        "connected_at": current.get("connected_at", ""),
        "root_folder_url": current.get("root_folder_url", ""),
        "last_drive_sync": current.get("last_drive_sync", ""),
        "last_youtube_sync": current.get("last_youtube_sync", ""),
        "last_youtube_result": current.get("last_youtube_result"),
        "last_error": current.get("last_error", ""),
        "queue": queue_stats(),
        "photo_storage": get_config()["google"]["photo_storage"],
        "photos_on_server": local_photo_count(),
        "photo_migration": current.get("photo_migration"),
        "scopes": SCOPES,
    }


def local_path(bucket: str, filename: str) -> Path:
    return config.UPLOAD_DIR / bucket / filename


def as_json(value) -> str:
    return json.dumps(value, ensure_ascii=False)

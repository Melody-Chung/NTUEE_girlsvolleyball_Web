"""Team posts (練球文 / 比賽文 / 寒暑訓文 / 隊遊文) and their Google Drive archive copies."""
from __future__ import annotations

import html
import json
import re
from datetime import date, datetime, timedelta

from .. import db
from ..team_config import get_config, slot_defs
from . import facebook, google
from . import lottery_data as ld

CATEGORIES = {
    "practice": "練球",
    "match": "比賽",
    "camp": "寒暑訓",
    "trip": "隊遊",
    "other": "其他",
}
VISIBILITY = {"members", "public"}
POST_BUCKET = "posts"
GALLERY_BUCKET = "gallery"
WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"]
YT_ID = re.compile(r"(?:youtu\.be/|youtube\.com/(?:watch\?(?:.*&)?v=|shorts/|embed/|live/))([A-Za-z0-9_-]{11})")


def _now():
    return datetime.now().isoformat(timespec="seconds")


def youtube_ids(values) -> list[str]:
    ids = []
    for value in values or []:
        match = YT_ID.search(str(value or ""))
        if match and match.group(1) not in ids:
            ids.append(match.group(1))
    return ids[:20]


def row_to_post(row, photos=None) -> dict:
    post = dict(row)
    for key, default in (("meta", {}), ("videos", [])):
        try:
            post[key] = json.loads(post.get(key) or json.dumps(default))
        except (TypeError, json.JSONDecodeError):
            post[key] = default
    post["category_label"] = CATEGORIES.get(post["category"], post["category"])
    post["auto"] = bool(post.get("auto"))
    if photos is not None:
        post["photos"] = photos
    return post


def photos_for(post_ids) -> dict[int, list]:
    if not post_ids:
        return {}
    rows = db.select("post_photos", "id, post_id, filename, caption, drive_thumb_id",
                     [("in", "post_id", list(post_ids))], order_by="id")
    grouped: dict[int, list] = {}
    for row in rows:
        url = f"/media/{POST_BUCKET}/{row['filename']}"
        grouped.setdefault(row["post_id"], []).append(
            {"id": row["id"], "filename": row["filename"], "caption": row["caption"], "url": url,
             "thumb_url": f"{url}?size=thumb" if row.get("drive_thumb_id") else url})
    return grouped


# ---------------------------------------------------------------------------
# Drive archive
# ---------------------------------------------------------------------------

def _safe_name(text: str) -> str:
    return re.sub(r'[\\/:*?"<>|\n\r\t]+', " ", text or "").strip()[:80] or "未命名"


def drive_folder(post) -> str:
    label = CATEGORIES.get(post["category"], "其他")
    year = str(post.get("event_date") or "")[:4] or "未分類"
    return f"貼文/{label}/{year}"


def doc_name(post) -> str:
    return _safe_name(f"{post.get('event_date', '')} {post.get('title', '')}")


def queue_post(post_id: int) -> None:
    row = db.select_one("posts", "*", [("eq", "id", post_id)])
    if row:
        google.enqueue("post_doc", str(post_id), drive_folder(row), doc_name(row))


def queue_photo(post, filename: str, mime: str) -> None:
    google.enqueue("file", f"{POST_BUCKET}/{filename}", f"{drive_folder(post)}/{doc_name(post)}", filename, mime)


def queue_gallery_photo(filename: str, mime: str = "image/jpeg") -> None:
    google.enqueue("file", f"{GALLERY_BUCKET}/{filename}", f"照片/相簿/{datetime.now():%Y-%m}", filename, mime)


def post_as_html(post_id: int) -> str | None:
    """Google Docs import source for one post (all user text escaped)."""
    row = db.select_one("posts", "*", [("eq", "id", post_id)])
    if not row:
        return None
    post = row_to_post(row, photos_for([post_id]).get(post_id, []))
    esc = html.escape
    paragraphs = "".join(f"<p>{esc(line) or '&nbsp;'}</p>" for line in (post["body"] or "").split("\n"))
    videos = "".join(f'<li><a href="https://www.youtube.com/watch?v={esc(v)}">https://www.youtube.com/watch?v={esc(v)}</a></li>'
                     for v in post["videos"])
    photo_names = "".join(f"<li>{esc(p['filename'])}</li>" for p in post["photos"])
    return (
        "<html><head><meta charset='utf-8'></head><body>"
        f"<h1>{esc(post['title'])}</h1>"
        f"<p><b>{esc(post['category_label'])}</b>｜{esc(post['event_date'])}"
        f"{'～' + esc(post['end_date']) if post.get('end_date') else ''}｜{esc(post.get('author') or '系統')}</p>"
        f"{paragraphs}"
        f"{'<h3>影片</h3><ul>' + videos + '</ul>' if videos else ''}"
        f"{'<h3>照片（同資料夾）</h3><ul>' + photo_names + '</ul>' if photo_names else ''}"
        "</body></html>"
    )


def backfill_drive() -> int:
    """Queue everything that was uploaded before Drive was connected."""
    count = 0
    done_refs = {r["ref"] for r in db.select("drive_sync", "ref", [("in", "status", ["done", "pending", "error"])])}
    for row in db.select("gallery", "filename, uploaded_date", [("is", "drive_file_id", None)], order_by="id"):
        ref = f"{GALLERY_BUCKET}/{row['filename']}"
        if ref not in done_refs:
            month = str(row.get("uploaded_date") or "")[:7] or "未分類"
            google.enqueue("file", ref, f"照片/相簿/{month}", row["filename"], "")
            count += 1
    posts = {p["id"]: p for p in db.select("posts", "*")}
    for post_id in posts:
        if str(post_id) not in done_refs:
            queue_post(post_id)
            count += 1
    for photo in db.select("post_photos", "post_id, filename", [("is", "drive_file_id", None)]):
        ref = f"{POST_BUCKET}/{photo['filename']}"
        if ref not in done_refs and photo["post_id"] in posts:
            queue_photo(posts[photo["post_id"]], photo["filename"], "")
            count += 1
    return count


# ---------------------------------------------------------------------------
# Automatic practice post (練球文)
# ---------------------------------------------------------------------------

def _fmt(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def practice_snapshot(day: str) -> dict:
    """Courts, planned menu and leave list for one practice day."""
    results = ld.parse_court_results(facebook.display_content(day[:7])).get(day, {})
    slots = []
    for slot in slot_defs():
        courts = sorted(results.get(slot["key"], set()), key=lambda c: (ld.court_number(c) or 0, c))
        slots.append({"key": slot["key"], "label": slot["label"],
                      "courts": [facebook.short_court(c) for c in courts]})
    menu = db.get_json("practice_menu", {}) or {}
    names = lambda items: [str((i or {}).get("name") if isinstance(i, dict) else i) for i in (items or [])]  # noqa: E731
    absences = db.select("attendance_ranges", "username, start_min, end_min, status", [("eq", "date", day)],
                         order_by="start_min")
    return {
        "date": day,
        "slots": slots,
        "menu": {"first_half": names(menu.get("first_half")), "second_half": names(menu.get("second_half"))},
        "leave": [{"username": a["username"], "range": f"{_fmt(a['start_min'])}-{_fmt(a['end_min'])}"}
                  for a in absences if a["status"] == "absent"],
        "coming_retired": [{"username": a["username"], "range": f"{_fmt(a['start_min'])}-{_fmt(a['end_min'])}"}
                           for a in absences if a["status"] == "attend"],
    }


def practice_body(snap: dict) -> str:
    lines = []
    for slot in snap["slots"]:
        lines.append(f"{slot['label']}｜{'、'.join(slot['courts']) if slot['courts'] else '沒場'}")
    menu = snap["menu"]
    if menu["first_half"] or menu["second_half"]:
        lines.append("")
        if menu["first_half"]:
            lines.append("上半菜單：" + "、".join(menu["first_half"]))
        if menu["second_half"]:
            lines.append("下半菜單：" + "、".join(menu["second_half"]))
    if snap["leave"]:
        lines.append("")
        lines.append("請假：" + "、".join(f"{a['username']}（{a['range']}）" for a in snap["leave"]))
    if snap["coming_retired"]:
        lines.append("學姊會來：" + "、".join(f"{a['username']}（{a['range']}）" for a in snap["coming_retired"]))
    return "\n".join(lines)


def create_practice_post(day: str, force: bool = False) -> dict | None:
    """Create (once) the 練球文 for ``day``. Returns the post, or None if skipped."""
    existing = db.select_one("posts", "id", [("eq", "category", "practice"), ("eq", "event_date", day),
                                             ("eq", "auto", 1)])
    if existing and not force:
        return None
    snap = practice_snapshot(day)
    cfg = get_config()["posts"]
    if cfg["practice_post_skip_no_court"] and not any(s["courts"] for s in snap["slots"]) and not force:
        return None
    weekday = WEEKDAYS[date.fromisoformat(day).weekday()]
    d = date.fromisoformat(day)
    values = {
        "category": "practice",
        "title": f"{d.month}/{d.day}（{weekday}）練球",
        "body": practice_body(snap),
        "event_date": day,
        "visibility": "members",
        "author": None,
        "auto": 1,
        "meta": json.dumps(snap, ensure_ascii=False),
        "videos": "[]",
        "updated_at": _now(),
    }
    if existing:
        db.update("posts", values, [("eq", "id", existing["id"])])
        post_id = existing["id"]
    else:
        post_id = db.insert("posts", {**values, "created_at": _now()})[0]["id"]
    queue_post(post_id)
    return row_to_post(db.select_one("posts", "*", [("eq", "id", post_id)]), [])


def practice_days_due(moment: datetime) -> list[str]:
    """Practice dates whose auto post time has passed today (same-day only, no back-fill)."""
    cfg = get_config()
    if not cfg["posts"]["practice_post_enabled"]:
        return []
    today = moment.date()
    if today.weekday() not in set(cfg["lottery"]["practice_weekdays"]):
        return []
    slots = slot_defs()
    first_start = min(s["start_hour"] for s in slots) * 60 if slots else 18 * 60
    post_at = max(0, first_start - cfg["posts"]["practice_post_lead_minutes"])
    if moment.hour * 60 + moment.minute < post_at:
        return []
    return [today.isoformat()]


def next_practice_post_time(moment: datetime) -> str:
    cfg = get_config()
    weekdays = set(cfg["lottery"]["practice_weekdays"])
    if not cfg["posts"]["practice_post_enabled"] or not weekdays:
        return ""
    slots = slot_defs()
    first_start = min(s["start_hour"] for s in slots) * 60 if slots else 18 * 60
    post_at = max(0, first_start - cfg["posts"]["practice_post_lead_minutes"])
    for offset in range(0, 8):
        day = moment.date() + timedelta(days=offset)
        if day.weekday() in weekdays and (offset or moment.hour * 60 + moment.minute < post_at):
            return f"{day.isoformat()} {_fmt(post_at)}"
    return ""

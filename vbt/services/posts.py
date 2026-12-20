"""Team posts (練球文 / 比賽文 / 寒暑訓文 / 隊遊文) and their Google Drive archive copies."""
from __future__ import annotations

import html
import json
import re
from datetime import date, datetime, timedelta

from .. import db
from ..team_config import get_config, slot_defs
from . import facebook, google, practice_days
from . import lottery_data as ld

CATEGORIES = {
    "practice": "練球",
    "match": "比賽",
    "camp": "寒暑訓",
    "trip": "隊遊",
    "other": "貼文",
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
        for match in YT_ID.finditer(str(value or "")):
            if match.group(1) not in ids:
                ids.append(match.group(1))
    return ids[:20]


def derive_title(body: str) -> str:
    """FB-style posts have no title field: use the first line (links dropped)."""
    for line in (body or "").split("\n"):
        text = re.sub(r"https?://\S+", "", line).strip()
        if text:
            return text[:60] + ("…" if len(text) > 60 else "")
    return "分享了照片"


def comments_for(post_ids) -> dict[int, list]:
    if not post_ids:
        return {}
    rows = db.select("post_comments", "id, post_id, username, body, attendance_id, created_at",
                     [("in", "post_id", list(post_ids))], order_by="id")
    grouped: dict[int, list] = {}
    for row in rows:
        grouped.setdefault(row["post_id"], []).append(row)
    return grouped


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


def semester_start(day: date) -> date | None:
    """First Monday of the semester that ``day`` belongs to (config, else a NTU-style guess)."""
    configured = get_config()["posts"].get("semester_start") or ""
    if configured:
        try:
            start = date.fromisoformat(configured)
            if start <= day <= start + timedelta(weeks=24):
                return start
        except ValueError:
            pass
    def monday_on_or_after(d: date) -> date:
        return d + timedelta(days=(7 - d.weekday()) % 7)
    if day.month >= 8:
        return monday_on_or_after(date(day.year, 9, 1))
    if day.month == 1:
        return monday_on_or_after(date(day.year - 1, 9, 1))
    return monday_on_or_after(date(day.year, 2, 15))


def semester_week(day: date) -> int | None:
    start = semester_start(day)
    if not start or day < start:
        return None
    week = (day - start).days // 7 + 1
    return week if week <= 22 else None


def slot_names(count: int) -> list[str]:
    return ["前半", "後半"] if count == 2 else [f"第{i + 1}段" for i in range(count)]


def practice_snapshot(day: str) -> dict:
    """Courts per slot and the planned menu for one practice day."""
    results = ld.parse_court_results(facebook.display_content(day[:7])).get(day, {})
    defs = slot_defs()
    names = slot_names(len(defs))
    slots = []
    for index, slot in enumerate(defs):
        courts = sorted(results.get(slot["key"], set()), key=lambda c: (ld.court_number(c) or 0, c))
        slots.append({"key": slot["key"], "name": names[index], "start": slot["start_hour"] * 60,
                      "end": slot["end_hour"] * 60,
                      "courts": [str(ld.court_number(c) or c) for c in courts]})
    menu = db.get_json("practice_menu", {}) or {}
    item_names = lambda items: [str((i or {}).get("name") if isinstance(i, dict) else i) for i in (items or [])]  # noqa: E731
    return {
        "date": day,
        "slots": slots,
        "menu": {"first_half": item_names(menu.get("first_half")), "second_half": item_names(menu.get("second_half"))},
    }


def practice_title(day: str) -> str:
    d = date.fromisoformat(day)
    week = semester_week(d)
    return f"[W{week}]" if week else f"{d.month}/{d.day}（{WEEKDAYS[d.weekday()]}）練球"


def practice_body(snap: dict) -> str:
    """Same shape as the team's FB posts:
        12/24（四）18:00-22:00
        前半x 後半4
    """
    d = date.fromisoformat(snap["date"])
    slots = snap["slots"]
    info = practice_days.day_info(d)
    window = f"{_fmt(info['start_min'])}-{_fmt(info['end_min'])}"
    lines = [f"{d.month}/{d.day}（{WEEKDAYS[d.weekday()]}）{window}",
             " ".join(f"{s['name']}{'、'.join(s['courts']) if s['courts'] else 'x'}" for s in slots)]
    menu = snap["menu"]
    if menu["first_half"] or menu["second_half"]:
        lines.append("")
        if menu["first_half"]:
            lines.append("前半菜單：" + "、".join(menu["first_half"]))
        if menu["second_half"]:
            lines.append("後半菜單：" + "、".join(menu["second_half"]))
    return "\n".join(lines)


def _practice_row(day: str):
    return db.select_one("posts", "*", [("eq", "category", "practice"), ("eq", "event_date", day), ("eq", "auto", 1)])


def _write_practice_post(day: str, existing=None) -> int:
    snap = practice_snapshot(day)
    values = {"title": practice_title(day), "body": practice_body(snap),
              "meta": json.dumps(snap, ensure_ascii=False), "updated_at": _now()}
    if existing:
        meta = json.loads(existing.get("meta") or "{}")
        if meta.get("edited"):
            return existing["id"]  # a captain edited it: keep their version
        if (existing.get("title"), existing.get("body"), existing.get("meta")) == \
                (values["title"], values["body"], values["meta"]):
            return existing["id"]  # nothing changed: no write, no Drive re-sync
        db.update("posts", values, [("eq", "id", existing["id"])])
        post_id = existing["id"]
    else:
        post_id = db.insert("posts", {**values, "category": "practice", "event_date": day, "visibility": "members",
                                      "author": None, "auto": 1, "videos": "[]", "created_at": _now()})[0]["id"]
    queue_post(post_id)
    return post_id


def refresh_practice_post(day: str) -> None:
    """Re-render an existing auto 練球文 (e.g. the captain changed that day's time)."""
    existing = _practice_row(day)
    if existing:
        _write_practice_post(day, existing)


def ensure_practice_post(day: str) -> int:
    """The 練球文 for ``day`` (created now if needed, e.g. when the first leave comes in)."""
    return _write_practice_post(day, _practice_row(day))


def create_practice_post(day: str, force: bool = False) -> dict | None:
    """Scheduled / manual creation. Returns the post, or None if it already existed (it is refreshed)."""
    existing = _practice_row(day)
    if existing and not force:
        _write_practice_post(day, existing)
        return None
    if not existing and not force and get_config()["posts"]["practice_post_skip_no_court"] \
            and not any(s["courts"] for s in practice_snapshot(day)["slots"]):
        return None
    post_id = _write_practice_post(day, existing)
    return row_to_post(db.select_one("posts", "*", [("eq", "id", post_id)]), [])


# --- leave / "I'm coming" as comments under the day's 練球文 -------------------------------

def range_label(start: int, end: int, day: str | None = None) -> str:
    slots = practice_snapshot_slots()
    window = practice_days.day_info(day) if day else None
    if window and start <= window["start_min"] and end >= window["end_min"]:
        return "整場"
    if not window and slots and start <= min(s["start"] for s in slots) and end >= max(s["end"] for s in slots):
        return "整場"
    for slot in slots:
        if start == slot["start"] and end == slot["end"]:
            return slot["name"]
    return f"{_fmt(start)}-{_fmt(end)}"


def practice_snapshot_slots() -> list[dict]:
    defs = slot_defs()
    names = slot_names(len(defs))
    return [{"name": names[i], "start": s["start_hour"] * 60, "end": s["end_hour"] * 60} for i, s in enumerate(defs)]


def attendance_comment_text(row) -> str:
    label = range_label(row["start_min"], row["end_min"], row["date"])
    reason = (row.get("reason") or "").strip()
    if row["status"] == "attend":
        return f"會來 {label}" + (f"：{reason}" if reason else "")
    if row.get("private"):
        return f"請假 {label}（原因只給隊長）"
    return f"請假 {label}：{reason}" if reason else f"請假 {label}"


def sync_attendance_comment(attendance_id: int, replaced_ids=()) -> int:
    """Post (or re-post after a merge) the comment for one attendance range. Returns the post id."""
    ids = [attendance_id, *replaced_ids]
    db.delete("post_comments", [("in", "attendance_id", ids)])
    row = db.select_one("attendance_ranges", "*", [("eq", "id", attendance_id)])
    if not row:
        return 0
    post_id = ensure_practice_post(row["date"])
    db.insert("post_comments", {"post_id": post_id, "username": row["username"],
                                "body": attendance_comment_text(row), "attendance_id": attendance_id,
                                "created_at": _now()})
    return post_id


def remove_attendance_comment(attendance_id: int) -> int:
    row = db.select_one("post_comments", "post_id", [("eq", "attendance_id", attendance_id)])
    db.delete("post_comments", [("eq", "attendance_id", attendance_id)])
    return row["post_id"] if row else 0


def practice_days_due(moment: datetime) -> list[str]:
    """Today, if it is a practice day (calendar) and its auto post time has passed (no back-fill)."""
    cfg = get_config()
    if not cfg["posts"]["practice_post_enabled"]:
        return []
    info = practice_days.day_info(moment.date())
    if not info["practice"]:
        return []
    post_at = max(0, info["start_min"] - cfg["posts"]["practice_post_lead_minutes"])
    if moment.hour * 60 + moment.minute < post_at:
        return []
    return [info["date"]]


def next_practice_post_time(moment: datetime) -> str:
    cfg = get_config()
    if not cfg["posts"]["practice_post_enabled"]:
        return ""
    now_min = moment.hour * 60 + moment.minute
    for info in practice_days.range_infos(moment.date(), moment.date() + timedelta(days=40)):
        if not info["practice"]:
            continue
        post_at = max(0, info["start_min"] - cfg["posts"]["practice_post_lead_minutes"])
        if info["date"] != moment.date().isoformat() or now_min < post_at:
            return f"{info['date']} {_fmt(post_at)}"
    return ""

"""Team-specific settings edited from the in-app settings page.

Everything that used to be hard-coded for one team (name, courts, time slots,
number of NTU rent accounts, tickets per account...) lives here so any NTU team
can run its own copy.  Secrets (NTU rent passwords, Facebook token) are stored
separately, encrypted, and are never sent to the browser.
"""
from __future__ import annotations

import copy
import os
import re
import threading

from cryptography.fernet import Fernet, InvalidToken

from . import config, db

CONFIG_KEY = "team_config_v1"
SECRETS_KEY = "team_secrets_v1"
_cache = {"value": None}
_lock = threading.Lock()

DEFAULT_CONFIG = {
    "team": {
        "name": "我的球隊",
        "short_name": "球隊",
        "sport": "排球",
        "accent_color": "#e8590c",
        "copyright": "",
    },
    "contacts": {
        "captain_name": "",
        "captain_link": "",
        "vice_name": "",
        "vice_link": "",
        "ig_text": "",
        "ig_link": "",
        "fb_group_name": "",
        "fb_group_url": "",
    },
    "venue": {
        # NTU rent system venue category (?K=89 is the volleyball courts)
        "category_k": "89",
        "venues": [{"sn": str(41 + i), "name": f"Court {i + 1}"} for i in range(7)],
        "lottery_courts": ["Court 4", "Court 5", "Court 6", "Court 7"],
        "slots": [
            {"key": "slot1", "label": "18:00-20:00", "start_hour": 18, "end_hour": 20},
            {"key": "slot2", "label": "20:00-22:00", "start_hour": 20, "end_hour": 22},
        ],
        # Names our rent accounts appear as in the public schedule ("Booked By")
        "team_keywords": [],
        "exclude_keywords": [],
        "ignore_reservation": True,
    },
    "lottery": {
        "accounts": [{"label": label, "display_name": "", "username": ""} for label in "ABCDE"],
        "tickets_per_account": 10,
        "max_tickets_per_pool": 5,
        "practice_weekdays": [0, 4],
        "half_life_months": 12,
        "late_slot_weight": 1.3,
    },
    "automation": {
        "auto_pull_enabled": False,
        "auto_pull_day": 20,
        "auto_pull_hour": 10,
        "auto_pull_minute": 5,
        "auto_pull_month": "next",
        "submit_reminder_enabled": False,
        "submit_day": 15,
        "submit_hour": 9,
        "fb_auto_post_enabled": False,
        "fb_post_day": 20,
        "fb_post_hour": 12,
    },
    "facebook": {
        "page_id": "",
        "post_template": "📅 {month} 場地單出爐！\n{schedule}\n\n詳細請看：{site_url}",
        "site_url": "",
    },
    "google": {
        # OAuth client (Google Cloud console, type "Web application"); the secret is stored encrypted.
        "client_id": "",
        "drive_enabled": False,
        # "server": photos stay on the web server (Drive optional backup)
        # "drive": photos live only in Google Drive; the server keeps no copy and serves them through
        #          an authenticated proxy (so members-only photos stay private)
        "photo_storage": "server",
        "drive_folder_name": "",
        "youtube_sync_enabled": False,
        # [{"playlist_id": "PL...", "section_title": "大電盃"}]
        "youtube_playlists": [],
    },
    "posts": {
        "practice_post_enabled": False,
        # minutes before the first slot starts (e.g. 360 -> 12:00 for an 18:00 practice)
        "practice_post_lead_minutes": 360,
        "practice_post_skip_no_court": False,
        "default_visibility": "members",
        # legacy: a day in week 1 (YYYY-MM-DD); now set on the practice calendar (semester_starts)
        "semester_start": "",
    },
    "security": {
        "registration_open": True,
        "session_days": 30,
    },
}

SECRET_FIELDS = {"ntu_passwords", "fb_page_token", "google_client_secret", "google_refresh_token", "youtube_api_key"}


# ---------------------------------------------------------------------------
# encryption
# ---------------------------------------------------------------------------

def _fernet() -> Fernet:
    return Fernet(config.ENCRYPTION_KEY.encode())


def encrypt(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode()).decode()
    except (InvalidToken, ValueError):
        return ""


def get_secret(name: str, key: str | None = None) -> str:
    stored = db.get_json(SECRETS_KEY, {})
    value = stored.get(name)
    if key is not None:
        value = (value or {}).get(key) if isinstance(value, dict) else None
    return decrypt(value) if isinstance(value, str) and value else ""


def set_secret(name: str, value: str | None, key: str | None = None) -> None:
    stored = db.get_json(SECRETS_KEY, {})
    if key is None:
        if value:
            stored[name] = encrypt(value)
        else:
            stored.pop(name, None)
    else:
        bucket = stored.get(name) if isinstance(stored.get(name), dict) else {}
        if value:
            bucket[key] = encrypt(value)
        else:
            bucket.pop(key, None)
        stored[name] = bucket
    db.set_json(SECRETS_KEY, stored)


def secret_presence() -> dict:
    stored = db.get_json(SECRETS_KEY, {})
    ntu = stored.get("ntu_passwords") if isinstance(stored.get("ntu_passwords"), dict) else {}
    return {
        "ntu_passwords": {label: True for label, token in ntu.items() if token},
        "fb_page_token": bool(stored.get("fb_page_token")),
        "google_client_secret": bool(stored.get("google_client_secret")),
        "google_connected": bool(stored.get("google_refresh_token")),
        "youtube_api_key": bool(stored.get("youtube_api_key")),
    }


# ---------------------------------------------------------------------------
# config load / save
# ---------------------------------------------------------------------------

def _merge(default, value):
    if isinstance(default, dict) and isinstance(value, dict):
        merged = {}
        for key, default_value in default.items():
            merged[key] = _merge(default_value, value[key]) if key in value else copy.deepcopy(default_value)
        return merged
    return copy.deepcopy(value)


def _seed_from_legacy() -> dict:
    """First run: carry over values from the old single-team deployment."""
    cfg = copy.deepcopy(DEFAULT_CONFIG)
    keywords = [k.strip() for k in os.getenv("SCRAPER_TARGET_KEYWORDS", "").split(",") if k.strip()]
    excludes = [k.strip() for k in os.getenv("SCRAPER_EXCLUDE_KEYWORDS", "").split(",") if k.strip()]
    cfg["venue"]["team_keywords"] = keywords
    cfg["venue"]["exclude_keywords"] = excludes
    for account, name in zip(cfg["lottery"]["accounts"], keywords):
        account["display_name"] = name
    footer = db.get_json("footer_data", None)
    if isinstance(footer, dict):
        cfg["contacts"].update({
            "captain_name": footer.get("captainText", ""),
            "captain_link": footer.get("captainLink", "") if footer.get("captainLink") != "#" else "",
            "vice_name": footer.get("viceText", ""),
            "vice_link": footer.get("viceLink", "") if footer.get("viceLink") != "#" else "",
            "ig_text": footer.get("igText", ""),
            "ig_link": footer.get("igLink", "") if footer.get("igLink") != "#" else "",
        })
    legacy_name = os.getenv("VBT_TEAM_NAME", "").strip()
    if legacy_name:
        cfg["team"]["name"] = legacy_name
    return cfg


def get_config() -> dict:
    cached = _cache["value"]
    if cached is not None:
        return cached
    with _lock:
        stored = db.get_json(CONFIG_KEY, None)
        if stored is None:
            stored = _seed_from_legacy()
            db.set_json(CONFIG_KEY, stored)
        value = _merge(DEFAULT_CONFIG, stored)
        _cache["value"] = value
        return value


def invalidate_cache():
    _cache["value"] = None


def _clean_str(value, limit=300):
    return str(value or "").strip()[:limit]


def _clean_int(value, default, low, high):
    try:
        number = int(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def _clean_list(values, limit=40):
    if isinstance(values, str):
        values = re.split(r"[,\n，]", values)
    return [_clean_str(v, 100) for v in (values or []) if _clean_str(v, 100)][:limit]


def _clean_url(value):
    text = _clean_str(value, 500)
    if text and not re.match(r"^https?://", text):
        text = "https://" + text.lstrip("/")
    return text


def validate(payload: dict) -> dict:
    """Return a sanitized full config built from user input (unknown keys dropped)."""
    current = get_config()
    cfg = _merge(DEFAULT_CONFIG, _merge(current, payload or {}))

    team = cfg["team"]
    team["name"] = _clean_str(team["name"], 60) or DEFAULT_CONFIG["team"]["name"]
    team["short_name"] = _clean_str(team["short_name"], 30) or team["name"]
    team["sport"] = _clean_str(team["sport"], 20)
    color = _clean_str(team["accent_color"], 7)
    team["accent_color"] = color if re.match(r"^#[0-9a-fA-F]{6}$", color) else DEFAULT_CONFIG["team"]["accent_color"]
    team["copyright"] = _clean_str(team["copyright"], 200)

    contacts = cfg["contacts"]
    for key in ("captain_name", "vice_name", "ig_text", "fb_group_name"):
        contacts[key] = _clean_str(contacts[key], 80)
    for key in ("captain_link", "vice_link", "ig_link", "fb_group_url"):
        contacts[key] = _clean_url(contacts[key])

    venue = cfg["venue"]
    venue["category_k"] = re.sub(r"\D", "", _clean_str(venue["category_k"], 6)) or "89"
    venues = []
    for item in venue.get("venues") or []:
        sn = re.sub(r"\D", "", _clean_str((item or {}).get("sn"), 6))
        name = _clean_str((item or {}).get("name"), 40)
        if sn and name and all(v["name"] != name for v in venues):
            venues.append({"sn": sn, "name": name})
    venue["venues"] = venues or copy.deepcopy(DEFAULT_CONFIG["venue"]["venues"])
    names = [v["name"] for v in venue["venues"]]
    venue["lottery_courts"] = [c for c in _clean_list(venue["lottery_courts"]) if c in names] or names[:4]
    slots = []
    for index, item in enumerate(venue.get("slots") or []):
        start = _clean_int((item or {}).get("start_hour"), -1, 0, 23)
        end = _clean_int((item or {}).get("end_hour"), -1, 1, 24)
        if start < 0 or end <= start:
            continue
        slots.append({"key": f"slot{index + 1}", "label": f"{start:02d}:00-{end:02d}:00",
                      "start_hour": start, "end_hour": end})
    slots.sort(key=lambda s: s["start_hour"])
    for index, slot in enumerate(slots):
        slot["key"] = f"slot{index + 1}"
    venue["slots"] = slots[:6] or copy.deepcopy(DEFAULT_CONFIG["venue"]["slots"])
    venue["team_keywords"] = _clean_list(venue["team_keywords"])
    venue["exclude_keywords"] = _clean_list(venue["exclude_keywords"])
    venue["ignore_reservation"] = bool(venue["ignore_reservation"])

    lottery = cfg["lottery"]
    accounts = []
    for index, item in enumerate((lottery.get("accounts") or [])[:20]):
        item = item or {}
        label = _clean_str(item.get("label"), 12) or chr(ord("A") + index)
        if any(a["label"] == label for a in accounts):
            label = f"{label}{index + 1}"
        accounts.append({
            "label": label,
            "display_name": _clean_str(item.get("display_name"), 60),
            "username": _clean_str(item.get("username"), 60),
        })
    lottery["accounts"] = accounts or copy.deepcopy(DEFAULT_CONFIG["lottery"]["accounts"])
    lottery["tickets_per_account"] = _clean_int(lottery["tickets_per_account"], 10, 1, 50)
    lottery["max_tickets_per_pool"] = _clean_int(lottery["max_tickets_per_pool"], 5, 1, 10)
    lottery["practice_weekdays"] = sorted({_clean_int(d, -1, 0, 6) for d in lottery["practice_weekdays"] or []} - {-1})
    lottery["half_life_months"] = _clean_int(lottery["half_life_months"], 12, 1, 60)
    try:
        lottery["late_slot_weight"] = max(0.1, min(5.0, float(lottery["late_slot_weight"])))
    except (TypeError, ValueError):
        lottery["late_slot_weight"] = 1.3

    auto = cfg["automation"]
    for key in ("auto_pull_enabled", "submit_reminder_enabled", "fb_auto_post_enabled"):
        auto[key] = bool(auto[key])
    auto["auto_pull_day"] = _clean_int(auto["auto_pull_day"], 20, 1, 28)
    auto["auto_pull_hour"] = _clean_int(auto["auto_pull_hour"], 10, 0, 23)
    auto["auto_pull_minute"] = _clean_int(auto["auto_pull_minute"], 5, 0, 59)
    auto["auto_pull_month"] = auto["auto_pull_month"] if auto["auto_pull_month"] in {"current", "next"} else "next"
    auto["submit_day"] = _clean_int(auto["submit_day"], 15, 1, 28)
    auto["submit_hour"] = _clean_int(auto["submit_hour"], 9, 0, 23)
    auto["fb_post_day"] = _clean_int(auto["fb_post_day"], 20, 1, 28)
    auto["fb_post_hour"] = _clean_int(auto["fb_post_hour"], 12, 0, 23)

    fb = cfg["facebook"]
    fb["page_id"] = re.sub(r"[^0-9A-Za-z_.]", "", _clean_str(fb["page_id"], 60))
    fb["post_template"] = _clean_str(fb["post_template"], 3000) or DEFAULT_CONFIG["facebook"]["post_template"]
    fb["site_url"] = _clean_url(fb["site_url"])

    google = cfg["google"]
    client_id = _clean_str(google["client_id"], 200)
    google["client_id"] = client_id if re.match(r"^[\w.-]+\.apps\.googleusercontent\.com$", client_id) else ""
    google["drive_enabled"] = bool(google["drive_enabled"])
    google["photo_storage"] = google["photo_storage"] if google.get("photo_storage") in {"server", "drive"} else "server"
    google["drive_folder_name"] = _clean_str(google["drive_folder_name"], 80)
    google["youtube_sync_enabled"] = bool(google["youtube_sync_enabled"])
    playlists = []
    for item in (google.get("youtube_playlists") or [])[:20]:
        playlist_id = parse_playlist_id((item or {}).get("playlist_id"))
        if playlist_id and all(p["playlist_id"] != playlist_id for p in playlists):
            playlists.append({"playlist_id": playlist_id,
                              "section_title": _clean_str((item or {}).get("section_title"), 60) or "YouTube"})
    google["youtube_playlists"] = playlists

    posts = cfg["posts"]
    posts["practice_post_enabled"] = bool(posts["practice_post_enabled"])
    posts["practice_post_lead_minutes"] = _clean_int(posts["practice_post_lead_minutes"], 360, 0, 1440)
    posts["practice_post_skip_no_court"] = bool(posts["practice_post_skip_no_court"])
    posts["default_visibility"] = posts["default_visibility"] if posts["default_visibility"] in {"members", "public"} else "members"
    start = str(posts.get("semester_start") or "").strip()
    posts["semester_start"] = start if re.fullmatch(r"\d{4}-\d{2}-\d{2}", start) else ""

    sec = cfg["security"]
    sec["registration_open"] = bool(sec["registration_open"])
    sec["session_days"] = _clean_int(sec["session_days"], 30, 1, 180)
    return cfg


def find_problem(payload: dict):
    """What the captain typed that can't be kept: (tab, message), or None. validate() would drop it without a word."""
    payload = payload or {}
    hours = []
    for index, item in enumerate((payload.get("venue") or {}).get("slots") or []):
        name = ["前半", "後半"][index] if index < 2 else f"第 {index + 1} 段"
        start = _clean_int((item or {}).get("start_hour"), -1, -1, 99)
        end = _clean_int((item or {}).get("end_hour"), -1, -1, 99)
        if not (0 <= start <= 23 and 1 <= end <= 24):
            return "venue", f"練球時段「{name}」的時間要在 0 到 24 點之間。"
        if end <= start:
            return "venue", f"練球時段「{name}」的結束時間要比開始晚。"
        if any(start < other_end and other_start < end for other_start, other_end in hours):
            return "venue", f"練球時段「{name}」和別的時段重疊了。"
        hours.append((start, end))
    names = []
    for item in (payload.get("venue") or {}).get("venues") or []:
        sn, name = _clean_str((item or {}).get("sn"), 6), _clean_str((item or {}).get("name"), 40)
        if bool(sn) != bool(name) or (sn and not sn.isdigit()):
            return "venue", f"場地「{name or sn}」要有數字代碼和名稱。"
        if name and name in names:
            return "venue", f"有兩個場地都叫「{name}」。"
        names.append(name)
    google = payload.get("google") or {}
    client_id = _clean_str(google.get("client_id"), 200)
    if client_id and not re.match(r"^[\w.-]+\.apps\.googleusercontent\.com$", client_id):
        return "google", "Google 的 Client ID 結尾應該是 .apps.googleusercontent.com，請再複製一次。"
    for item in google.get("youtube_playlists") or []:
        text = _clean_str((item or {}).get("playlist_id"), 300)
        if text and not parse_playlist_id(text):
            return "google", "有一個 YouTube 播放清單的連結不對，網址裡要有 list=。"
    return None


def parse_playlist_id(value) -> str:
    """Accept a bare playlist id or any YouTube URL with ?list=..."""
    text = _clean_str(value, 300)
    match = re.search(r"[?&]list=([A-Za-z0-9_-]{10,64})", text)
    if match:
        return match.group(1)
    return text if re.fullmatch(r"[A-Za-z0-9_-]{10,64}", text) else ""


def save_config(payload: dict) -> dict:
    cfg = validate(payload)
    db.set_json(CONFIG_KEY, cfg)
    invalidate_cache()
    return get_config()


# convenience accessors -------------------------------------------------------

def lottery_courts() -> list[str]:
    return list(get_config()["venue"]["lottery_courts"])


def slot_defs() -> list[dict]:
    return [dict(slot) for slot in get_config()["venue"]["slots"]]


def slot_labels() -> dict:
    return {slot["key"]: slot["label"] for slot in slot_defs()}


def account_labels() -> list[str]:
    return [a["label"] for a in get_config()["lottery"]["accounts"]]


def public_config() -> dict:
    """Subset safe to expose to anyone (rendered into the page)."""
    cfg = get_config()
    return {
        "team": cfg["team"],
        "contacts": cfg["contacts"],
        "venue": {
            "venues": cfg["venue"]["venues"],
            "lottery_courts": cfg["venue"]["lottery_courts"],
            "slots": cfg["venue"]["slots"],
            "category_k": cfg["venue"]["category_k"],
        },
        "lottery": {
            "accounts": [{"label": a["label"]} for a in cfg["lottery"]["accounts"]],
            "tickets_per_account": cfg["lottery"]["tickets_per_account"],
            "max_tickets_per_pool": cfg["lottery"]["max_tickets_per_pool"],
            "practice_weekdays": cfg["lottery"]["practice_weekdays"],
            "late_slot_weight": cfg["lottery"]["late_slot_weight"],
        },
        "security": {"registration_open": cfg["security"]["registration_open"]},
        "posts": {"default_visibility": cfg["posts"]["default_visibility"]},
    }

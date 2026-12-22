"""Team content: announcements, footer, videos & notes, team resources,
training menu and practice plan."""
from __future__ import annotations

import json
from datetime import datetime
from urllib.parse import parse_qs, urlparse
from uuid import uuid4

from flask import Blueprint, jsonify, request

from .. import db
from ..security import captain_required, current_user, current_username, is_captain, login_required
from ..menu_import import load_rows_from_bytes, serialize_payload as serialize_imported_menu_payload

bp = Blueprint("content", __name__)


def dumps_json(value):
    return json.dumps(value, ensure_ascii=False)


def parse_json_array(value):
    if isinstance(value, list):
        return value
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
            return parsed if isinstance(parsed, list) else []
        except json.JSONDecodeError:
            return []
    return []


VIDEO_IMPROVEMENT_GOALS_KEY = "video_improvement_goals"


def get_video_improvement_goals_payload():
    payload = db.get_json(VIDEO_IMPROVEMENT_GOALS_KEY, {"users": {}})
    users = payload.get("users")
    if not isinstance(users, dict):
        users = {}
    normalized = {}
    for username, values in users.items():
        if not str(username or "").strip():
            continue
        values = values or {}
        normalized[str(username).strip()] = {
            "receive": str(values.get("receive") or "").strip(),
            "set": str(values.get("set") or "").strip(),
            "spike": str(values.get("spike") or "").strip(),
            "serve": str(values.get("serve") or "").strip(),
            "other": str(values.get("other") or "").strip(),
            "updated_at": str(values.get("updated_at") or "").strip(),
        }
    return {"users": normalized}


def save_video_improvement_goals_payload(payload):
    db.set_json(VIDEO_IMPROVEMENT_GOALS_KEY, payload)


def parse_youtube_resource(url):
    raw_url = str(url or "").strip()
    if not raw_url:
        return None
    if "://" not in raw_url and raw_url.startswith(("www.youtube.com", "youtube.com", "m.youtube.com", "youtu.be")):
        raw_url = f"https://{raw_url}"

    try:
        parsed = urlparse(raw_url)
    except ValueError:
        return None

    host = (parsed.netloc or "").lower()
    path = parsed.path or ""
    query = parse_qs(parsed.query or "")
    is_youtube_host = (
        host.endswith("youtube.com")
        or host.endswith("youtu.be")
        or host.endswith("youtube-nocookie.com")
    )
    if not is_youtube_host:
        return None

    playlist_id = (query.get("list") or [""])[0].strip()
    video_id = ""
    if host.endswith("youtu.be"):
        video_id = path.strip("/").split("/")[0].strip()
    elif "/embed/" in path:
        video_id = path.split("/embed/", 1)[1].split("/", 1)[0].strip()
    elif path.startswith(("/shorts/", "/live/")):
        video_id = path.split("/")[2].strip()
    else:
        video_id = (query.get("v") or [""])[0].strip()

    valid_video_id = video_id if len(video_id) == 11 else ""
    valid_playlist_id = playlist_id if playlist_id else ""
    if not valid_video_id and not valid_playlist_id:
        return None

    return {
        "kind": "playlist" if valid_playlist_id else "video",
        "url": raw_url,
        "video_id": valid_video_id,
        "playlist_id": valid_playlist_id,
    }


TEAM_RESOURCES_KEY = "team_resources"
TEAM_RESOURCE_VISIBILITIES = {"captain", "all"}
VIDEO_SECTION_ORDER_KEY = "video_section_order"
VIDEO_ITEM_ORDER_KEY = "video_item_order"


def default_team_resources_payload():
    return {"sections": []}


def get_team_resources_payload():
    payload = db.get_json(TEAM_RESOURCES_KEY, default_team_resources_payload())
    if not isinstance(payload, dict):
        return default_team_resources_payload()

    normalized_sections = []
    for section in payload.get("sections", []):
        if not isinstance(section, dict):
            continue
        section_id = str(section.get("id") or uuid4())
        visibility = str(section.get("visibility") or "captain").strip().lower()
        if visibility not in TEAM_RESOURCE_VISIBILITIES:
            visibility = "captain"
        notes = section.get("notes")
        resources = section.get("resources")
        normalized_sections.append(
            {
                "id": section_id,
                "title": str(section.get("title") or "").strip(),
                "visibility": visibility,
                "created_at": section.get("created_at") or datetime.now().isoformat(timespec="seconds"),
                "notes": notes if isinstance(notes, list) else [],
                "resources": [
                    {
                        "id": str(item.get("id") or uuid4()),
                        "title": str(item.get("title") or "").strip(),
                        "url": str(item.get("url") or "").strip(),
                        "created_at": item.get("created_at") or datetime.now().isoformat(timespec="seconds"),
                    }
                    for item in (resources if isinstance(resources, list) else [])
                    if isinstance(item, dict) and str(item.get("url") or "").strip()
                ],
            }
        )

    return {"sections": normalized_sections}


def save_team_resources_payload(payload):
    db.set_json(TEAM_RESOURCES_KEY, payload)


def is_allowed_team_resource_url(url):
    """Any https link with a real host name (never javascript:, http: or a bare word)."""
    try:
        parsed = urlparse(str(url or "").strip())
    except ValueError:
        return False
    return parsed.scheme == "https" and "." in (parsed.hostname or "")


def filter_team_sections_by_role(sections, role):
    normalized_role = str(role or "").strip().lower()
    if normalized_role == "captain":
        return sections
    return [section for section in sections if section.get("visibility") == "all"]


def get_video_section_order():
    order = db.get_json(VIDEO_SECTION_ORDER_KEY, [])
    return [int(item) for item in order if str(item).isdigit()] if isinstance(order, list) else []


def save_video_section_order(order):
    normalized = [int(item) for item in order if str(item).isdigit()]
    db.set_json(VIDEO_SECTION_ORDER_KEY, normalized)


def get_video_item_order_map():
    payload = db.get_json(VIDEO_ITEM_ORDER_KEY, {})
    if not isinstance(payload, dict):
        return {}

    normalized = {}
    for section_id, order in payload.items():
        if not isinstance(order, list):
            continue
        normalized[str(section_id)] = [int(item) for item in order if str(item).isdigit()]
    return normalized


def save_video_item_order_map(order_map):
    normalized = {}
    for section_id, order in (order_map or {}).items():
        if not isinstance(order, list):
            continue
        normalized[str(section_id)] = [int(item) for item in order if str(item).isdigit()]
    db.set_json(VIDEO_ITEM_ORDER_KEY, normalized)


def sort_items_by_saved_order(items, order, get_id=lambda item: item.get("id")):
    order_map = {str(item_id): index for index, item_id in enumerate(order or [])}
    ordered_items = []
    remaining_items = []
    for item in items:
        item_id = str(get_id(item))
        if item_id in order_map:
            ordered_items.append(item)
        else:
            remaining_items.append(item)
    ordered_items.sort(key=lambda item: order_map.get(str(get_id(item)), 0))
    return ordered_items + remaining_items


def sort_sections_by_saved_order(sections, order):
    return sort_items_by_saved_order(sections, order, lambda section: section.get("id"))

MENU_COMPLEXITY_DEFAULTS = ["basic", "standard"]
MENU_DIFFICULTY_DEFAULTS = ["beginner", "advanced"]
MENU_COMPLEXITY_ORDER = {"basic": 0, "standard": 1}
MENU_FATIGUE_ORDER = {"low": 0, "medium": 1, "high": 2}
MENU_DIFFICULTY_ORDER = {"beginner": 0, "intermediate": 1, "advanced": 2}

def split_menu_values(value):
    if value is None:
        return []
    normalized = str(value).replace(",", ",").replace(";", ",")
    return [item.strip() for item in normalized.split(",") if item.strip()]


def normalize_menu_value_list(values, defaults=None):
    cleaned = [str(item).strip() for item in (values or []) if str(item).strip()]
    return cleaned if cleaned else list(defaults or [])


def build_menu_filters(rows):
    focuses = sorted({item for row in rows for item in row["focuses"]})
    complexities = sorted(
        {item for row in rows for item in row["complexities"]},
        key=lambda item: (MENU_COMPLEXITY_ORDER.get(item, 99), item),
    )
    fatigue_levels = sorted(
        {item for row in rows for item in row["fatigue_levels"]},
        key=lambda item: (MENU_FATIGUE_ORDER.get(item, 99), item),
    )
    difficulty_levels = sorted(
        {item for row in rows for item in row["difficulty_levels"]},
        key=lambda item: (MENU_DIFFICULTY_ORDER.get(item, 99), item),
    )
    return {
        "focuses": focuses,
        "people_counts": sorted({row["people_count"] for row in rows if row["people_count"]}),
        "court_modes": sorted({item for row in rows for item in row["court_modes"]}),
        "complexities": complexities,
        "fatigue_levels": fatigue_levels,
        "difficulty_levels": difficulty_levels,
    }


def serialize_menu_values(values):
    return json.dumps([item for item in (values or []) if str(item).strip()], ensure_ascii=False)


def deserialize_menu_values(value):
    parsed = parse_json_array(value)
    if parsed or str(value or "").strip().startswith("["):  # "[]" is an empty list, not a tag called "[]"
        return [str(item).strip() for item in parsed if str(item).strip()]
    return split_menu_values(value)


def menu_court_rank(court_modes):
    values = set(court_modes or [])
    if "half" in values and "full" not in values:
        return 0
    if "half" in values and "full" in values:
        return 1
    if "full" in values:
        return 2
    return 3


def menu_difficulty_rank(difficulties):
    ranks = [MENU_DIFFICULTY_ORDER[item] for item in (difficulties or []) if item in MENU_DIFFICULTY_ORDER]
    return min(ranks) if ranks else 99


def normalize_menu_row_payload(payload, existing_id=None):
    payload = payload or {}
    name = str(payload.get("name") or "").strip()
    if not name:
        raise ValueError("name is required")

    try:
        people_count = int(payload.get("people_count") or 0)
    except (TypeError, ValueError):
        people_count = 0

    return {
        "id": existing_id,
        "name": name,
        "focuses": split_menu_values(payload.get("focuses")) if isinstance(payload.get("focuses"), str) else [str(item).strip() for item in (payload.get("focuses") or []) if str(item).strip()],
        "people_count": max(0, people_count),
        "court_modes": split_menu_values(payload.get("court_modes")) if isinstance(payload.get("court_modes"), str) else [str(item).strip() for item in (payload.get("court_modes") or []) if str(item).strip()],
        "complexities": normalize_menu_value_list(
            split_menu_values(payload.get("complexities")) if isinstance(payload.get("complexities"), str) else [str(item).strip() for item in (payload.get("complexities") or []) if str(item).strip()],
            MENU_COMPLEXITY_DEFAULTS,
        ),
        "fatigue_levels": split_menu_values(payload.get("fatigue_levels")) if isinstance(payload.get("fatigue_levels"), str) else [str(item).strip() for item in (payload.get("fatigue_levels") or []) if str(item).strip()],
        "difficulty_levels": normalize_menu_value_list(
            split_menu_values(payload.get("difficulty_levels")) if isinstance(payload.get("difficulty_levels"), str) else [str(item).strip() for item in (payload.get("difficulty_levels") or []) if str(item).strip()],
            MENU_DIFFICULTY_DEFAULTS,
        ),
    }


def sort_menu_rows(rows):
    return sorted(
        rows,
        key=lambda row: (
            menu_court_rank(row.get("court_modes")),
            row.get("people_count") or 999,
            menu_difficulty_rank(row.get("difficulty_levels")),
            row.get("name", ""),
        ),
    )


def init_menu_drills_table():
    existing_rows = db.select("menu_drills", columns="id, complexities, difficulty_levels")
    if existing_rows:
        for row in existing_rows:
            row_id = row["id"]
            complexities = row.get("complexities")
            difficulty_levels = row.get("difficulty_levels")
            normalized_complexities = normalize_menu_value_list(deserialize_menu_values(complexities), MENU_COMPLEXITY_DEFAULTS)
            normalized_difficulties = normalize_menu_value_list(deserialize_menu_values(difficulty_levels), MENU_DIFFICULTY_DEFAULTS)
            db.update(
                "menu_drills",
                {
                    "complexities": serialize_menu_values(normalized_complexities),
                    "difficulty_levels": serialize_menu_values(normalized_difficulties),
                    "updated_at": datetime.now().isoformat(),
                },
                [("eq", "id", row_id)],
            )


def fetch_menu_rows_from_db():
    records = db.select(
        "menu_drills",
        columns="id, name, focuses, people_count, court_modes, complexities, fatigue_levels, difficulty_levels",
    )
    rows = []
    for row in records:
        rows.append(
            {
                "id": row["id"],
                "name": row["name"],
                "focuses": deserialize_menu_values(row["focuses"]),
                "people_count": row["people_count"],
                "court_modes": deserialize_menu_values(row["court_modes"]),
                "complexities": normalize_menu_value_list(deserialize_menu_values(row["complexities"]), MENU_COMPLEXITY_DEFAULTS),
                "fatigue_levels": deserialize_menu_values(row["fatigue_levels"]),
                "difficulty_levels": normalize_menu_value_list(deserialize_menu_values(row["difficulty_levels"]), MENU_DIFFICULTY_DEFAULTS),
            }
        )
    return sort_menu_rows(rows)


@bp.route('/api/announcements', methods=['GET', 'POST'])
def handle_announcements():
    if request.method != "GET" and not is_captain():
        return jsonify({"error": "只有隊長可以進行這個操作。"}), 403
    if request.method == 'GET':
        default_content = "(Edit announcements here)"
        content = db.get_json("announcements", default_content)
        return jsonify({"content": content})

    if request.method == 'POST':
        data = request.get_json()
        new_content = data.get('content', '')
        db.set_json("announcements", new_content)
        return jsonify({"message": "Saved successfully"}), 200

@bp.route("/api/footer", methods=["GET", "POST"])
def handle_footer():
    """Legacy footer API, now backed by the team settings' contact section."""
    from ..team_config import get_config, save_config

    if request.method == "POST":
        if not is_captain():
            return jsonify({"error": "只有隊長可以進行這個操作。"}), 403
        data = request.get_json() or {}
        save_config({"contacts": {
            "captain_name": data.get("captainText", ""), "captain_link": data.get("captainLink", ""),
            "vice_name": data.get("viceText", ""), "vice_link": data.get("viceLink", ""),
            "ig_text": data.get("igText", ""), "ig_link": data.get("igLink", ""),
        }})
        return jsonify({"status": "success"})
    contacts = get_config()["contacts"]
    return jsonify({
        "captainText": contacts["captain_name"], "captainLink": contacts["captain_link"] or "#",
        "viceText": contacts["vice_name"], "viceLink": contacts["vice_link"] or "#",
        "igText": contacts["ig_text"], "igLink": contacts["ig_link"] or "#",
        "fbText": contacts["fb_group_name"], "fbLink": contacts["fb_group_url"] or "",
    })


def ensure_default_video_section():
    row = db.select_one("video_sections", columns="id", filters=[("eq", "title", "Imported Videos")])
    if row:
        return row["id"]
    inserted = db.insert("video_sections", {"title": "Imported Videos", "notes_content": "[]"})
    return inserted[0]["id"]


def migrate_unsectioned_videos():
    unassigned = db.select("videos", columns="id", filters=[("is", "section_id", "null")])
    if not unassigned:
        return
    default_section_id = ensure_default_video_section()
    for row in unassigned:
        db.update("videos", {"section_id": default_section_id}, [("eq", "id", row["id"])])


@bp.route("/api/video_sections", methods=["GET", "POST"])
@login_required
def video_sections_api():
    if request.method == "POST":
        data = request.json or {}
        title = (data.get("title") or "").strip()
        if not title:
            return jsonify({"error": "還沒有填名稱。"}), 400
        inserted = db.insert("video_sections", {"title": title, "notes_content": "[]"})
        section_id = inserted[0]["id"]
        return jsonify({"status": "success", "id": section_id, "title": title})

    migrate_unsectioned_videos()
    saved_order = get_video_section_order()
    saved_video_item_orders = get_video_item_order_map()
    sections_rows = db.select("video_sections", columns="id, title, notes_content, created_at", order_by="created_at", desc=True)
    videos_rows = db.select("videos", columns="id, url, title, section_id", order_by="id", desc=True)
    sections = []
    section_map = {}
    for row in sections_rows:
        section_id = row["id"]
        notes_content = row.get("notes_content")
        try:
            notes = json.loads(notes_content or "[]")
        except json.JSONDecodeError:
            notes = []
        section = {
            "id": section_id,
            "title": row["title"],
            "notes": notes if isinstance(notes, list) else [],
            "created_at": row.get("created_at"),
            "videos": [],
        }
        section_map[section_id] = section
        sections.append(section)

    for row in videos_rows:
        section_id = row.get("section_id")
        if section_id in section_map and row.get("url"):
            section_map[section_id]["videos"].append(
                {"id": row["id"], "url": row["url"], "title": row.get("title") or ""}
            )

    for section in sections:
        section["videos"] = sort_items_by_saved_order(
            section.get("videos", []),
            saved_video_item_orders.get(str(section.get("id")), []),
        )

    return jsonify(sort_sections_by_saved_order(sections, saved_order))


@bp.route("/api/video_sections/<int:section_id>", methods=["PUT", "DELETE"])
@login_required
def update_or_delete_video_section(section_id):
    if request.method == "PUT":
        data = request.json or {}
        title = (data.get("title") or "").strip()
        if not title:
            return jsonify({"error": "還沒有填名稱。"}), 400
        updated = db.update("video_sections", {"title": title}, [("eq", "id", section_id)])
        return jsonify({"status": "success", "updated": bool(updated)})

    deleted_videos = db.delete("videos", [("eq", "section_id", section_id)])
    deleted_sections = db.delete("video_sections", [("eq", "id", section_id)])
    deleted = bool(deleted_videos or deleted_sections)
    return jsonify({"status": "success", "deleted": deleted})


@bp.route("/api/video_sections/<int:section_id>/notes", methods=["POST"])
@login_required
def save_video_section_notes(section_id):
    data = request.json or {}
    notes = data.get("notes", [])
    if not isinstance(notes, list):
        return jsonify({"error": "筆記格式不對，重新整理再試一次。"}), 400

    updated = db.update(
        "video_sections",
        {"notes_content": dumps_json(notes)},
        [("eq", "id", section_id)],
    )
    return jsonify({"status": "success", "updated": bool(updated)})


@bp.route("/add_video", methods=["POST"])
@login_required
def add_video_api():
    data = request.json or {}
    video_url = (data.get("url") or "").strip()
    video_title = (data.get("title") or "").strip()
    section_id = data.get("section_id")
    youtube_resource = parse_youtube_resource(video_url)
    if not youtube_resource or not section_id:
        return jsonify({"status": "error", "error": "請貼 YouTube 影片或播放清單的連結，並選一個分類。"}), 400

    db.insert("videos", {"url": youtube_resource["url"], "title": video_title, "section_id": section_id})
    return jsonify({"status": "success", "kind": youtube_resource["kind"]})


@bp.route("/api/videos/<int:video_id>", methods=["PUT"])
@login_required
def edit_video(video_id):
    data = request.json or {}
    youtube_resource = parse_youtube_resource(str(data.get("url") or "").strip())
    section = db.select_one("video_sections", "id", [("eq", "id", data.get("section_id"))])
    if not youtube_resource or not section:
        return jsonify({"error": "請貼 YouTube 影片或播放清單的連結，並選一個分類。"}), 400
    updated = db.update("videos", {"url": youtube_resource["url"], "title": str(data.get("title") or "").strip()[:120],
                                   "section_id": section["id"]}, [("eq", "id", video_id)])
    if not updated:
        return jsonify({"error": "找不到這部影片，可能已經刪除了。"}), 404
    return jsonify({"status": "success"})


@bp.route("/delete_video", methods=["POST"])
@login_required
def delete_video():
    data = request.json or {}
    video_id = data.get("id")
    if not video_id:
        return jsonify({"status": "error"}), 400

    db.delete("videos", [("eq", "id", video_id)])
    return jsonify({"status": "success"})


@bp.route("/api/team_resources", methods=["GET"])
@login_required
def get_team_resources():
    role = "captain" if is_captain() else "member"
    payload = get_team_resources_payload()
    sections = filter_team_sections_by_role(payload.get("sections", []), role)
    return jsonify(sections)


@bp.route("/api/video_sections/reorder", methods=["POST"])
@login_required
def reorder_video_sections():
    data = request.json or {}
    order = data.get("order", [])
    if not isinstance(order, list):
        return jsonify({"error": "順序格式不對，重新整理再試一次。"}), 400
    save_video_section_order(order)
    return jsonify({"status": "success"})


@bp.route("/api/video_sections/<int:section_id>/videos/reorder", methods=["POST"])
@login_required
def reorder_video_items(section_id):
    data = request.json or {}
    order = data.get("order", [])
    if not isinstance(order, list):
        return jsonify({"error": "順序格式不對，重新整理再試一次。"}), 400

    valid_video_rows = db.select("videos", columns="id", filters=[("eq", "section_id", section_id)])
    valid_video_ids = {int(row["id"]) for row in valid_video_rows if str(row.get("id", "")).isdigit()}
    normalized_order = [int(item) for item in order if str(item).isdigit() and int(item) in valid_video_ids]

    order_map = get_video_item_order_map()
    order_map[str(section_id)] = normalized_order
    save_video_item_order_map(order_map)
    return jsonify({"status": "success"})


@bp.route("/api/video_improvement_goals", methods=["GET", "POST"])
@login_required
def video_improvement_goals_api():
    payload = get_video_improvement_goals_payload()

    if request.method == "GET":
        viewer_username = current_username()
        viewer_role = "captain" if is_captain() else "member"
        requested_username = (request.args.get("username") or viewer_username).strip()
        if not requested_username:
            return jsonify({"error": "沒有指定帳號。"}), 400
        if viewer_role != "captain":
            requested_username = viewer_username
        values = payload["users"].get(
            requested_username,
            {"receive": "", "set": "", "spike": "", "serve": "", "other": "", "updated_at": ""},
        )
        return jsonify(
            {
                "username": requested_username,
                "goals": values,
            }
        )

    data = request.json or {}
    username = (data.get("username") or "").strip() or current_username()
    if username != current_username() and not is_captain():
        return jsonify({"error": "只能編輯自己的筆記。"}), 403

    payload["users"][username] = {
        "receive": str(data.get("receive") or "").strip(),
        "set": str(data.get("set") or "").strip(),
        "spike": str(data.get("spike") or "").strip(),
        "serve": str(data.get("serve") or "").strip(),
        "other": str(data.get("other") or "").strip(),
        "updated_at": datetime.now().isoformat(timespec="seconds"),
    }
    save_video_improvement_goals_payload(payload)
    return jsonify({"status": "success", "username": username, "goals": payload["users"][username]})


@bp.route("/api/team_resources/sections", methods=["POST"])
@captain_required
def create_team_resource_section():
    data = request.json or {}
    title = (data.get("title") or "").strip()
    visibility = (data.get("visibility") or "captain").strip().lower()
    if not title:
        return jsonify({"error": "還沒有填名稱。"}), 400
    if visibility not in TEAM_RESOURCE_VISIBILITIES:
        return jsonify({"error": "沒有這種公開範圍。"}), 400

    payload = get_team_resources_payload()
    section = {
        "id": str(uuid4()),
        "title": title,
        "visibility": visibility,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "notes": [],
        "resources": [],
    }
    payload["sections"] = [section, *(payload.get("sections") or [])]
    save_team_resources_payload(payload)
    return jsonify({"status": "success", "section": section})


@bp.route("/api/team_resources/sections/<section_id>", methods=["PUT", "DELETE"])
@captain_required
def update_or_delete_team_resource_section(section_id):
    payload = get_team_resources_payload()
    if request.method == "PUT":
        data = request.json or {}
        title = (data.get("title") or "").strip()
        if not title:
            return jsonify({"error": "還沒有填名稱。"}), 400
        updated = False
        for section in payload.get("sections") or []:
            if section.get("id") == section_id:
                section["title"] = title
                if data.get("visibility") in TEAM_RESOURCE_VISIBILITIES:
                    section["visibility"] = data["visibility"]
                updated = True
                break
        if updated:
            save_team_resources_payload(payload)
        return jsonify({"status": "success", "updated": updated})

    sections = payload.get("sections") or []
    next_sections = [section for section in sections if section.get("id") != section_id]
    deleted = len(next_sections) != len(sections)
    payload["sections"] = next_sections
    save_team_resources_payload(payload)
    return jsonify({"status": "success", "deleted": deleted})


@bp.route("/api/team_resources/sections/<section_id>/notes", methods=["POST"])
@captain_required
def save_team_resource_notes(section_id):
    data = request.json or {}
    notes = data.get("notes", [])
    if not isinstance(notes, list):
        return jsonify({"error": "筆記格式不對，重新整理再試一次。"}), 400

    payload = get_team_resources_payload()
    updated = False
    for section in payload.get("sections", []):
        if section.get("id") == section_id:
            section["notes"] = notes
            updated = True
            break

    if updated:
        save_team_resources_payload(payload)
    return jsonify({"status": "success", "updated": updated})


@bp.route("/api/team_resources/items", methods=["POST"])
@captain_required
def add_team_resource_item():
    data = request.json or {}
    url = (data.get("url") or "").strip()
    title = (data.get("title") or "").strip()
    section_id = (data.get("section_id") or "").strip()
    if not section_id or not url:
        return jsonify({"error": "還沒有選分類或貼上連結。"}), 400
    if not is_allowed_team_resource_url(url):
        return jsonify({"error": "請貼 https:// 開頭的連結。"}), 400

    payload = get_team_resources_payload()
    created_item = None
    for section in payload.get("sections", []):
        if section.get("id") == section_id:
            created_item = {
                "id": str(uuid4()),
                "title": title,
                "url": url,
                "created_at": datetime.now().isoformat(timespec="seconds"),
            }
            section["resources"] = [created_item, *(section.get("resources") or [])]
            break

    if created_item is None:
        return jsonify({"error": "找不到這個分類，可能已經刪除了。"}), 404

    save_team_resources_payload(payload)
    return jsonify({"status": "success", "item": created_item})


@bp.route("/api/team_resources/items/<item_id>", methods=["PUT"])
@captain_required
def edit_team_resource_item(item_id):
    data = request.json or {}
    url = str(data.get("url") or "").strip()
    if not is_allowed_team_resource_url(url):
        return jsonify({"error": "請貼 https:// 開頭的連結。"}), 400
    payload = get_team_resources_payload()
    sections = payload.get("sections", [])
    home = next((s for s in sections if any(i.get("id") == item_id for i in s.get("resources") or [])), None)
    target = next((s for s in sections if s.get("id") == data.get("section_id")), None)
    if not home or not target:
        return jsonify({"error": "找不到這個連結或分類，可能已經刪除了。"}), 404
    item = next(i for i in home["resources"] if i.get("id") == item_id)
    item.update(url=url, title=str(data.get("title") or "").strip()[:120])
    if target is not home:
        home["resources"] = [i for i in home["resources"] if i.get("id") != item_id]
        target["resources"] = [item, *(target.get("resources") or [])]
    save_team_resources_payload(payload)
    return jsonify({"status": "success", "item": item})


@bp.route("/api/team_resources/items/<item_id>", methods=["DELETE"])
@captain_required
def delete_team_resource_item(item_id):
    payload = get_team_resources_payload()
    deleted = False
    for section in payload.get("sections", []):
        resources = section.get("resources") or []
        next_resources = [item for item in resources if item.get("id") != item_id]
        if len(next_resources) != len(resources):
            section["resources"] = next_resources
            deleted = True
            break

    if deleted:
        save_team_resources_payload(payload)
    return jsonify({"status": "success", "deleted": deleted})


@bp.route("/api/team_resources/reorder", methods=["POST"])
@captain_required
def reorder_team_resource_sections():
    data = request.json or {}
    order = data.get("order", [])
    if not isinstance(order, list):
        return jsonify({"error": "順序格式不對，重新整理再試一次。"}), 400

    payload = get_team_resources_payload()
    sections = payload.get("sections") or []
    section_map = {str(section.get("id")): section for section in sections}
    ordered_sections = [section_map[section_id] for section_id in order if str(section_id) in section_map]
    remaining_sections = [section for section in sections if str(section.get("id")) not in set(str(item) for item in order)]
    payload["sections"] = ordered_sections + remaining_sections
    save_team_resources_payload(payload)
    return jsonify({"status": "success"})


@bp.route("/api/menu_data", methods=["GET"])
@login_required
def get_menu_data():
    rows = fetch_menu_rows_from_db()
    return jsonify(
        {
            "count": len(rows),
            "filters": build_menu_filters(rows),
            "rows": rows,
        }
    )


@bp.route("/api/menu_data", methods=["POST"])
@captain_required
def create_menu_item():
    try:
        row = normalize_menu_row_payload(request.json or {})
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    inserted = db.insert(
        "menu_drills",
        {
            "name": row["name"],
            "focuses": serialize_menu_values(row["focuses"]),
            "people_count": row["people_count"],
            "court_modes": serialize_menu_values(row["court_modes"]),
            "complexities": serialize_menu_values(row["complexities"]),
            "fatigue_levels": serialize_menu_values(row["fatigue_levels"]),
            "difficulty_levels": serialize_menu_values(row["difficulty_levels"]),
            "updated_at": datetime.now().isoformat(),
        },
    )
    row["id"] = inserted[0]["id"]
    return jsonify({"status": "success", "item": row})


@bp.route("/api/menu_data/import", methods=["POST"])
@captain_required
def import_menu_data():
    uploaded_file = request.files.get("file")
    if not uploaded_file or not uploaded_file.filename:
        return jsonify({"error": "先選一個 CSV 檔。"}), 400

    replace_existing = str(request.form.get("replace", "")).strip().lower() in {"1", "true", "yes", "on"}

    try:
        rows = load_rows_from_bytes(uploaded_file.read())
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    if not rows:
        return jsonify({"error": "這個 CSV 裡沒有可以匯入的項目。"}), 400

    # The old library goes only after the new one is in, so a failed import loses nothing.
    old_ids = [row["id"] for row in db.select("menu_drills", "id")] if replace_existing else []

    timestamp = datetime.now().isoformat()
    payload = []
    for row in rows:
        item = serialize_imported_menu_payload(row)
        item["updated_at"] = timestamp
        payload.append(item)

    batch_size = 200
    inserted_count = 0
    for start in range(0, len(payload), batch_size):
        chunk = payload[start : start + batch_size]
        db.insert("menu_drills", chunk)
        inserted_count += len(chunk)

    if old_ids:
        db.delete("menu_drills", [("lte", "id", max(old_ids))])

    return jsonify(
        {
            "status": "success",
            "count": inserted_count,
            "replaced": replace_existing,
            "filename": uploaded_file.filename,
        }
    )


@bp.route("/api/menu_data/<int:item_id>", methods=["PUT", "DELETE"])
@captain_required
def update_or_delete_menu_item(item_id):
    if request.method == "DELETE":
        deleted = bool(db.delete("menu_drills", [("eq", "id", item_id)]))
        return jsonify({"status": "success", "deleted": deleted, "id": item_id})

    try:
        row = normalize_menu_row_payload(request.json or {}, existing_id=item_id)
    except ValueError as error:
        return jsonify({"error": str(error)}), 400

    updated = db.update(
        "menu_drills",
        {
            "name": row["name"],
            "focuses": serialize_menu_values(row["focuses"]),
            "people_count": row["people_count"],
            "court_modes": serialize_menu_values(row["court_modes"]),
            "complexities": serialize_menu_values(row["complexities"]),
            "fatigue_levels": serialize_menu_values(row["fatigue_levels"]),
            "difficulty_levels": serialize_menu_values(row["difficulty_levels"]),
            "updated_at": datetime.now().isoformat(),
        },
        [("eq", "id", item_id)],
    )
    if not updated:
        return jsonify({"error": "找不到這個項目，可能已經刪除了。"}), 404
    return jsonify({"status": "success", "item": row})


@bp.route("/api/practice_menu", methods=["GET", "POST"])
def practice_menu():
    if not current_user():
        return jsonify({"error": "請先登入。"}), 401
    if request.method != "GET" and not is_captain():
        return jsonify({"error": "只有隊長可以進行這個操作。"}), 403
    if request.method == "GET":
        value = db.get_json(
            "practice_menu",
            {"first_half": [], "second_half": [], "weekdays": [], "updated_at": ""},
        )
        value.setdefault("first_half", [])
        value.setdefault("second_half", [])
        value.setdefault("weekdays", [])
        value.setdefault("updated_at", "")
        return jsonify(value)

    data = request.json or {}
    payload = {
        "first_half": data.get("first_half", []),
        "second_half": data.get("second_half", []),
        "weekdays": data.get("weekdays", []),
        "updated_at": datetime.now().strftime("%Y-%m-%d"),
    }
    db.set_json("practice_menu", payload)
    return jsonify({"status": "success", "practice_menu": payload})

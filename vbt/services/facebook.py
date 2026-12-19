"""Monthly court-schedule post ("場單") for Facebook.

Meta removed the Groups API in April 2024, so third-party apps can no longer
post into a Facebook *group*.  We therefore:

* always build a ready-to-paste post (the settings page has "copy & open group"),
* optionally publish it automatically to a Facebook *Page* the team manages
  (Page access token, Graph API ``/{page-id}/feed``) — teams usually share
  that Page post into their group with one click.
"""
from __future__ import annotations

import json
from datetime import datetime

import requests

from .. import db
from ..team_config import get_config, get_secret, slot_defs
from . import lottery_data as ld

GRAPH_URL = "https://graph.facebook.com/v21.0"
WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"]


def display_content(month_id):
    overrides = db.get_json("court_status_overrides_v1", {})
    content = overrides.get(month_id) if isinstance(overrides, dict) else None
    if content in (None, "", "[]"):
        content = ld.fetch_month_content("court_status", month_id)
    return content


def short_court(name):
    number = ld.court_number(name)
    return f"場{number}" if number else name


def schedule_lines(month_id):
    results = ld.parse_court_results(display_content(month_id))
    slots = slot_defs()
    lines = []
    for date_key in sorted(results):
        day = datetime.strptime(date_key, "%Y-%m-%d")
        parts = []
        for slot in slots:
            courts = sorted(results[date_key].get(slot["key"], set()), key=lambda c: (ld.court_number(c) or c))
            if courts:
                parts.append(f"{slot['start_hour']}-{slot['end_hour']} " + "、".join(short_court(c) for c in courts))
        if parts:
            lines.append(f"{day.month}/{day.day}（{WEEKDAYS[day.weekday()]}）" + "｜".join(parts))
    return lines


def build_post(month_id):
    cfg = get_config()
    month = ld.normalize_month_id(month_id)
    lines = schedule_lines(month)
    year, mon = month.split("-")
    schedule = "\n".join(lines) if lines else "（本月尚無場地）"
    text = cfg["facebook"]["post_template"]
    for key, value in {
        "{month}": f"{int(mon)} 月",
        "{year}": year,
        "{schedule}": schedule,
        "{team}": cfg["team"]["name"],
        "{site_url}": cfg["facebook"]["site_url"] or "",
    }.items():
        text = text.replace(key, value)
    return {
        "month_id": month,
        "text": text.strip(),
        "lines": lines,
        "group_url": cfg["contacts"]["fb_group_url"],
        "page_configured": bool(cfg["facebook"]["page_id"] and get_secret("fb_page_token")),
    }


def publish_month(month_id):
    cfg = get_config()
    page_id = cfg["facebook"]["page_id"]
    token = get_secret("fb_page_token")
    if not page_id or not token:
        raise RuntimeError("尚未設定 Facebook 粉專 ID 與存取權杖。")
    post = build_post(month_id)
    payload = {"message": post["text"], "access_token": token}
    if cfg["facebook"]["site_url"]:
        payload["link"] = cfg["facebook"]["site_url"]
    response = requests.post(f"{GRAPH_URL}/{page_id}/feed", data=payload, timeout=20)
    try:
        data = response.json()
    except ValueError:
        data = {}
    if response.status_code != 200 or "id" not in data:
        message = (data.get("error") or {}).get("message") or response.text[:200]
        raise RuntimeError(f"Facebook 發文失敗：{message}")
    db.set_json(f"fb_post:{post['month_id']}", {"id": data["id"], "posted_at": datetime.now().isoformat()})
    return data


def last_post(month_id):
    return db.get_json(f"fb_post:{month_id}", None)


def dumps(value):
    return json.dumps(value, ensure_ascii=False)

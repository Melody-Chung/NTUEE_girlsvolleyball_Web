"""Matches marked on the practice calendar (盃賽 / 時間 / 對手).

Each match has its own auto post (category "match"), so the team can comment on it; from
UPCOMING_DAYS before the match the home page shows it under the pinned 練球文."""
from __future__ import annotations

import json
from datetime import date, datetime, timedelta

from .. import db
from . import posts as posts_svc

UPCOMING_DAYS = 14  # shown from 14 days before; gone the day after the match
WEEKDAYS = "一二三四五六日"
MAX_CUP, MAX_OPPONENT, MAX_NOTE = 40, 40, 300


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def label(match: dict) -> str:
    d = date.fromisoformat(match["date"])
    when = f"{d.month}/{d.day}（{WEEKDAYS[d.weekday()]}）"
    end = f"–{match['end_time']}" if match.get("end_time") else ""
    return f"{when} {match['time']}{end}".strip()


def post_title(match: dict) -> str:
    return f"{match['cup']}" + (f" vs {match['opponent']}" if match.get("opponent") else "")


def post_body(match: dict) -> str:
    lines = [label(match)]
    if match.get("opponent"):
        lines.append(f"對手：{match['opponent']}")
    if match.get("note"):
        lines += ["", match["note"]]
    return "\n".join(lines)


def sync_post(match_id: int) -> int:
    """Create or update the match's post; returns its id."""
    match = db.select_one("cup_matches", "*", [("eq", "id", match_id)])
    if not match:
        return 0
    values = {"title": post_title(match), "body": post_body(match), "event_date": match["date"],
              "meta": json.dumps({"match_id": match_id}, ensure_ascii=False), "updated_at": _now()}
    existing = db.select_one("posts", "id", [("eq", "id", match["post_id"])]) if match.get("post_id") else None
    if existing:
        db.update("posts", values, [("eq", "id", existing["id"])])
        post_id = existing["id"]
    else:
        post_id = db.insert("posts", {**values, "category": "match", "visibility": "members", "author": None,
                                      "auto": 1, "videos": "[]", "created_at": _now()})[0]["id"]
        db.update("cup_matches", {"post_id": post_id}, [("eq", "id", match_id)])
    posts_svc.queue_post(post_id)
    return post_id


def by_date(start: str, end: str) -> dict[str, list[dict]]:
    rows = db.select("cup_matches", "*", [("gte", "date", start), ("lte", "date", end)])
    out: dict[str, list[dict]] = {}
    for row in sorted(rows, key=lambda r: (r["date"], r.get("time") or "99:99", r["id"])):
        out.setdefault(row["date"], []).append(dict(row))
    return out


def upcoming(today: date | None = None, days: int = UPCOMING_DAYS) -> list[dict]:
    """Matches from today up to ``days`` days ahead (soonest first)."""
    today = today or date.today()
    rows = by_date(today.isoformat(), (today + timedelta(days=days)).isoformat())
    return [m for day in sorted(rows) for m in rows[day]]

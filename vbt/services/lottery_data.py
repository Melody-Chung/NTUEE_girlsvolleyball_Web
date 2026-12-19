"""Month-level lottery data: bids we placed, court results, and the per-pool
records (bids, won?) the probability model learns from."""
from __future__ import annotations

import calendar
import json
import re
from datetime import date, datetime

from .. import db
from ..team_config import get_config, lottery_courts, slot_defs

WEEKDAY_NAMES = ["一", "二", "三", "四", "五", "六", "日"]


# ---------------------------------------------------------------------------
# small parsers
# ---------------------------------------------------------------------------

def normalize_month_id(month_id):
    if not month_id:
        return None
    cleaned = str(month_id).strip().replace("/", "-")
    parts = [part for part in cleaned.split("-") if part]
    if len(parts) < 2 or not parts[0].isdigit() or not parts[1].isdigit():
        return None
    return f"{int(parts[0]):04d}-{int(parts[1]):02d}"


def month_offset(offset=0, base=None):
    base = base or date.today()
    index = base.year * 12 + (base.month - 1) + offset
    return f"{index // 12:04d}-{index % 12 + 1:02d}"


def iterate_month_ids(start_month, end_month):
    start, end = normalize_month_id(start_month), normalize_month_id(end_month)
    if not start or not end:
        return []
    months = []
    y, m = map(int, start.split("-"))
    while f"{y:04d}-{m:02d}" <= end:
        months.append(f"{y:04d}-{m:02d}")
        m += 1
        if m > 12:
            y, m = y + 1, 1
    return months


def normalize_date(value):
    if not value:
        return ""
    text = str(value).strip()
    try:
        return datetime.fromisoformat(text[:10]).strftime("%Y-%m-%d")
    except ValueError:
        return ""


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


def court_number(name):
    match = re.search(r"(\d+)", str(name or ""))
    return match.group(1) if match else None


def match_court(value, courts):
    """Map free text ('場 4', 'Court 4', '排球場 4') to a configured court name."""
    text = str(value or "").strip()
    if not text:
        return None
    for court in courts:
        if court.lower() == text.lower():
            return court
    number = court_number(text)
    if number:
        for court in courts:
            if court_number(court) == number:
                return court
    return None


def slot_for_time(time_text, slots=None):
    """Return the slot key whose start hour matches a 'HH:00-HH:00' style label."""
    slots = slots or slot_defs()
    match = re.search(r"(\d{1,2})", str(time_text or ""))
    if not match:
        return None
    hour = int(match.group(1))
    for slot in slots:
        if slot["start_hour"] <= hour < slot["end_hour"]:
            return slot["key"]
    return None


# ---------------------------------------------------------------------------
# bids
# ---------------------------------------------------------------------------

def empty_slot(courts=None):
    return {court: 0 for court in (courts or lottery_courts())}


def normalize_slot(slot_data, courts=None, cap=None):
    courts = courts or lottery_courts()
    cap = cap or int(get_config()["lottery"]["max_tickets_per_pool"])
    normalized = empty_slot(courts)
    if isinstance(slot_data, dict):
        for court in courts:
            raw = slot_data.get(court, slot_data.get(court.lower(), 0))
            try:
                value = int(raw or 0)
            except (TypeError, ValueError):
                value = 0
            normalized[court] = max(0, min(cap, value))
    return normalized


def normalize_bid_row(row, courts=None, slots=None):
    slots = slots or slot_defs()
    row = row or {}
    result = {"date": normalize_date(row.get("date"))}
    for slot in slots:
        result[slot["key"]] = normalize_slot(row.get(slot["key"]), courts)
    return result


def build_month_bid_rows(month_id, saved_rows=None):
    month = normalize_month_id(month_id)
    if not month:
        return []
    saved = {}
    for row in saved_rows or []:
        normalized = normalize_bid_row(row)
        if normalized["date"]:
            saved[normalized["date"]] = normalized
    year, mon = map(int, month.split("-"))
    rows = []
    for day in range(1, calendar.monthrange(year, mon)[1] + 1):
        key = f"{year}-{mon:02d}-{day:02d}"
        rows.append(saved.get(key) or normalize_bid_row({"date": key}))
    return rows


def count_bids(rows):
    return sum(sum(v for v in row.get(slot["key"], {}).values()) for row in rows or [] for slot in slot_defs())


def fetch_month_content(table, month_id):
    month = normalize_month_id(month_id)
    if not month:
        return None
    row = db.select_one(table, "content", [("eq", "month_id", month)])
    return row.get("content") if row else None


def existing_month_ids(table):
    return sorted({m for m in (normalize_month_id(r.get("month_id")) for r in db.select(table, "month_id")) if m})


# ---------------------------------------------------------------------------
# court results
# ---------------------------------------------------------------------------

def is_team_booking(booked_by, keywords, excludes):
    text = str(booked_by or "")
    if excludes and any(ex and ex in text for ex in excludes):
        return False
    if not keywords:
        return True
    return any(kw and kw in text for kw in keywords)


def parse_court_results(content):
    """Return {date: {slot_key: set(court)}} of courts our team won.

    Supports both the raw scraper format (Date/Time/Court/Booked By) and the
    display-table format ({date, slot1: [{line1: '場 4', ...}], ...})."""
    cfg = get_config()
    courts = cfg["venue"]["lottery_courts"]
    all_courts = [v["name"] for v in cfg["venue"]["venues"]] or courts
    keywords = cfg["venue"]["team_keywords"]
    excludes = cfg["venue"]["exclude_keywords"]
    slots = slot_defs()
    result = {}
    for item in parse_json_array(content):
        if not isinstance(item, dict):
            continue
        if any(slot["key"] in item for slot in slots):
            date_key = normalize_date(item.get("date"))
            if not date_key:
                continue
            for slot in slots:
                entries = item.get(slot["key"]) or []
                if isinstance(entries, dict):
                    entries = [entries]
                for entry in entries:
                    line1 = entry.get("line1") if isinstance(entry, dict) else entry
                    court = match_court(line1, all_courts)
                    if court:
                        result.setdefault(date_key, {}).setdefault(slot["key"], set()).add(court)
            continue
        date_key = normalize_date(item.get("Date") or item.get("date"))
        court = match_court(item.get("Court") or item.get("court"), all_courts)
        slot_key = slot_for_time(item.get("Time") or item.get("time"), slots)
        booked_by = item.get("Booked By") or item.get("booked_by") or ""
        if not date_key or not court or not slot_key:
            continue
        if booked_by and not is_team_booking(booked_by, keywords, excludes):
            continue
        result.setdefault(date_key, {}).setdefault(slot_key, set()).add(court)
    return result


# ---------------------------------------------------------------------------
# model records
# ---------------------------------------------------------------------------

def build_records(month_ids):
    """Per-pool observations for months that have both bids and results."""
    courts = lottery_courts()
    slots = slot_defs()
    records, skipped = [], []
    results_cache = {}

    def results_for(month):
        if month not in results_cache:
            content = fetch_month_content("court_status", month)
            results_cache[month] = parse_court_results(content) if content else None
        return results_cache[month]

    for month in month_ids:
        content = fetch_month_content("lottery_bids", month)
        rows = [normalize_bid_row(r) for r in parse_json_array(content)] if content else []
        rows = [r for r in rows if r["date"]]
        results = results_for(month)
        if not rows or count_bids(rows) == 0 or results is None:
            skipped.append(month)
            continue
        for row in rows:
            weekday = datetime.strptime(row["date"], "%Y-%m-%d").weekday()
            won = results.get(row["date"], {})
            for slot in slots:
                for court in courts:
                    bids = row[slot["key"]].get(court, 0)
                    if bids <= 0:
                        continue
                    records.append({
                        "month_id": month,
                        "date": row["date"],
                        "weekday": weekday,
                        "slot": slot["key"],
                        "time": slot["label"],
                        "court": court,
                        "bids": bids,
                        "wins": 1 if court in won.get(slot["key"], set()) else 0,
                    })
    return records, skipped

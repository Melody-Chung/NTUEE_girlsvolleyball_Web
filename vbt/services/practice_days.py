"""Practice calendar: which days the team actually practises, and when.

The captain picks days for this month and next month (default 18:00-22:00, or a custom time).
A month nobody has touched falls back to the weekly practice weekdays from the settings; the
first edit in a month writes that month out in full, so "not practising" is stored explicitly.

Everything that depends on "is there practice that day" (next practice card, leave form,
auto 練球文) goes through ``day_info`` / ``upcoming``.
"""
from __future__ import annotations

import calendar
from datetime import date, datetime, timedelta

from .. import db
from ..team_config import get_config, slot_defs
from . import facebook
from . import lottery_data as ld


def _now() -> str:
    return datetime.now().isoformat(timespec="seconds")


def default_window() -> tuple[int, int]:
    slots = slot_defs()
    if not slots:
        return 18 * 60, 22 * 60
    return min(int(s["start_hour"]) for s in slots) * 60, max(int(s["end_hour"]) for s in slots) * 60


def _weekly(day: date) -> bool:
    return day.weekday() in set(get_config()["lottery"]["practice_weekdays"])


def month_days(month: str) -> list[date]:
    year, mon = int(month[:4]), int(month[5:7])
    return [date(year, mon, d) for d in range(1, calendar.monthrange(year, mon)[1] + 1)]


def _rows(start: str, end: str) -> dict[str, dict]:
    rows = db.select("practice_days", "*", [("gte", "date", start), ("lte", "date", end)])
    return {r["date"]: r for r in rows}


def month_configured(month: str) -> bool:
    return bool(db.select_one("practice_days", "date", [("gte", "date", f"{month}-01"), ("lte", "date", f"{month}-31")]))


def _info(day: date, rows: dict, configured: bool) -> dict:
    iso = day.isoformat()
    start, end = default_window()
    if configured:
        row = rows.get(iso)
        practice = bool(row and row["practice"])
        if row and practice:
            start, end = row["start_min"], row["end_min"]
        return {"date": iso, "practice": practice, "start_min": start, "end_min": end, "source": "calendar"}
    return {"date": iso, "practice": _weekly(day), "start_min": start, "end_min": end, "source": "weekly"}


def day_info(day: str | date) -> dict:
    d = date.fromisoformat(day) if isinstance(day, str) else day
    month = d.isoformat()[:7]
    return _info(d, _rows(d.isoformat(), d.isoformat()), month_configured(month))


def is_practice_day(day: str | date) -> bool:
    return day_info(day)["practice"]


def range_infos(start: date, end: date) -> list[dict]:
    rows = _rows(start.isoformat(), end.isoformat())
    configured = {}
    out = []
    day = start
    while day <= end:
        month = day.isoformat()[:7]
        if month not in configured:
            configured[month] = month_configured(month)
        out.append(_info(day, rows, configured[month]))
        day += timedelta(days=1)
    return out


def upcoming(now: datetime | None = None, count: int = 8, horizon_days: int = 70) -> list[dict]:
    """Next practice days; today counts until that day's practice has ended."""
    now = now or datetime.now()
    infos = range_infos(now.date(), now.date() + timedelta(days=horizon_days))
    minute = now.hour * 60 + now.minute
    out = [i for i in infos if i["practice"] and not (i["date"] == now.date().isoformat() and minute >= i["end_min"])]
    return out[:count]


def _courts(month: str) -> dict[str, dict]:
    """{date: {slot_key: ['4', ...]}} from the 場單 (court status) of that month."""
    try:
        results = ld.parse_court_results(facebook.display_content(month))
    except Exception:  # noqa: BLE001 - a broken month must not break the calendar
        return {}
    out = {}
    for day, slots in results.items():
        out[day] = {key: [str(ld.court_number(c) or c) for c in sorted(courts, key=lambda c: (ld.court_number(c) or 0, c))]
                    for key, courts in slots.items() if courts}
    return out


def month_view(month: str) -> dict:
    days = month_days(month)
    infos = range_infos(days[0], days[-1])
    courts = _courts(month)
    for info in infos:
        info["courts"] = courts.get(info["date"], {})
    start, end = default_window()
    return {
        "month": month,
        "configured": month_configured(month),
        "days": infos,
        "slots": [{"key": s["key"], "start_min": int(s["start_hour"]) * 60, "end_min": int(s["end_hour"]) * 60}
                  for s in slot_defs()],
        "default": {"start_min": start, "end_min": end},
    }


def _materialize(month: str, username: str) -> None:
    """Write out the weekly default for a month the first time it is edited."""
    if month_configured(month):
        return
    start, end = default_window()
    for day in month_days(month):
        db.insert("practice_days", {"date": day.isoformat(), "practice": 1 if _weekly(day) else 0,
                                    "start_min": start, "end_min": end, "updated_by": username, "updated_at": _now()})


def set_day(day: str, practice: bool, start: int, end: int, username: str) -> dict:
    _materialize(day[:7], username)
    db.delete("practice_days", [("eq", "date", day)])
    db.insert("practice_days", {"date": day, "practice": 1 if practice else 0, "start_min": start, "end_min": end,
                                "updated_by": username, "updated_at": _now()})
    return day_info(day)


def reset_month(month: str) -> None:
    db.delete("practice_days", [("gte", "date", f"{month}-01"), ("lte", "date", f"{month}-31")])

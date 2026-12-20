"""Tiny monthly scheduler running inside the web process.

Jobs (each enabled / timed from the settings page):

* auto pull  – fetch lottery results from the rent site (default: 20th 10:05)
* reminder   – flag "time to submit tickets" banner for captains (default: 15th)
* FB post    – publish the month's court list to the team's Facebook Page
* 練球文      – on practice days, post the day's courts / menu / leave list (once per day)
* Drive queue – copy new photos and posts to Google Drive (every few minutes)
* YouTube     – pull new videos from the configured playlists (hourly)

Each job runs at most once per month.  A lease row in ``system_data`` makes
sure only one process runs jobs even if several web workers are started.
"""
from __future__ import annotations

import os
import socket
import threading
import time
from datetime import datetime

from .. import config, db
from ..team_config import get_config
from . import google, jobs, posts
from . import lottery_data as ld

try:
    from zoneinfo import ZoneInfo

    TZ = ZoneInfo(config.TIMEZONE)
except Exception:  # noqa: BLE001 - tzdata missing: fall back to local time
    TZ = None

LEASE_KEY = "scheduler_lease"
MARKS_KEY = "scheduler_marks"
LEASE_SECONDS = 120
TICK_SECONDS = 30
_started = False
_identity = f"{socket.gethostname()}:{os.getpid()}"


def now():
    return datetime.now(TZ) if TZ else datetime.now()


def _hold_lease() -> bool:
    lease = db.get_json(LEASE_KEY, {}) or {}
    current = time.time()
    if lease.get("owner") not in (None, _identity) and current - float(lease.get("at", 0)) < LEASE_SECONDS:
        return False
    db.set_json(LEASE_KEY, {"owner": _identity, "at": current})
    return True


def _due(day, hour, minute, moment) -> bool:
    """True on the configured day once the configured time has passed.

    Only same-day catch-up: enabling a job on the 25th must not fire the
    20th's job (e.g. an unexpected Facebook post) immediately."""
    return moment.day == day and (moment.hour, moment.minute) >= (hour, minute)


def _passed(day, hour, minute, moment) -> bool:
    return (moment.day, moment.hour, moment.minute) >= (day, hour, minute)


def _mark(job, period) -> bool:
    """Return True the first time (job, period) is marked."""
    marks = db.get_json(MARKS_KEY, {}) or {}
    if marks.get(job) == period:
        return False
    marks[job] = period
    db.set_json(MARKS_KEY, marks)
    return True


def planned_runs(cfg=None):
    """Human-readable next run times for the settings page."""
    cfg = cfg or get_config()
    auto = cfg["automation"]
    moment = now()
    this_month = moment.strftime("%Y-%m")
    marks = db.get_json(MARKS_KEY, {}) or {}

    def describe(enabled, job, day, hour, minute=0):
        if not enabled:
            return {"enabled": False}
        done = marks.get(job) == this_month
        if done or _passed(day, hour, minute, moment):
            month = ld.month_offset(1, moment.date())
        else:
            month = this_month
        return {"enabled": True, "next_run": f"{month}-{day:02d} {hour:02d}:{minute:02d}", "last_period": marks.get(job)}

    return {
        "auto_pull": describe(auto["auto_pull_enabled"], "auto_pull", auto["auto_pull_day"], auto["auto_pull_hour"],
                              auto["auto_pull_minute"]),
        "reminder": describe(auto["submit_reminder_enabled"], "reminder", auto["submit_day"], auto["submit_hour"]),
        "fb_post": describe(auto["fb_auto_post_enabled"], "fb_post", auto["fb_post_day"], auto["fb_post_hour"]),
        "practice_post": {"enabled": True,
                          "next_run": posts.next_practice_post_time(moment),
                          "last_period": marks.get("practice_post")},
        "timezone": config.TIMEZONE,
    }


def tick():
    if not _hold_lease():
        return
    cfg = get_config()
    auto = cfg["automation"]
    moment = now()
    period = moment.strftime("%Y-%m")
    if auto["auto_pull_enabled"] and _due(auto["auto_pull_day"], auto["auto_pull_hour"], auto["auto_pull_minute"],
                                          moment):
        if _mark("auto_pull", period):
            target = ld.month_offset(1 if auto["auto_pull_month"] == "next" else 0, moment.date())
            jobs.pull_results(target, source="scheduler")
    if auto["submit_reminder_enabled"] and _due(auto["submit_day"], auto["submit_hour"], 0, moment):
        if _mark("reminder", period):
            jobs.record_reminder(ld.month_offset(1, moment.date()))
    if auto["fb_auto_post_enabled"] and _due(auto["fb_post_day"], auto["fb_post_hour"], 0, moment):
        if _mark("fb_post", period):
            try:
                jobs.post_schedule_to_facebook(ld.month_offset(1, moment.date()), source="scheduler")
            except Exception as error:  # noqa: BLE001 - logged in job_runs
                print(f"[scheduler] facebook post failed: {error}")
    # 練球文: each Saturday the coming week's (semester and 寒訓 / 暑訓 alike)
    rule_changed = _mark("practice_post_rule", "weekly-saturday")  # once: take back what the old rule put out early
    if rule_changed or _mark("practice_post", moment.strftime("%Y-%m-%dT%H")):
        try:
            if rule_changed:
                posts.retract_early_practice_posts(moment.date())
            posts.publish_due_practice_posts(moment.date())
        except Exception as error:  # noqa: BLE001 - keep the scheduler alive
            print(f"[scheduler] practice post failed: {error}")
    _periodic(cfg, moment)


def _periodic(cfg, moment):
    """Interval jobs; marks hold the last slot so restarts don't re-run them immediately."""
    google_cfg = cfg["google"]
    if google.mirror_enabled() and _mark("drive_queue", moment.strftime("%Y-%m-%dT%H:") + f"{moment.minute // 5:02d}"):
        google.process_queue(20)
    if google_cfg["youtube_sync_enabled"] and google_cfg["youtube_playlists"] \
            and _mark("youtube_sync", moment.strftime("%Y-%m-%dT%H")):
        try:
            google.sync_youtube()
        except Exception as error:  # noqa: BLE001 - recorded in google state
            google._save_state(last_error=f"YouTube 同步失敗：{error}"[:300])


def _loop():
    while True:
        try:
            tick()
        except Exception as error:  # noqa: BLE001 - keep the scheduler alive
            print(f"[scheduler] tick failed: {error}")
        time.sleep(TICK_SECONDS)


def start():
    global _started
    if _started or not config.EMBEDDED_SCHEDULER:
        return
    _started = True
    threading.Thread(target=_loop, name="vbt-scheduler", daemon=True).start()

"""Background jobs shared by the API ("run now" buttons) and the scheduler."""
from __future__ import annotations

import json
import threading
from datetime import datetime

from .. import db
from . import lottery_data as ld
from . import ntu_rent

_job_lock = threading.Lock()
SCRAPE_STATUS_KEY = "scrape_status"


def _start_run(job):
    return db.insert("job_runs", {"job": job, "status": "running", "started_at": _now()})[0]["id"]


def _finish_run(run_id, status, message):
    db.update("job_runs", {"status": status, "message": message[:1000], "finished_at": _now()},
              [("eq", "id", run_id)])


def _now():
    return datetime.now().isoformat(timespec="seconds")


def set_scrape_status(status, message="", target_month=""):
    db.set_json(SCRAPE_STATUS_KEY, {"status": status, "message": message, "target_month": target_month,
                                    "updated_at": _now()})


def recent_runs(limit=20):
    return db.select("job_runs", "*", order_by="id", desc=True, limit=limit)


def pull_results(month_id, start_date=None, end_date=None, source="manual"):
    """Fetch court results from the rent site into ``court_status``.

    A partial date range only replaces those dates and keeps the rest."""
    month = ld.normalize_month_id(month_id)
    if not month:
        raise ValueError("invalid month")
    if not _job_lock.acquire(blocking=False):
        set_scrape_status("running", "已有更新工作在執行中，請稍候。", month)
        return None
    run_id = _start_run(f"pull:{month}")
    try:
        set_scrape_status("running", "正在從台大場地系統讀取資料…", month)
        if start_date and end_date and (start_date[:7] == month and end_date[:7] == month):
            fresh = ntu_rent.fetch_schedule(start_date, end_date)
            existing = ld.parse_json_array(ld.fetch_month_content("court_status", month))
            kept = [r for r in existing if not (start_date <= str(r.get("Date") or r.get("date") or "")[:10] <= end_date)
                    and ("Date" in r)]
            rows = sorted(kept + fresh, key=lambda r: (r["Date"], r["Time"], r["Court"]))
            content = json.dumps(rows, ensure_ascii=False)
            db.upsert("court_status", {"month_id": month, "content": content}, on_conflict="month_id")
            db.insert("court_status_history", {"month_id": month, "content": content, "source": source})
            from .lottery_analysis import bump_version

            bump_version()
        else:
            rows = ntu_rent.pull_month(month, source=source)
        message = f"已更新 {month}：找到 {len(rows)} 筆本隊中籤紀錄。"
        set_scrape_status("success", message, month)
        _finish_run(run_id, "success", message)
        return rows
    except ntu_rent.RentSystemError as error:
        message = str(error)
        status = "warning" if ld.fetch_month_content("court_status", month) else "error"
        set_scrape_status(status, message + ("（目前沿用既有資料）" if status == "warning" else ""), month)
        _finish_run(run_id, "error", message)
        return None
    except Exception as error:  # noqa: BLE001 - surface anything to the UI
        set_scrape_status("error", f"更新失敗：{error}", month)
        _finish_run(run_id, "error", repr(error))
        return None
    finally:
        _job_lock.release()


def pull_results_async(month_id, start_date=None, end_date=None, source="manual"):
    thread = threading.Thread(target=pull_results, args=(month_id, start_date, end_date, source), daemon=True)
    thread.start()


def post_schedule_to_facebook(month_id, source="manual"):
    from . import facebook

    run_id = _start_run(f"facebook:{month_id}")
    try:
        result = facebook.publish_month(month_id)
        _finish_run(run_id, "success", f"已發布：{result.get('id', '')}")
        return result
    except Exception as error:  # noqa: BLE001
        _finish_run(run_id, "error", str(error))
        raise


def record_reminder(month_id):
    run_id = _start_run(f"reminder:{month_id}")
    db.set_json("lottery_reminder", {"month_id": month_id, "created_at": _now()})
    _finish_run(run_id, "success", f"已提醒隊長為 {month_id} 投籤。")

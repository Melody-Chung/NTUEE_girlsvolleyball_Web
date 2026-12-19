"""Court results, lottery bids, probability dashboard, account plans and the
NTU rent-system integration endpoints."""
from __future__ import annotations

import json
from datetime import datetime
from urllib.parse import quote

from flask import Blueprint, jsonify, request

from .. import db
from ..security import audit, captain_required, login_required
from ..services import jobs, ntu_rent
from ..services import lottery_analysis as la
from ..services import lottery_data as ld
from ..team_config import get_config, lottery_courts

bp = Blueprint("lottery", __name__)
OVERRIDE_KEY = "court_status_overrides_v1"


# ---------------------------------------------------------------------------
# court results
# ---------------------------------------------------------------------------

def _overrides():
    value = db.get_json(OVERRIDE_KEY, {})
    return value if isinstance(value, dict) else {}


def display_court_status(month):
    override = _overrides().get(month)
    if override not in (None, "", "[]"):
        return override
    content = ld.fetch_month_content("court_status", month)
    return content if content not in (None, "", "[]") else None


@bp.route("/api/court_status/<month_id>", methods=["GET", "DELETE"])
def court_status(month_id):
    month = ld.normalize_month_id(month_id)
    if not month:
        return jsonify({"error": "Invalid month_id"}), 400
    if request.method == "DELETE":
        return _delete_month(month)
    return jsonify({
        "month_id": month,
        "content": display_court_status(month) or "[]",
        "is_current_month": month == ld.month_offset(0),
        "is_next_month": month == ld.month_offset(1),
    })


@captain_required
def _delete_month(month):
    scope = (request.args.get("scope") or "all").strip().lower()
    overrides = _overrides()
    deleted = bool(overrides.pop(month, None))
    db.set_json(OVERRIDE_KEY, overrides)
    deleted = bool(db.delete("court_status", [("eq", "month_id", month)])) or deleted
    deleted = bool(db.delete("court_status_history", [("eq", "month_id", month)])) or deleted
    if scope != "court":
        deleted = bool(db.delete("lottery_bids", [("eq", "month_id", month)])) or deleted
        deleted = bool(db.delete("lottery_bids_history", [("eq", "month_id", month)])) or deleted
    if deleted:
        la.bump_version()
    audit("delete_month", f"{month} scope={scope}")
    return jsonify({"status": "success", "month_id": month, "deleted": deleted, "scope": scope})


@bp.route("/api/court_status", methods=["POST"])
@captain_required
def save_court_status():
    data = request.json or {}
    month = ld.normalize_month_id(data.get("month_id"))
    content = data.get("content")
    if not month or content is None:
        return jsonify({"error": "Missing month_id or content"}), 400
    overrides = _overrides()
    overrides[month] = content
    db.set_json(OVERRIDE_KEY, overrides)
    return jsonify({"status": "success", "month_id": month})


# ---------------------------------------------------------------------------
# lottery bids
# ---------------------------------------------------------------------------

@bp.route("/api/lottery_bids/<month_id>", methods=["GET", "DELETE"])
@captain_required
def lottery_bids(month_id):
    month = ld.normalize_month_id(month_id)
    if not month:
        return jsonify({"error": "Invalid month_id"}), 400
    if request.method == "DELETE":
        deleted = bool(db.delete("lottery_bids", [("eq", "month_id", month)]))
        deleted = bool(db.delete("lottery_bids_history", [("eq", "month_id", month)])) or deleted
        if deleted:
            la.bump_version()
        return jsonify({"status": "success", "month_id": month, "deleted": deleted})
    content = ld.fetch_month_content("lottery_bids", month)
    return jsonify({"month_id": month, "content": ld.build_month_bid_rows(month, ld.parse_json_array(content))})


@bp.route("/api/lottery_bids", methods=["POST"])
@captain_required
def save_lottery_bids():
    data = request.json or {}
    month = ld.normalize_month_id(data.get("month_id"))
    if not month or data.get("content") is None:
        return jsonify({"error": "Missing month_id or content"}), 400
    rows = ld.build_month_bid_rows(month, ld.parse_json_array(data.get("content")))
    content = json.dumps(rows, ensure_ascii=False)
    db.upsert("lottery_bids", {"month_id": month, "content": content}, on_conflict="month_id")
    db.insert("lottery_bids_history", {"month_id": month, "content": content, "source": "manual"})
    la.bump_version()
    return jsonify({"status": "success", "month_id": month})


@bp.route("/api/lottery_bids_summary", methods=["GET"])
@captain_required
def lottery_bids_summary():
    return jsonify(la.month_summary())


@bp.route("/api/lottery_dashboard", methods=["GET"])
@captain_required
def lottery_dashboard():
    cfg = get_config()
    args = request.args
    try:
        budget = int(args.get("strategy_ticket_budget", 0)) or None
    except ValueError:
        budget = None
    max_budget = len(cfg["lottery"]["accounts"]) * int(cfg["lottery"]["tickets_per_account"])
    budget = max(0, min(budget if budget is not None else max_budget, max_budget))
    try:
        late_ratio = max(0.1, float(args.get("strategy_weight_ratio", cfg["lottery"]["late_slot_weight"])))
    except ValueError:
        late_ratio = cfg["lottery"]["late_slot_weight"]
    slots = cfg["venue"]["slots"]
    # The latest slot gets the configurable weight; earlier ones weight 1.
    time_weights = {slot["label"]: (late_ratio if i == len(slots) - 1 and len(slots) > 1 else 1.0)
                    for i, slot in enumerate(slots)}
    params = {
        "target_month": args.get("target_month"),
        "start_month": args.get("start_month"),
        "end_month": args.get("end_month"),
        "weekdays": sorted({int(v) for v in args.getlist("strategy_weekday") if v.isdigit() and int(v) < 7}),
        "courts": [c for c in args.getlist("strategy_court") if c in lottery_courts()],
        "include_dates": sorted({ld.normalize_date(v) for v in args.getlist("strategy_include_date")} - {""}),
        "exclude_dates": sorted({ld.normalize_date(v) for v in args.getlist("strategy_exclude_date")} - {""}),
        "ticket_budget": budget,
        "time_weights": time_weights,
    }
    payload = dict(la.build_dashboard(params))
    target = payload["target_month"]
    payload["strategy"] = dict(payload["strategy"])
    payload["strategy"]["account_bid_plan"] = get_account_plan(target)
    return jsonify(payload)


# ---------------------------------------------------------------------------
# per-account plan (which account submits which ticket) - stored server side
# so the submission helper and reminders can use it.
# ---------------------------------------------------------------------------

def get_account_plan(month):
    return db.get_json(f"account_plan:{month}", None)


@bp.route("/api/account_plan/<month_id>", methods=["GET", "POST"])
@captain_required
def account_plan(month_id):
    month = ld.normalize_month_id(month_id)
    if not month:
        return jsonify({"error": "Invalid month_id"}), 400
    if request.method == "GET":
        return jsonify({"month_id": month, "plan": get_account_plan(month)})
    data = request.json or {}
    labels = {a["label"] for a in get_config()["lottery"]["accounts"]}
    accounts = {}
    for label, items in (data.get("accounts") or {}).items():
        if label not in labels or not isinstance(items, list):
            continue
        accounts[label] = [
            {"date": ld.normalize_date(i.get("date")), "time": str(i.get("time") or ""),
             "court": str(i.get("court") or "")}
            for i in items if isinstance(i, dict) and ld.normalize_date(i.get("date"))
        ]
    plan = {"accounts": accounts, "saved_at": datetime.now().isoformat(timespec="seconds")}
    db.set_json(f"account_plan:{month}", plan)
    return jsonify({"status": "success", "plan": plan})


@bp.route("/api/ntu/submission_plan/<month_id>", methods=["GET"])
@captain_required
def submission_plan(month_id):
    month = ld.normalize_month_id(month_id)
    if not month:
        return jsonify({"error": "Invalid month_id"}), 400
    plan = ntu_rent.submission_plan(month)
    for account in plan["accounts"]:
        account["helper_script"] = "javascript:" + quote(ntu_rent.submission_helper_script(account), safe="(){}[];,.:=+-*/!?'\"_$<>|&")
    plan["login_url"] = "https://rent.pe.ntu.edu.tw/member/?U=login"
    return jsonify(plan)


# ---------------------------------------------------------------------------
# pulling results from the rent site
# ---------------------------------------------------------------------------

@bp.route("/api/trigger_scrape", methods=["POST"])
@captain_required
def trigger_scrape():
    data = request.json or {}
    month = ld.normalize_month_id(data.get("month_id")) or ld.normalize_month_id(str(data.get("start_date", ""))[:7])
    if not month:
        return jsonify({"error": "請選擇月份。"}), 400
    jobs.set_scrape_status("running", "正在從台大場地系統讀取資料…", month)
    jobs.pull_results_async(month, ld.normalize_date(data.get("start_date")) or None,
                            ld.normalize_date(data.get("end_date")) or None)
    audit("pull_results", month)
    return jsonify({"status": "success", "message": f"開始更新 {month} 的場地資料。"})


@bp.route("/api/scrape_status", methods=["GET"])
@login_required
def scrape_status():
    return jsonify(db.get_json(jobs.SCRAPE_STATUS_KEY, {"status": "idle", "message": "", "target_month": ""}))


@bp.route("/api/lottery_reminder", methods=["GET"])
@captain_required
def lottery_reminder():
    reminder = db.get_json("lottery_reminder", None)
    if reminder and reminder.get("month_id") and get_account_plan(reminder["month_id"]) is None:
        reminder["has_plan"] = False
    return jsonify(reminder or {})

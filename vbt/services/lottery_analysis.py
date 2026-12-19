"""Builds the payload of the 投籤／機率／策略 dashboard."""
from __future__ import annotations

import hashlib
import json
import threading

from .. import db
from ..team_config import get_config, lottery_courts, slot_defs, slot_labels
from . import lottery_data as ld
from . import lottery_model as lm
from . import lottery_strategy as ls

VERSION_KEY = "lottery_analysis_version_v2"
_cache: dict = {}
_cache_lock = threading.Lock()
_MAX_CACHE = 64


def data_version() -> int:
    payload = db.get_json(VERSION_KEY, {"version": 0})
    try:
        return int(payload.get("version", 0))
    except (AttributeError, TypeError, ValueError):
        return 0


def bump_version():
    db.set_json(VERSION_KEY, {"version": data_version() + 1})
    with _cache_lock:
        _cache.clear()


def _cached(key_payload, builder):
    key = hashlib.sha1(json.dumps(key_payload, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    with _cache_lock:
        if key in _cache:
            return _cache[key]
    value = builder()
    with _cache_lock:
        if len(_cache) > _MAX_CACHE:
            _cache.clear()
        _cache[key] = value
    return value


def all_history_months():
    return sorted(set(ld.existing_month_ids("lottery_bids")) | set(ld.existing_month_ids("court_status")))


def _scope_bundle(scope, records, reference_month, months_used, skipped):
    cfg = get_config()
    slots = [s["key"] for s in slot_defs()]
    courts = lottery_courts()
    half_life = float(cfg["lottery"]["half_life_months"])
    model = lm.fit_scope(records, slots, courts, scope, reference_month, half_life)
    term = lm.term_of(f"{reference_month}-01")
    summaries = lm.summarize(model, records, slots, slot_labels(), courts, term,
                             max_tickets=int(cfg["lottery"]["max_tickets_per_pool"]), only_observed=False)
    observed = {(r["weekday"], r["slot"], r["court"]) for r in records}
    for item in summaries:
        item["observed"] = (item["weekday_index"], item["slot"], item["court"]) in observed
    if scope == "semester":
        term_records = [r for r in records if lm.term_of(r["date"]) == term]
        months_used = sorted({r["month_id"] for r in term_records})
    return model, {
        "scope": scope,
        "term": term,
        "term_label": lm.term_label(term),
        "months_used": months_used,
        "skipped_months": skipped,
        "records": len(records) if scope != "semester" else len(
            [r for r in records if lm.term_of(r["date"]) == term]),
        "pool_summaries": summaries,
        "stats": summaries,
        "model": {
            "inference": "hierarchical_logistic_laplace",
            "half_life_months": half_life if scope == "long_term" else None,
            "effective_observations": round(model.effective_n, 1),
        },
    }


def build_dashboard(params: dict) -> dict:
    cfg = get_config()
    target_month = ld.normalize_month_id(params.get("target_month")) or ld.month_offset(1)
    start_month = ld.normalize_month_id(params.get("start_month")) or target_month
    end_month = ld.normalize_month_id(params.get("end_month")) or target_month
    key = {
        "v": data_version(),
        "cfg": [cfg["venue"], cfg["lottery"]],
        "params": params,
        "target": target_month,
    }

    def build():
        history_months = all_history_months()
        all_records, all_skipped = ld.build_records(history_months)
        selected_months = ld.iterate_month_ids(start_month, end_month)
        selected_records = [r for r in all_records if r["month_id"] in set(selected_months)]
        used_all = sorted({r["month_id"] for r in all_records})
        history_by_pool = {}
        for record in all_records:
            history_by_pool.setdefault((record["weekday"], record["slot"], record["court"]), []).append(record)

        long_model, long_bundle = _scope_bundle("long_term", all_records, target_month, used_all, all_skipped)
        sem_model, sem_bundle = _scope_bundle("semester", all_records, target_month, used_all, all_skipped)
        sel_model, sel_bundle = _scope_bundle(
            "all", selected_records, target_month, sorted({r["month_id"] for r in selected_records}),
            [m for m in selected_months if m not in {r["month_id"] for r in selected_records}],
        )
        sel_bundle["start_month"], sel_bundle["end_month"] = start_month, end_month
        sel_bundle["used_all_history_fallback"] = not selected_records

        strategy_kwargs = dict(
            weekdays=params.get("weekdays"),
            include_dates=params.get("include_dates"),
            exclude_dates=params.get("exclude_dates"),
            courts=params.get("courts"),
            total_tickets=params.get("ticket_budget"),
            time_weights=params.get("time_weights"),
            history_by_pool=history_by_pool,
        )
        slots = [s["key"] for s in slot_defs()]
        backtest = lm.backtest(all_records, slots, lottery_courts(),
                               half_life_months=float(cfg["lottery"]["half_life_months"]), min_train_months=1)
        return {
            "target_month": target_month,
            "semester": sem_bundle,
            "all_time": long_bundle,
            "selected": sel_bundle,
            "backtest": backtest,
            "strategy": {
                "target_month": target_month,
                "weights": params.get("time_weights"),
                "semester": {**ls.build_strategy_plan(target_month, sem_model, **strategy_kwargs), "source": "semester"},
                "all_time": {**ls.build_strategy_plan(target_month, long_model, **strategy_kwargs), "source": "all_time"},
                "selected": {
                    **ls.build_strategy_plan(target_month, sel_model if selected_records else long_model,
                                             **strategy_kwargs),
                    "source": "selected",
                },
            },
        }

    return _cached(key, build)


def month_summary():
    def build():
        months = sorted(set(ld.existing_month_ids("lottery_bids")) | set(ld.existing_month_ids("court_status")),
                        reverse=True)
        summary = []
        for month in months:
            bids = ld.fetch_month_content("lottery_bids", month)
            courts = ld.fetch_month_content("court_status", month)
            rows = ld.build_month_bid_rows(month, ld.parse_json_array(bids)) if bids else []
            summary.append({
                "month_id": month,
                "total_bids": ld.count_bids(rows),
                "has_bid_data": bool(rows) and ld.count_bids(rows) > 0,
                "has_court_data": bool(ld.parse_json_array(courts)),
            })
        return {"months": summary}

    return _cached({"v": data_version(), "kind": "month_summary"}, build)

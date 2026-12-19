"""Ticket-allocation strategy: turn per-pool win probabilities into a
recommended distribution of our tickets for the target month."""
from __future__ import annotations

import calendar
import math
from datetime import date

from ..team_config import get_config, lottery_courts, slot_defs
from . import lottery_model as lm


def _time_labels():
    return [slot["label"] for slot in slot_defs()]


def build_candidate_pools(target_month, model, weekdays=None, include_dates=None, exclude_dates=None, courts=None,
                          history_by_pool=None):
    """Every (date, slot, court) of the target month we might bid on, with the
    model's predictive win probability for 1..cap tickets."""
    cfg = get_config()
    cap = int(cfg["lottery"]["max_tickets_per_pool"])
    year, month = map(int, target_month.split("-"))
    weekdays = list(weekdays) if weekdays else list(cfg["lottery"]["practice_weekdays"] or [0, 4])
    courts = [c for c in (courts or lottery_courts()) if c in lottery_courts()] or lottery_courts()
    include_dates, exclude_dates = set(include_dates or []), set(exclude_dates or [])
    term = lm.term_of(f"{target_month}-01")
    history_by_pool = history_by_pool or {}
    pools = []
    for day in range(1, calendar.monthrange(year, month)[1] + 1):
        current = date(year, month, day)
        key = current.isoformat()
        if key in exclude_dates or (current.weekday() not in weekdays and key not in include_dates):
            continue
        for slot in slot_defs():
            for court in courts:
                m, v = model.eta(current.weekday(), slot["key"], court, term)
                sd = math.sqrt(max(v, 0))
                history = history_by_pool.get((current.weekday(), slot["key"], court), [])
                pools.append({
                    "pool_id": f"{key}|{slot['label']}|{court}",
                    "date": key,
                    "weekday": lm.WEEKDAY_NAMES[current.weekday()],
                    "time": slot["label"],
                    "slot": slot["key"],
                    "court": court,
                    "template_key": f"{lm.WEEKDAY_NAMES[current.weekday()]}|{slot['label']}|{court}",
                    "posterior_mean_base_tickets": round(math.exp(m), 1),
                    "posterior_stddev": round(math.exp(m) * sd, 2),
                    "credible_interval": {"low": round(math.exp(m - 1.2816 * sd), 1),
                                          "high": round(math.exp(m + 1.2816 * sd), 1), "mass": 0.8},
                    "confidence": "high" if sd < 0.45 else ("medium" if sd < 0.8 else "low"),
                    "predictive_win_probability_by_tickets": {
                        str(x): round(lm.predictive_win_probability(m, v, x) * 100, 1) for x in range(1, cap + 1)
                    },
                    "attempts": len(history),
                    "total_bids": sum(r["bids"] for r in history),
                    "total_wins": sum(r["wins"] for r in history),
                    "fallback_source": "exact" if history else "model",
                })
    return pools


def get_pool_win_probability(pool, tickets):
    predictive_map = pool.get("predictive_win_probability_by_tickets", {})
    if tickets <= 0:
        return 0.0
    return float(predictive_map.get(str(tickets), 0)) / 100.0


def compute_time_balance_score(time_to_slot_success, time_weights=None):
    time_weights = time_weights or {}
    normalized_time_weights = {
        time_label: max(float(time_weights.get(time_label, 1.0)), 0.0001)
        for time_label in _time_labels()
    }
    total_success = sum(float(value) for value in (time_to_slot_success or {}).values())
    if total_success <= 0:
        return 0.0
    total_weight = sum(normalized_time_weights.values()) or 1.0
    penalty = 0.0
    for time_label in _time_labels():
        desired_share = normalized_time_weights[time_label] / total_weight
        actual_share = float((time_to_slot_success or {}).get(time_label, 0.0)) / total_success
        penalty += abs(actual_share - desired_share)
    return -penalty


def evaluate_allocation_metrics(candidate_pools, allocations, time_weights=None):
    time_weights = time_weights or {}
    expected_total_wins = 0.0
    date_to_lose_probability = {}
    slot_to_lose_probability = {}
    time_to_slot_success = {time_label: 0.0 for time_label in _time_labels()}
    expected_weighted_winning_slots = 0.0
    expected_weighted_total_wins = 0.0
    active_pool_count = 0
    for pool, tickets in zip(candidate_pools, allocations):
        win_probability = get_pool_win_probability(pool, tickets)
        expected_total_wins += win_probability
        weight = float(time_weights.get(pool["time"], 1.0))
        expected_weighted_total_wins += win_probability * weight
        if tickets > 0:
            active_pool_count += 1
        date_key = pool["date"]
        slot_key = f"{pool['date']}|{pool['time']}"
        date_to_lose_probability.setdefault(date_key, 1.0)
        date_to_lose_probability[date_key] *= (1 - win_probability)
        slot_to_lose_probability.setdefault(slot_key, 1.0)
        slot_to_lose_probability[slot_key] *= (1 - win_probability)

    expected_winning_days = sum(1 - lose_probability for lose_probability in date_to_lose_probability.values())
    expected_winning_slots = 0.0
    for slot_key, lose_probability in slot_to_lose_probability.items():
        _date_key, time_label = slot_key.split("|", 1)
        weight = float(time_weights.get(time_label, 1.0))
        slot_win_probability = 1 - lose_probability
        expected_winning_slots += slot_win_probability
        expected_weighted_winning_slots += slot_win_probability * weight
        time_to_slot_success[time_label] = time_to_slot_success.get(time_label, 0.0) + slot_win_probability
    probability_at_least_one_win = 1 - math.prod(date_to_lose_probability.values()) if date_to_lose_probability else 0.0
    return {
        "expected_winning_days": expected_winning_days,
        "expected_winning_slots": expected_winning_slots,
        "expected_weighted_winning_slots": expected_weighted_winning_slots,
        "expected_total_wins": expected_total_wins,
        "expected_weighted_total_wins": expected_weighted_total_wins,
        "time_to_slot_success": time_to_slot_success,
        "time_balance_score": compute_time_balance_score(time_to_slot_success, time_weights),
        "active_pool_count": active_pool_count,
        "probability_at_least_one_win": probability_at_least_one_win,
    }


def optimize_pool_allocations(candidate_pools, total_tickets, top_n=5, per_pool_cap=5, time_weights=None, beam_width=120):
    total_tickets = max(int(total_tickets or 0), 0)
    time_weights = time_weights or {}
    if not candidate_pools:
        return {"recommended_allocation": None, "alternatives": []}

    def build_state_score_tuple(item):
        return (
            item["expected_winning_days"],
            item["expected_weighted_winning_slots"],
            item["expected_weighted_total_wins"],
            item["expected_winning_slots"],
            item["expected_total_wins"],
            item["time_balance_score"],
            item["active_pool_count"],
            item["probability_at_least_one_win"],
        )

    total_slots = len({(pool["date"], pool["time"]) for pool in candidate_pools})
    if total_slots > 24 or len(candidate_pools) > 72 or total_tickets > 24:
        allocations = [0] * len(candidate_pools)
        best_metrics = evaluate_allocation_metrics(candidate_pools, allocations, time_weights)

        for _ in range(total_tickets):
            best_choice = None
            best_choice_metrics = None
            best_choice_score = None
            for index, current_tickets in enumerate(allocations):
                if current_tickets >= per_pool_cap:
                    continue
                trial_allocations = list(allocations)
                trial_allocations[index] += 1
                trial_metrics = evaluate_allocation_metrics(candidate_pools, trial_allocations, time_weights)
                trial_score = build_state_score_tuple(trial_metrics)
                if best_choice is None or trial_score > best_choice_score:
                    best_choice = index
                    best_choice_metrics = trial_metrics
                    best_choice_score = trial_score
            if best_choice is None:
                break
            allocations[best_choice] += 1
            best_metrics = best_choice_metrics

        recommended = {
            "rank": 1,
            "allocation_vector": allocations,
            "expected_winning_days": round(best_metrics["expected_winning_days"], 2),
            "expected_winning_slots": round(best_metrics["expected_winning_slots"], 2),
            "expected_weighted_winning_slots": round(best_metrics["expected_weighted_winning_slots"], 2),
            "expected_total_wins": round(best_metrics["expected_total_wins"], 2),
            "expected_weighted_total_wins": round(best_metrics["expected_weighted_total_wins"], 2),
            "active_pool_count": best_metrics["active_pool_count"],
            "probability_at_least_one_win": round(best_metrics["probability_at_least_one_win"] * 100, 1),
            "allocation_by_pool": [
                {
                    "pool_id": pool["pool_id"],
                    "date": pool["date"],
                    "weekday": pool["weekday"],
                    "time": pool["time"],
                    "court": pool["court"],
                    "tickets": tickets,
                }
                for pool, tickets in zip(candidate_pools, allocations)
                if tickets > 0
            ],
        }
        return {"recommended_allocation": recommended, "alternatives": [recommended]}

    def build_slot_option_score_tuple(item):
        return (
            item["slot_win_probability"] * item["slot_weight"],
            item["expected_weighted_total_wins"],
            item["slot_win_probability"],
            item["expected_total_wins"],
            item["active_pool_count"],
        )

    pools_by_slot = {}
    for index, pool in enumerate(candidate_pools):
        slot_key = (pool["date"], pool["time"])
        pools_by_slot.setdefault(slot_key, []).append((index, pool))

    slot_options = []
    for slot_key in sorted(pools_by_slot.keys()):
        slot_pools = pools_by_slot[slot_key]
        options = []
        slot_date, slot_time = slot_key
        slot_weight = float(time_weights.get(slot_time, 1.0))

        def enumerate_allocations(position, remaining_tickets, current_allocations):
            if position >= len(slot_pools):
                tickets_used = sum(tickets for _, tickets in current_allocations)
                slot_lose_probability = 1.0
                expected_total_wins = 0.0
                active_pool_count = 0
                allocation_items = []
                for pool_index, tickets in current_allocations:
                    if tickets <= 0:
                        continue
                    pool = candidate_pools[pool_index]
                    win_probability = get_pool_win_probability(pool, tickets)
                    slot_lose_probability *= (1 - win_probability)
                    expected_total_wins += win_probability
                    active_pool_count += 1
                    allocation_items.append((pool_index, tickets))
                slot_win_probability = 1 - slot_lose_probability
                options.append(
                    {
                        "tickets_used": tickets_used,
                        "slot_date": slot_date,
                        "slot_time": slot_time,
                        "slot_weight": slot_weight,
                        "slot_lose_probability": slot_lose_probability,
                        "slot_win_probability": slot_win_probability,
                        "allocation_items": allocation_items,
                        "expected_total_wins": expected_total_wins,
                        "expected_weighted_total_wins": expected_total_wins * slot_weight,
                        "active_pool_count": active_pool_count,
                    }
                )
                return

            pool_index, _pool = slot_pools[position]
            for tickets in range(min(per_pool_cap, remaining_tickets) + 1):
                enumerate_allocations(position + 1, remaining_tickets - tickets, current_allocations + [(pool_index, tickets)])

        enumerate_allocations(0, total_tickets, [])
        per_ticket_best = {}
        for option in options:
            key = option["tickets_used"]
            current_best = per_ticket_best.get(key)
            score_tuple = build_slot_option_score_tuple(option)
            if not current_best or score_tuple > build_slot_option_score_tuple(current_best):
                per_ticket_best[key] = option
        slot_options.append([per_ticket_best[key] for key in sorted(per_ticket_best.keys())])

    states = {
        0: [
            {
                "allocations": {},
                "date_to_lose_probability": {},
                "time_to_slot_success": {time_label: 0.0 for time_label in _time_labels()},
                "expected_winning_days": 0.0,
                "expected_winning_slots": 0.0,
                "expected_weighted_winning_slots": 0.0,
                "expected_total_wins": 0.0,
                "expected_weighted_total_wins": 0.0,
                "time_balance_score": 0.0,
                "active_pool_count": 0,
                "all_days_lose_probability": 1.0,
                "probability_at_least_one_win": 0.0,
            }
        ]
    }
    for options in slot_options:
        next_states = {}
        for used_tickets, entries in states.items():
            for entry in entries:
                for option in options:
                    new_total = used_tickets + option["tickets_used"]
                    if new_total > total_tickets:
                        continue
                    previous_day_lose_probability = entry["date_to_lose_probability"].get(option["slot_date"], 1.0)
                    next_day_lose_probability = previous_day_lose_probability * option["slot_lose_probability"]
                    next_date_to_lose_probability = dict(entry["date_to_lose_probability"])
                    next_date_to_lose_probability[option["slot_date"]] = next_day_lose_probability
                    combined_allocations = dict(entry["allocations"])
                    for pool_index, tickets in option["allocation_items"]:
                        combined_allocations[pool_index] = tickets
                    next_time_to_slot_success = dict(entry["time_to_slot_success"])
                    next_time_to_slot_success[option["slot_time"]] = next_time_to_slot_success.get(option["slot_time"], 0.0) + option["slot_win_probability"]
                    expected_winning_days = (
                        entry["expected_winning_days"]
                        - (1 - previous_day_lose_probability)
                        + (1 - next_day_lose_probability)
                    )
                    candidate_entry = {
                        "allocations": combined_allocations,
                        "date_to_lose_probability": next_date_to_lose_probability,
                        "time_to_slot_success": next_time_to_slot_success,
                        "expected_winning_days": expected_winning_days,
                        "expected_winning_slots": entry["expected_winning_slots"] + option["slot_win_probability"],
                        "expected_weighted_winning_slots": entry["expected_weighted_winning_slots"] + (option["slot_win_probability"] * option["slot_weight"]),
                        "expected_total_wins": entry["expected_total_wins"] + option["expected_total_wins"],
                        "expected_weighted_total_wins": entry["expected_weighted_total_wins"] + option["expected_weighted_total_wins"],
                        "time_balance_score": 0.0,
                        "active_pool_count": entry["active_pool_count"] + option["active_pool_count"],
                        "all_days_lose_probability": entry["all_days_lose_probability"] / previous_day_lose_probability * next_day_lose_probability if previous_day_lose_probability > 0 else math.prod(next_date_to_lose_probability.values()),
                        "probability_at_least_one_win": 0.0,
                    }
                    candidate_entry["time_balance_score"] = compute_time_balance_score(next_time_to_slot_success)
                    candidate_entry["probability_at_least_one_win"] = 1 - candidate_entry["all_days_lose_probability"]
                    next_states.setdefault(new_total, []).append(candidate_entry)
        for used_tickets, entries in next_states.items():
            entries.sort(key=build_state_score_tuple, reverse=True)
            deduped = []
            seen = set()
            for item in entries:
                key = tuple(sorted(item["allocations"].items()))
                if key in seen:
                    continue
                seen.add(key)
                deduped.append(item)
                if len(deduped) >= beam_width:
                    break
            next_states[used_tickets] = deduped
        states = next_states

    final_entries = states.get(total_tickets, [])
    if not final_entries:
        return {"recommended_allocation": None, "alternatives": []}

    final_entries.sort(key=build_state_score_tuple, reverse=True)

    alternatives = []
    for rank, entry in enumerate(final_entries[:top_n], start=1):
        allocation_vector = [entry["allocations"].get(index, 0) for index in range(len(candidate_pools))]
        alternatives.append(
            {
                "rank": rank,
                "allocation_vector": allocation_vector,
                "expected_winning_days": round(entry["expected_winning_days"], 2),
                "expected_winning_slots": round(entry["expected_winning_slots"], 2),
                "expected_weighted_winning_slots": round(entry["expected_weighted_winning_slots"], 2),
                "expected_total_wins": round(entry["expected_total_wins"], 2),
                "expected_weighted_total_wins": round(entry["expected_weighted_total_wins"], 2),
                "active_pool_count": entry["active_pool_count"],
                "probability_at_least_one_win": round(entry["probability_at_least_one_win"] * 100, 1),
                "allocation_by_pool": [
                    {
                        "pool_id": pool["pool_id"],
                        "date": pool["date"],
                        "weekday": pool["weekday"],
                        "time": pool["time"],
                        "court": pool["court"],
                        "tickets": tickets,
                    }
                    for pool, tickets in zip(candidate_pools, allocation_vector)
                    if tickets > 0
                ],
            }
        )

    recommended = alternatives[0]
    return {"recommended_allocation": recommended, "alternatives": alternatives}


def build_strategy_explanation(candidate_pools, recommended_allocation, second_best_allocation=None):
    if not recommended_allocation:
        return "目前沒有符合條件的場地可以分配。"

    top_pools = sorted(recommended_allocation["allocation_by_pool"], key=lambda item: item["tickets"], reverse=True)[:3]
    if not top_pools:
        return "沒有可用的場地，建議先不投籤。"

    fragments = []
    for pool_entry in top_pools:
        matched_pool = next((pool for pool in candidate_pools if pool["pool_id"] == pool_entry["pool_id"]), None)
        if not matched_pool:
            continue
        fragments.append(
            f"{pool_entry['date']} {pool_entry['time']} {pool_entry['court']} "
            f"（預估對手約 {matched_pool['posterior_mean_base_tickets']:.1f} 張）"
        )

    explanation = "建議分配優先讓「有場的天數」最多，其次提高每個時段的中籤率，最後才是總中籤場數。"
    if fragments:
        explanation += " 主要投注：" + "；".join(fragments) + "。"
    if second_best_allocation:
        day_gap = recommended_allocation["expected_winning_days"] - second_best_allocation["expected_winning_days"]
        slot_gap = recommended_allocation["expected_winning_slots"] - second_best_allocation["expected_winning_slots"]
        win_gap = recommended_allocation["expected_total_wins"] - second_best_allocation["expected_total_wins"]
        explanation += f" 相較第二名方案，多出 {day_gap:.2f} 個有場天數、{slot_gap:.2f} 個有場時段、{win_gap:.2f} 面場。"
    return explanation



def build_strategy_plan(target_month, model, weekdays=None, include_dates=None, exclude_dates=None, courts=None,
                        total_tickets=50, top_n=5, time_weights=None, history_by_pool=None):
    cap = int(get_config()["lottery"]["max_tickets_per_pool"])
    candidate_pools = build_candidate_pools(target_month, model, weekdays, include_dates, exclude_dates, courts,
                                            history_by_pool)
    optimization = optimize_pool_allocations(candidate_pools, total_tickets=total_tickets, top_n=top_n,
                                             per_pool_cap=cap, time_weights=time_weights)
    recommended = optimization["recommended_allocation"]
    alternatives = optimization["alternatives"]
    explanation = build_strategy_explanation(candidate_pools, recommended, alternatives[1] if len(alternatives) > 1 else None)
    vector = recommended["allocation_vector"] if recommended else [0] * len(candidate_pools)
    rows = []
    for pool, tickets in zip(candidate_pools, vector):
        row = dict(pool)
        row["recommended_tickets"] = tickets
        row["recommended_win_probability"] = (
            round(float(pool["predictive_win_probability_by_tickets"].get(str(tickets), 0)), 1) if tickets > 0 else 0.0
        )
        rows.append(row)
    return {
        "available_tickets": total_tickets,
        "per_pool_cap": cap,
        "candidate_pools": rows,
        "recommended_allocation": recommended,
        "alternatives": alternatives,
        "explanation": explanation,
    }

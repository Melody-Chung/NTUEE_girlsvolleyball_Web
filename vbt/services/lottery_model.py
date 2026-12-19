"""Court-lottery win-probability model.

Lottery mechanics
-----------------
Each (date, time-slot, court) is an independent draw. If we put ``x`` tickets in
and everybody else puts ``B`` tickets in, P(win) = x / (B + x).  Equivalently

    logit P(win) = log(x) - log(B)

so estimating the competition ``B`` is a logistic regression with offset
``log(x)``.  We model the log-competition of a pool as additive effects:

    log B = mu + weekday + slot + court + weekday:slot + weekday:slot:court + term

with Gaussian priors on every effect (partial pooling).  A weekday we have
never practised on therefore still gets a sensible estimate from the
slot / court / global effects instead of falling back to ad-hoc averages, and
pools with little data are shrunk towards their group instead of drifting to
extreme values.

* ``term`` is the academic semester (e.g. 2026-1 = fall 2026).  Demand is very
  different from one semester to the next (new teams, exam weeks); the target
  semester's effect is estimated if we have data for it, otherwise it only
  widens the uncertainty.
* Observations are down-weighted by age (exponential half-life) for the
  long-term view; the semester view fits on this semester's data with the
  long-term fit as its prior.
* The posterior is a Laplace approximation (MAP + Hessian); predictive win
  probabilities integrate over the uncertainty of ``log B`` with Gauss-Hermite
  quadrature.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field
from datetime import date

import numpy as np

WEEKDAY_NAMES = ["一", "二", "三", "四", "五", "六", "日"]

PRIOR_SD = {
    "mu": 2.5,
    "weekday": 0.7,
    "slot": 0.5,
    "court": 0.5,
    "weekday_slot": 0.4,
    "pool": 0.35,
    "term": 0.6,
}
PRIOR_MU_MEAN = math.log(6.0)
_GH_X, _GH_W = np.polynomial.hermite_e.hermegauss(24)
_GH_W = _GH_W / _GH_W.sum()


# ---------------------------------------------------------------------------
# helpers
# ---------------------------------------------------------------------------

def term_of(date_str: str) -> str:
    """Academic semester id: Aug-Jan -> '<year>-1' (fall), Feb-Jul -> '<year-1>-2' (spring)."""
    year, month = int(date_str[:4]), int(date_str[5:7])
    if month >= 8:
        return f"{year}-1"
    if month == 1:
        return f"{year - 1}-1"
    return f"{year - 1}-2"


def term_label(term: str) -> str:
    year, part = term.split("-")
    roc = int(year) - 1911
    return f"{roc}-{'上' if part == '1' else '下'}"


def months_between(month_a: str, month_b: str) -> int:
    ya, ma = int(month_a[:4]), int(month_a[5:7])
    yb, mb = int(month_b[:4]), int(month_b[5:7])
    return (yb - ya) * 12 + (mb - ma)


def _sigmoid(z):
    return 1.0 / (1.0 + np.exp(-z))


def predictive_win_probability(eta_mean: float, eta_var: float, tickets: int) -> float:
    """E[ x / (B + x) ] with log B ~ N(eta_mean, eta_var)."""
    if tickets <= 0:
        return 0.0
    eta = eta_mean + math.sqrt(max(eta_var, 0.0)) * _GH_X
    return float(np.sum(_GH_W * _sigmoid(math.log(tickets) - eta)))


# ---------------------------------------------------------------------------
# design matrix
# ---------------------------------------------------------------------------

@dataclass
class Design:
    slots: list[str]
    courts: list[str]
    terms: list[str]
    index: dict = field(default_factory=dict)
    groups: list[str] = field(default_factory=list)

    def __post_init__(self):
        def add(key, group):
            self.index[key] = len(self.groups)
            self.groups.append(group)

        add(("mu",), "mu")
        for wd in range(7):
            add(("weekday", wd), "weekday")
        for slot in self.slots:
            add(("slot", slot), "slot")
        for court in self.courts:
            add(("court", court), "court")
        for wd in range(7):
            for slot in self.slots:
                add(("weekday_slot", wd, slot), "weekday_slot")
                for court in self.courts:
                    add(("pool", wd, slot, court), "pool")
        for term in self.terms:
            add(("term", term), "term")

    @property
    def size(self) -> int:
        return len(self.groups)

    def row(self, weekday: int, slot: str, court: str, term: str | None) -> np.ndarray:
        vec = np.zeros(self.size)
        for key in (
            ("mu",),
            ("weekday", weekday),
            ("slot", slot),
            ("court", court),
            ("weekday_slot", weekday, slot),
            ("pool", weekday, slot, court),
        ):
            if key in self.index:
                vec[self.index[key]] = 1.0
        if term is not None and ("term", term) in self.index:
            vec[self.index[("term", term)]] = 1.0
        return vec

    def default_prior(self) -> tuple[np.ndarray, np.ndarray]:
        mean = np.zeros(self.size)
        mean[self.index[("mu",)]] = PRIOR_MU_MEAN
        sd = np.array([PRIOR_SD[group] for group in self.groups])
        return mean, sd ** 2


# ---------------------------------------------------------------------------
# fitting
# ---------------------------------------------------------------------------

@dataclass
class FittedModel:
    design: Design
    mean: np.ndarray
    cov: np.ndarray
    n_records: int
    effective_n: float

    def eta(self, weekday: int, slot: str, court: str, term: str | None) -> tuple[float, float]:
        """Posterior mean/variance of log B for a pool.

        An unseen term contributes prior variance (mean 0)."""
        row = self.design.row(weekday, slot, court, term)
        m = float(row @ self.mean)
        v = float(row @ self.cov @ row)
        if term is not None and ("term", term) not in self.design.index:
            v += PRIOR_SD["term"] ** 2
        return m, v


def fit(records, slots, courts, weights=None, prior=None, iterations=60) -> FittedModel:
    """MAP fit by Newton's method + Laplace covariance.

    ``prior`` may be a (mean, variance) pair from another fit (used by the
    semester view); otherwise the default hierarchical prior is used."""
    terms = sorted({term_of(r["date"]) for r in records})
    design = Design(list(slots), list(courts), terms)
    prior_mean, prior_var = design.default_prior()
    if prior is not None:
        base_design, base_mean, base_var = prior
        for key, idx in design.index.items():
            if key in base_design.index:
                j = base_design.index[key]
                prior_mean[idx] = base_mean[j]
                prior_var[idx] = base_var[j]
    precision = 1.0 / prior_var

    usable = [r for r in records if r["bids"] > 0 and r["slot"] in slots and r["court"] in courts]
    weights = np.ones(len(usable)) if weights is None else np.asarray(
        [w for r, w in zip(records, weights) if r["bids"] > 0 and r["slot"] in slots and r["court"] in courts]
    )
    if usable:
        X = np.vstack([design.row(r["weekday"], r["slot"], r["court"], term_of(r["date"])) for r in usable])
        offset = np.log(np.array([r["bids"] for r in usable], dtype=float))
        y = np.array([1.0 if r["wins"] else 0.0 for r in usable])
    else:
        X = np.zeros((0, design.size))
        offset = y = np.zeros(0)

    beta = prior_mean.copy()
    for _ in range(iterations):
        p = _sigmoid(offset - X @ beta)  # logit = log x - eta
        # log-likelihood gradient w.r.t. beta: -(y - p) * x
        grad = -(X.T @ (weights * (y - p))) - precision * (beta - prior_mean)
        hess = X.T @ (X * (weights * p * (1 - p))[:, None]) + np.diag(precision)
        step = np.linalg.solve(hess, grad)
        beta = beta + step
        if np.max(np.abs(step)) < 1e-7:
            break
    p = _sigmoid(offset - X @ beta)
    hess = X.T @ (X * (weights * p * (1 - p))[:, None]) + np.diag(precision)
    cov = np.linalg.inv(hess)
    return FittedModel(design, beta, cov, len(usable), float(np.sum(weights)) if len(weights) else 0.0)


def decay_weights(records, reference_month: str, half_life_months: float) -> list[float]:
    if not half_life_months or half_life_months <= 0:
        return [1.0] * len(records)
    return [0.5 ** (max(months_between(r["month_id"], reference_month), 0) / half_life_months) for r in records]


def fit_scope(records, slots, courts, scope: str, reference_month: str, half_life_months: float = 12.0):
    """Fit one of the analysis scopes.

    * ``long_term``: all history, exponentially down-weighted by age.
    * ``semester``: only the reference month's semester, with the long-term
      fit as an informative prior (so a semester with little data stays close
      to the long-term picture).
    * ``all``: all history, equal weights (the raw "custom range" view).
    """
    if scope == "all":
        return fit(records, slots, courts)
    long_term = fit(records, slots, courts, decay_weights(records, reference_month, half_life_months))
    if scope == "long_term":
        return long_term
    term = term_of(f"{reference_month}-01")
    semester_records = [r for r in records if term_of(r["date"]) == term]
    # Inflate the long-term variances so this semester's data can move the estimates.
    prior = (long_term.design, long_term.mean, np.diag(long_term.cov) + 0.15)
    return fit(semester_records, slots, courts, prior=prior)


# ---------------------------------------------------------------------------
# summaries
# ---------------------------------------------------------------------------

def summarize_pool(model: FittedModel, weekday: int, slot: str, slot_label: str, court: str, term: str | None,
                   history, max_tickets: int) -> dict:
    m, v = model.eta(weekday, slot, court, term)
    sd = math.sqrt(max(v, 0.0))
    base_median = math.exp(m)
    base_mean = math.exp(m + v / 2)
    predictive = {str(x): round(predictive_win_probability(m, v, x) * 100, 1) for x in range(1, max_tickets + 1)}
    attempts = len(history)
    total_bids = sum(r["bids"] for r in history)
    total_wins = sum(r["wins"] for r in history)
    return {
        "weekday": WEEKDAY_NAMES[weekday],
        "weekday_index": weekday,
        "slot": slot,
        "time": slot_label,
        "court": court,
        "attempts": attempts,
        "total_bids": total_bids,
        "total_wins": total_wins,
        "win_rate": round(total_wins / attempts * 100, 1) if attempts else 0,
        "ticket_rate": round(total_wins / total_bids * 100, 1) if total_bids else 0,
        "avg_bids": round(total_bids / attempts, 1) if attempts else 0,
        "estimated_pool_tickets": round(base_median, 1),
        "posterior_mean_base_tickets": round(base_median, 1),
        "posterior_expected_base_tickets": round(min(base_mean, 999), 1),
        "posterior_map_base_tickets": int(round(base_median)),
        "posterior_stddev": round(base_median * sd, 2),
        "log_competition_sd": round(sd, 3),
        "credible_interval": {
            "low": round(math.exp(m - 1.2816 * sd), 1),
            "high": round(math.exp(m + 1.2816 * sd), 1),
            "mass": 0.8,
        },
        "confidence": "high" if sd < 0.45 else ("medium" if sd < 0.8 else "low"),
        "ticket_probability": predictive["1"],
        "predictive_win_probability_by_tickets": predictive,
        "history": [
            {"month_id": r["month_id"], "date": r["date"], "bids": r["bids"], "wins": r["wins"]} for r in history
        ],
    }


def summarize(model: FittedModel, records, slots, slot_labels, courts, term, max_tickets=5, only_observed=True):
    by_pool = {}
    for r in records:
        by_pool.setdefault((r["weekday"], r["slot"], r["court"]), []).append(r)
    keys = sorted(by_pool) if only_observed else [
        (wd, slot, court) for wd in range(7) for slot in slots for court in courts
    ]
    slot_order = {slot: i for i, slot in enumerate(slots)}
    court_order = {court: i for i, court in enumerate(courts)}
    keys = [k for k in keys if k[1] in slot_order and k[2] in court_order]
    keys.sort(key=lambda k: (k[0], slot_order[k[1]], court_order[k[2]]))
    return [
        summarize_pool(model, wd, slot, slot_labels.get(slot, slot), court, term, by_pool.get((wd, slot, court), []),
                       max_tickets)
        for wd, slot, court in keys
    ]


# ---------------------------------------------------------------------------
# backtest
# ---------------------------------------------------------------------------

def backtest(records, slots, courts, half_life_months=12.0, min_train_months=2):
    """Rolling-origin evaluation: for each month, fit on earlier months only and
    score the predictions for that month."""
    months = sorted({r["month_id"] for r in records})
    rows = []
    total = {"n": 0, "log_loss": 0.0, "brier": 0.0, "base_log_loss": 0.0, "base_brier": 0.0,
             "expected": 0.0, "actual": 0}
    for i, month in enumerate(months):
        train = [r for r in records if r["month_id"] < month]
        test = [r for r in records if r["month_id"] == month and r["bids"] > 0
                and r["slot"] in slots and r["court"] in courts]
        if len({r["month_id"] for r in train}) < min_train_months or not test:
            continue
        model = fit(train, slots, courts, decay_weights(train, month, half_life_months))
        # naive baseline: per-ticket win rate of the training data
        train_bids = sum(r["bids"] for r in train) or 1
        rate = min(max(sum(r["wins"] for r in train) / train_bids, 0.02), 0.95)
        stats = {"n": 0, "log_loss": 0.0, "brier": 0.0, "base_log_loss": 0.0, "base_brier": 0.0,
                 "expected": 0.0, "actual": 0}
        for r in test:
            m, v = model.eta(r["weekday"], r["slot"], r["court"], term_of(r["date"]))
            p = min(max(predictive_win_probability(m, v, r["bids"]), 1e-4), 1 - 1e-4)
            q = min(max(1 - (1 - rate) ** r["bids"], 1e-4), 1 - 1e-4)
            y = 1 if r["wins"] else 0
            stats["n"] += 1
            stats["log_loss"] += -(y * math.log(p) + (1 - y) * math.log(1 - p))
            stats["brier"] += (p - y) ** 2
            stats["base_log_loss"] += -(y * math.log(q) + (1 - y) * math.log(1 - q))
            stats["base_brier"] += (q - y) ** 2
            stats["expected"] += p
            stats["actual"] += y
        for key in total:
            total[key] += stats[key]
        rows.append({
            "month_id": month,
            "pools": stats["n"],
            "expected_wins": round(stats["expected"], 2),
            "actual_wins": stats["actual"],
            "log_loss": round(stats["log_loss"] / stats["n"], 4),
            "brier": round(stats["brier"] / stats["n"], 4),
            "baseline_log_loss": round(stats["base_log_loss"] / stats["n"], 4),
        })
    n = total["n"]
    return {
        "months": rows,
        "pools": n,
        "expected_wins": round(total["expected"], 2),
        "actual_wins": total["actual"],
        "log_loss": round(total["log_loss"] / n, 4) if n else None,
        "brier": round(total["brier"] / n, 4) if n else None,
        "baseline_log_loss": round(total["base_log_loss"] / n, 4) if n else None,
        "baseline_brier": round(total["base_brier"] / n, 4) if n else None,
    }


def today_month() -> str:
    return date.today().strftime("%Y-%m")

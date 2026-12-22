"""NTU sports-venue rental system (rent.pe.ntu.edu.tw).

The venue schedule (who booked / won each court) is public, so pulling lottery
results needs no account and no login.  Ticket submission requires being
logged in as each rent account; that login is protected by Google reCAPTCHA,
so submission is done in the captain's own browser with the helper script from
``submission_helper_script`` (see the settings page), never by the server.
"""
from __future__ import annotations

import calendar
import json
import re
import time
from datetime import datetime, timedelta

import requests
import urllib3
from bs4 import BeautifulSoup

from .. import db
from ..team_config import get_config
from . import lottery_data as ld

BASE_URL = "https://rent.pe.ntu.edu.tw"
SCHEDULE_API_URL = f"{BASE_URL}/__/f/ScheduleVenues.php"
REQUEST_TIMEOUT = 20
USER_AGENT = "Mozilla/5.0 (compatible; TeamCourtManager/2.0; +court-schedule-sync)"
RESERVATION_MARKERS = ("預約", "reservation", "reserve")

# The rent site's TLS chain is incomplete on some hosts; we only read public data.
urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)


class RentSystemError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def venue_page_url(category_k: str) -> str:
    return f"{BASE_URL}/venues/?K={category_k}&SD=Y"


def _session(category_k):
    session = requests.Session()
    session.headers.update({
        "User-Agent": USER_AGENT,
        "X-Requested-With": "XMLHttpRequest",
        "Referer": venue_page_url(category_k),
    })
    return session


def _get_page(session, category_k):
    try:
        response = session.get(venue_page_url(category_k), verify=False, timeout=REQUEST_TIMEOUT)
    except requests.RequestException as error:
        raise RentSystemError("network_error", f"無法連線到台大場地租借系統：{error}") from error
    if response.status_code != 200:
        raise RentSystemError("http_error", f"場地租借系統回應 HTTP {response.status_code}。")
    return BeautifulSoup(response.text, "html.parser")


def discover_venues(category_k: str) -> list[dict]:
    """List the courts of a venue category, e.g. K=89 -> 排球場 1..7."""
    soup = _get_page(_session(category_k), category_k)
    venues = []
    for link in soup.select(".HVenuesMain a[v]"):
        sn = (link.get("v") or "").strip()
        label = link.get_text(strip=True)
        if sn.isdigit() and label:
            number = re.search(r"(\d+)\s*$", label)
            venues.append({"sn": sn, "label": label, "name": f"Court {number.group(1)}" if number else label})
    if not venues:
        raise RentSystemError("parse_error", "找不到場地清單，請確認場地類別代碼 (K) 是否正確。")
    return venues


def fetch_schedule(start_date: str, end_date: str, cfg=None, polite_delay=0.3):
    """Return booked lottery slots for the configured courts between two dates.

    Each item: {Date, Time, Court, Booked By, venue_sn}."""
    cfg = cfg or get_config()
    venue_cfg = cfg["venue"]
    category_k = venue_cfg["category_k"]
    sn_to_name = {v["sn"]: v["name"] for v in venue_cfg["venues"]}
    session = _session(category_k)
    soup = _get_page(session, category_k)
    token_box = soup.find("textarea", {"name": "SK"})
    env_token = token_box.text.strip() if token_box else ""
    if not env_token:
        raise RentSystemError("token_error", "無法取得場地系統的驗證資料，網站結構可能已變更。")

    start = datetime.strptime(start_date, "%Y-%m-%d")
    end = datetime.strptime(end_date, "%Y-%m-%d")
    results = []
    day = start
    while day <= end:
        sdmk = int(day.timestamp())
        payload = {
            "Fun": "Schedule",
            "VenuesSN": ",".join(sn_to_name.keys()),
            "OrderSource": "undefined",
            "BookingType": "",
            "OrderSN": "undefined",
            "OrderType": "CV",
            "SDMK": str(sdmk),
            "EDMK": str(sdmk + 86400),
            "ViewStatus": "undefined",
            "EnV": env_token,
        }
        try:
            response = session.post(SCHEDULE_API_URL, data=payload, verify=False, timeout=REQUEST_TIMEOUT)
            data = response.json()
        except (requests.RequestException, ValueError) as error:
            why = ("場地系統回的不是場地資料，可能在維護" if isinstance(error, ValueError)  # a requests JSON error is both kinds
                   else "連不上台大場地系統")
            raise RentSystemError("api_error", f"讀不到 {day.month}/{day.day} 的場地：{why}，晚點再試一次。") from error
        results.extend(parse_schedule_html(data.get("ScheduleList", ""), sn_to_name, venue_cfg))
        day += timedelta(days=1)
        if polite_delay:
            time.sleep(polite_delay)
    unique = {(r["Date"], r["Time"], r["Court"], r["Booked By"]): r for r in results}
    return sorted(unique.values(), key=lambda i: (i["Date"], i["Time"], i["Court"]))


def parse_schedule_html(html, sn_to_name, venue_cfg):
    soup = BeautifulSoup(html or "", "html.parser")
    keywords = venue_cfg.get("team_keywords") or []
    excludes = venue_cfg.get("exclude_keywords") or []
    ignore_reservation = venue_cfg.get("ignore_reservation", True)
    items = []
    for block in soup.find_all("div", class_="D"):
        date_str = block.get("d")
        sn = block.get("vs")
        if sn not in sn_to_name:
            continue
        for slot in block.find_all("div", class_="N"):
            classes = slot.get("class") or []
            if "E" not in classes:  # 'N1' = expired/empty
                continue
            title = slot.get("title") or ""
            if ignore_reservation and any(m.lower() in title.lower() for m in RESERVATION_MARKERS):
                continue
            if not ld.is_team_booking(title, keywords, excludes):
                continue
            match = re.search(r"\[\s*(\d{1,2})\s*~\s*(\d{1,2})", title)
            if not match:
                continue
            start_hour, end_hour = int(match.group(1)), int(match.group(2)) + 1
            booked_by = title.split("]")[-1].strip()
            items.append({
                "Date": date_str,
                "Time": f"{start_hour:02d}:00-{end_hour:02d}:00",
                "Court": sn_to_name[sn],
                "Booked By": booked_by,
                "venue_sn": sn,
            })
    # The site lists one entry per hour; merge consecutive hours of one booking.
    merged = {}
    for item in items:
        key = (item["Date"], item["Court"], item["Booked By"], ld.slot_for_time(item["Time"]))
        if key[3] is None:
            key = (item["Date"], item["Court"], item["Booked By"], item["Time"])
        if key in merged:
            first = merged[key]
            first["Time"] = f"{first['Time'][:5]}-{item['Time'][6:]}"
        else:
            merged[key] = dict(item)
    return sorted(merged.values(), key=lambda i: (i["Date"], i["Time"], i["Court"]))


def pull_month(month_id: str, source="scraper"):
    """Fetch a month from the rent site and store it as that month's results."""
    month = ld.normalize_month_id(month_id)
    year, mon = map(int, month.split("-"))
    last_day = calendar.monthrange(year, mon)[1]
    rows = fetch_schedule(f"{month}-01", f"{month}-{last_day:02d}")
    content = json.dumps(rows, ensure_ascii=False)
    if rows:
        db.upsert("court_status", {"month_id": month, "content": content}, on_conflict="month_id")
        db.insert("court_status_history", {"month_id": month, "content": content, "source": source})
        from .lottery_analysis import bump_version

        bump_version()
    return rows


# ---------------------------------------------------------------------------
# browser-side submission helper
# ---------------------------------------------------------------------------

def submission_plan(month_id: str) -> dict:
    """Per-account list of (date, venue SN, start hour) to select on the rent site."""
    cfg = get_config()
    plan = db.get_json(f"account_plan:{month_id}", None) or {}
    name_to_sn = {v["name"]: v["sn"] for v in cfg["venue"]["venues"]}
    slot_by_label = {s["label"]: s for s in cfg["venue"]["slots"]}
    accounts = []
    for account in cfg["lottery"]["accounts"]:
        tickets = []
        for item in (plan.get("accounts") or {}).get(account["label"], []):
            slot = slot_by_label.get(item.get("time"))
            sn = name_to_sn.get(item.get("court"))
            if not slot or not sn:
                continue
            tickets.append({
                "date": item.get("date"),
                "venue_sn": sn,
                "court": item.get("court"),
                "time": item.get("time"),
                "hours": list(range(slot["start_hour"], slot["end_hour"])),
            })
        accounts.append({
            "label": account["label"],
            "display_name": account.get("display_name", ""),
            "username": account.get("username", ""),
            "tickets": tickets,
        })
    return {"month_id": month_id, "accounts": accounts, "saved_at": plan.get("saved_at")}


HELPER_TEMPLATE = r"""(function(){
  /* 自動勾選投籤時段：請先以該帳號登入台大場地租借系統，進入「抽籤申請」的場地時段頁面再執行。
     這個小工具只會幫你點選時段，送出前請自行確認並按下網站的送出按鈕。 */
  var plan = __PLAN__;
  var picked = 0, missing = [];
  function hourOf(v){ var m = String(v||'').match(/(\d{1,2})/); return m ? parseInt(m[1],10) : -1; }
  plan.tickets.forEach(function(t){
    var blocks = document.querySelectorAll("div.D[vs='"+t.venue_sn+"']");
    var block = null;
    blocks.forEach(function(b){ if ((b.getAttribute('d')||'').indexOf(t.date) === 0) block = b; });
    if (!block) { missing.push(t.date+' '+t.court+'（頁面上找不到這天，請先切到正確的週次）'); return; }
    var hit = 0;
    block.querySelectorAll("a.S[s='Y']").forEach(function(a){
      var vals = String(a.getAttribute('v')||'').split(',').map(hourOf);
      var text = hourOf((a.textContent||'').trim());
      var hours = vals.concat([text]);
      if (t.hours.some(function(h){ return hours.indexOf(h) >= 0; }) && !a.classList.contains('This')) { a.click(); hit++; }
    });
    if (hit) picked++; else missing.push(t.date+' '+t.time+' '+t.court+'（時段不可選或已勾選）');
  });
  alert('帳號 '+plan.label+'：已勾選 '+picked+' / '+plan.tickets.length+' 個時段。' + (missing.length ? '\n\n未處理：\n'+missing.join('\n') : '\n\n請檢查後按網站的送出按鈕。'));
})();"""


def submission_helper_script(account_plan: dict) -> str:
    compact = {"label": account_plan["label"], "tickets": account_plan["tickets"]}
    return HELPER_TEMPLATE.replace("__PLAN__", json.dumps(compact, ensure_ascii=False))

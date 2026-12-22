"""End-to-end smoke test against a throwaway data directory.

Run: py -m unittest tests/test_smoke.py
"""
import os
import sys
import tempfile
import unittest
from pathlib import Path

TMP = tempfile.mkdtemp(prefix="vbt-test-")
os.environ.update({
    "VBT_DATA_DIR": TMP,
    "VBT_EMBEDDED_SCHEDULER": "0",
    "VBT_BOOTSTRAP_ADMIN_ENABLED": "0",
    "VBT_BOOTSTRAP_ADMIN_USERNAME": "",
    "VBT_BOOTSTRAP_ADMIN_PASSWORD": "",
})
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from vbt import create_app  # noqa: E402
from vbt.services import lottery_model as lm  # noqa: E402


class SmokeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = create_app()
        cls.client = cls.app.test_client()

    def csrf(self):
        return {"X-CSRF-Token": self.client.get("/api/me").json["csrf_token"]}

    def test_flow(self):
        c = self.client
        me = c.get("/api/me").json
        self.assertTrue(me["needs_setup"])
        self.assertEqual(c.get("/").status_code, 200)

        # state-changing request without CSRF token is rejected
        self.assertEqual(c.post("/api/register", json={"username": "x", "password": "Abcdefg1"}).status_code, 400)
        # weak password rejected
        r = c.post("/api/register", json={"username": "cap", "password": "short"}, headers=self.csrf())
        self.assertEqual(r.status_code, 400)
        # first account becomes captain
        r = c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=self.csrf())
        self.assertEqual(r.status_code, 200, r.json)
        r = c.post("/api/login", json={"username": "cap", "password": "Captain123"}, headers=self.csrf())
        self.assertEqual(r.status_code, 200)
        self.assertEqual(c.get("/api/me").json["user"]["role"], "captain")

        # settings round trip + validation
        settings = c.get("/api/settings").json["config"]
        settings["team"]["name"] = "測試系隊"
        settings["team"]["accent_color"] = "javascript:alert(1)"
        saved = c.post("/api/settings", json=settings, headers=self.csrf()).json["config"]
        self.assertEqual(saved["team"]["name"], "測試系隊")
        self.assertRegex(saved["team"]["accent_color"], r"^#[0-9a-fA-F]{6}$")
        self.assertIn("測試系隊", c.get("/").data.decode())
        # what can't be kept is told, not dropped while saying "saved"
        for path, value, tab in ((("venue", "slots"), [{"start_hour": 20, "end_hour": 18}], "venue"),
                                 (("venue", "slots"), [{"start_hour": 18, "end_hour": 21}, {"start_hour": 20, "end_hour": 22}], "venue"),
                                 (("google", "client_id"), "abc", "google")):
            wrong = c.get("/api/settings").json["config"]
            wrong[path[0]][path[1]] = value
            answer = c.post("/api/settings", json=wrong, headers=self.csrf())
            self.assertEqual((answer.status_code, answer.json["tab"]), (400, tab))
        self.assertEqual(c.get("/api/settings").json["config"], saved)

        # second user must wait for approval and cannot see captain APIs
        c.post("/api/logout", headers=self.csrf())
        r = c.post("/api/register", json={"username": "member", "password": "Member1234"}, headers=self.csrf())
        self.assertEqual(r.status_code, 200)
        r = c.post("/api/login", json={"username": "member", "password": "Member1234"}, headers=self.csrf())
        self.assertNotEqual(r.status_code, 200)
        self.assertEqual(c.get("/api/settings").status_code, 401)

        # dashboard works with no history
        c.post("/api/login", json={"username": "cap", "password": "Captain123"}, headers=self.csrf())
        r = c.get("/api/lottery_dashboard?target_month=2027-01")
        self.assertEqual(r.status_code, 200)
        self.assertIn("semester", r.json)

    def test_zz_attendance_and_board(self):
        from datetime import date, timedelta
        c = self.app.test_client()
        csrf = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda u, p: c.post("/api/login", json={"username": u, "password": p}, headers=csrf())  # noqa: E731
        for name in ("active1", "retired1"):
            c.post("/api/register", json={"username": name, "password": "Member1234"}, headers=csrf())
        if login("cap", "Captain123").status_code != 200:  # test_flow may not have run first
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf())
            self.assertEqual(login("cap", "Captain123").status_code, 200)
        pending = {u["username"]: u["id"] for u in c.get("/api/pending_users").json}
        for name in ("active1", "retired1"):
            c.post("/api/approve_user", json={"user_id": pending[name], "action": "approve"}, headers=csrf())
        r = c.post("/api/update_member_type", json={"user_id": pending["retired1"], "member_type": "retired"},
                   headers=csrf())
        self.assertEqual(r.status_code, 200)
        to_saturday = (5 - date.today().weekday()) % 7
        ahead = to_saturday if to_saturday in (1, 2) else 3  # leave is open for this week only, until Saturday
        day = (date.today() + timedelta(days=ahead)).isoformat()
        off_day = (date.today() + timedelta(days=ahead + 1)).isoformat()
        # practice calendar: captain marks the days; everyone (even logged out) can read it
        r = c.put(f"/api/practice_calendar/{day}", json={"practice": True}, headers=csrf())
        self.assertEqual((r.status_code, r.json["start_min"], r.json["end_min"]), (200, 18 * 60, 22 * 60))
        self.assertEqual(c.put(f"/api/practice_calendar/{off_day}", json={"practice": False},
                               headers=csrf()).status_code, 200)
        self.assertEqual(c.put(f"/api/practice_calendar/{day}", json={"practice": True, "start": "20:00",
                                                                     "end": "19:00"}, headers=csrf()).status_code, 400)
        far = (date.today() + timedelta(days=80)).isoformat()
        self.assertEqual(c.put(f"/api/practice_calendar/{far}", json={"practice": True}, headers=csrf()).status_code, 400)
        cal = c.get(f"/api/practice_calendar?month={day[:7]}").json
        self.assertTrue(cal["configured"] and cal["editable"])
        self.assertTrue(next(d for d in cal["days"] if d["date"] == day)["practice"])

        c.post("/api/logout", headers=csrf())
        self.assertEqual(c.get(f"/api/practice_calendar?month={day[:7]}").status_code, 200)
        self.assertEqual(c.put(f"/api/practice_calendar/{day}", json={"practice": True}, headers=csrf()).status_code, 401)
        login("active1", "Member1234")
        self.assertIn(day, [d["date"] for d in c.get("/api/practice_calendar/upcoming").json])
        r = c.post("/api/attendance", json={"date": off_day, "start": "18:00", "end": "19:00", "reason": "x"},
                   headers=csrf())
        self.assertEqual(r.status_code, 400)  # no practice that day
        r = c.post("/api/attendance", json={"date": day, "start": "18:00", "end": "19:00"}, headers=csrf())
        self.assertEqual(r.status_code, 400)  # reason required for leave
        r = c.post("/api/attendance", json={"date": day, "start": "19:00", "end": "18:30", "reason": "x"},
                   headers=csrf())
        self.assertEqual(r.status_code, 400)  # end before start
        r = c.post("/api/attendance", json={"date": day, "start": "18:30", "end": "19:30", "reason": "期中考",
                                            "private": True}, headers=csrf())
        self.assertEqual(r.status_code, 200)
        # an overlapping range replaces the old one (the newest choice wins) ...
        r = c.post("/api/attendance", json={"date": day, "start": "19:00", "end": "20:15", "reason": "期中考",
                                            "private": True}, headers=csrf()).json
        self.assertEqual((r["start_min"], r["end_min"]), (19 * 60, 20 * 60 + 15))
        # ... shrinking works too: 19:00-20:15 -> 19:00-19:30
        r = c.post("/api/attendance", json={"date": day, "start": "19:00", "end": "19:30", "reason": "期中考",
                                            "private": True}, headers=csrf()).json
        self.assertEqual((r["start_min"], r["end_min"]), (19 * 60, 19 * 60 + 30))
        # a range that only touches it is joined: 19:30-20:00 -> 19:00-20:00
        r = c.post("/api/attendance", json={"date": day, "start": "19:30", "end": "20:00", "reason": "期中考"},
                   headers=csrf()).json
        self.assertEqual((r["start_min"], r["end_min"]), (19 * 60, 20 * 60))
        mine = [x for x in c.get("/api/attendance").json if x["username"] == "active1" and x["date"] == day]
        self.assertEqual(len(mine), 1)
        # times outside the window are clamped
        r = c.post("/api/attendance", json={"date": day, "start": "21:30", "end": "23:59", "reason": "趕車"},
                   headers=csrf()).json
        self.assertEqual(r["end_min"], 22 * 60)
        self.assertEqual(c.get("/api/attendance/roster").status_code, 403)
        # every leave is also a comment under that day's 練球文 (created on demand, [W..] or date title)
        practice_id = r["post_id"]
        practice = c.get(f"/api/posts/{practice_id}").json
        self.assertEqual((practice["category"], practice["auto"], practice["event_date"]), ("practice", True, day))
        self.assertIn("18:00-22:00", practice["body"])
        leave_comments = [x for x in practice["comments"] if x["attendance_id"]]
        self.assertEqual(len(leave_comments), 2)  # replaced / joined ranges replaced their comments
        self.assertTrue(any("原因只給隊長" in x["body"] for x in leave_comments))
        self.assertFalse(any("期中考" in x["body"] for x in leave_comments))  # private reason not in the comment
        # the home page's pinned practice card is that same post, picked by date (upcoming days only)
        pinned = c.get(f"/api/posts/next_practice?date={day}").json
        self.assertEqual((pinned["date"], pinned["post"]["id"]), (day, practice_id))
        self.assertEqual(len([x for x in pinned["post"]["comments"] if x["attendance_id"]]), 2)
        self.assertEqual(c.get(f"/api/posts/next_practice?date={off_day}").status_code, 400)
        self.assertIsNotNone(c.get("/api/posts/next_practice").json["post"])
        # FB-style post: no title / category / date, first line becomes the title
        mine = c.post("/api/posts", json={"body": "週五要帶球\n記得帶水"}, headers=csrf())
        self.assertEqual(mine.status_code, 201)
        self.assertEqual((mine.json["title"], mine.json["category"]), ("週五要帶球", "other"))
        self.assertEqual(c.post("/api/posts", json={"body": "  "}, headers=csrf()).status_code, 400)
        post = mine.json

        c.post("/api/logout", headers=csrf())
        login("retired1", "Member1234")
        self.assertEqual(c.get("/api/me").json["user"]["member_type"], "retired")
        r = c.post("/api/attendance", json={"date": day, "start": "20:00", "end": "22:00"}, headers=csrf())
        self.assertEqual(r.status_code, 200)  # retired: "I'm coming", no reason needed
        self.assertEqual(r.json["post_id"], practice_id)
        leaves = [a for a in c.get("/api/attendance").json if a["username"] == "active1"]
        self.assertEqual(len(leaves), 2)
        self.assertTrue(all(a["reason"] == "" for a in leaves if a["private"]))  # private reason hidden
        self.assertEqual(c.delete(f"/api/attendance/{leaves[0]['id']}", headers=csrf()).status_code, 403)
        self.assertEqual(c.delete(f"/api/posts/{post['id']}", headers=csrf()).status_code, 403)
        commented = c.post(f"/api/posts/{post['id']}/comments", json={"body": "收到"}, headers=csrf())
        self.assertEqual(commented.status_code, 201)
        self.assertEqual(commented.json["comments"][-1]["body"], "收到")
        self.assertEqual(c.post(f"/api/posts/{post['id']}/comments", json={"body": ""}, headers=csrf()).status_code, 400)
        foreign = c.get(f"/api/posts/{practice_id}").json["comments"][0]
        self.assertFalse(foreign["can_delete"])
        self.assertEqual(c.delete(f"/api/post_comments/{foreign['id']}", headers=csrf()).status_code, 403)

        c.post("/api/logout", headers=csrf())
        login("cap", "Captain123")
        roster = c.get(f"/api/attendance/roster?date={day}").json
        self.assertEqual(roster["window"], {"start_min": 18 * 60, "end_min": 22 * 60})
        members = {m["username"]: m for m in roster["members"]}
        self.assertEqual([(r["start_min"], r["end_min"]) for r in members["active1"]["ranges"]],
                         [(19 * 60, 20 * 60), (21 * 60 + 30, 22 * 60)])
        self.assertEqual(members["active1"]["ranges"][0]["reason"], "期中考")  # captain sees private reason
        self.assertEqual(members["retired1"]["member_type"], "retired")
        self.assertEqual(len(c.get(f"/api/posts/{post['id']}").json["comments"]), 1)
        # captain deletes a leave comment -> the leave itself is cancelled too
        leave_comment = next(x for x in c.get(f"/api/posts/{practice_id}").json["comments"] if x["attendance_id"])
        self.assertEqual(c.delete(f"/api/post_comments/{leave_comment['id']}", headers=csrf()).status_code, 200)
        ids = [a["id"] for a in c.get("/api/attendance").json]
        self.assertNotIn(leave_comment["attendance_id"], ids)
        self.assertEqual(c.delete(f"/api/posts/{post['id']}", headers=csrf()).status_code, 200)
        self.assertEqual(c.get(f"/api/posts/{practice_id}").status_code, 200)

        # matches on the calendar: each gets a 比賽文; from 10 days before it shows on the home page
        soon = (date.today() + timedelta(days=5)).isoformat()
        later = (date.today() + timedelta(days=25)).isoformat()
        self.assertEqual(c.post("/api/cup_matches", json={"date": soon, "cup": ""}, headers=csrf()).status_code, 400)
        self.assertEqual(c.post("/api/cup_matches", json={"date": soon, "cup": "大電盃", "time": "25:99"},
                                headers=csrf()).status_code, 400)
        match = c.post("/api/cup_matches", json={"date": soon, "cup": "大電盃", "time": "13:00", "opponent": "機械系"},
                       headers=csrf()).json
        far_match = c.post("/api/cup_matches", json={"date": later, "cup": "台大盃"}, headers=csrf()).json
        match_post = c.get(f"/api/posts/{match['post_id']}").json
        self.assertEqual((match_post["category"], match_post["auto"], match_post["title"]), ("match", True, "大電盃 vs 機械系"))
        self.assertIn("13:00", match_post["body"])
        cal = c.get(f"/api/practice_calendar?month={soon[:7]}").json
        self.assertEqual(next(d for d in cal["days"] if d["date"] == soon)["matches"][0]["cup"], "大電盃")
        upcoming = c.get("/api/posts/upcoming_matches").json
        self.assertEqual([u["match"]["id"] for u in upcoming], [match["id"]])  # 25 days out: not yet
        general = c.get("/api/posts?category=general").json["posts"]
        self.assertFalse(any(p["auto"] for p in general))  # 最新貼文 never shows auto posts
        c.put(f"/api/cup_matches/{match['id']}", json={"opponent": "化工系"}, headers=csrf())
        self.assertEqual(c.get(f"/api/posts/{match['post_id']}").json["title"], "大電盃 vs 化工系")
        c.post(f"/api/posts/{match['post_id']}/comments", json={"body": "加油！"}, headers=csrf())
        self.assertEqual(c.delete(f"/api/cup_matches/{match['id']}", headers=csrf()).status_code, 200)
        self.assertEqual(c.get(f"/api/posts/{match['post_id']}").status_code, 404)  # post (and comments) gone
        c.delete(f"/api/cup_matches/{far_match['id']}", headers=csrf())
        # a friendly takes part of the evening: only an overlapping one is stopped, and "again" lets it through
        friendly = {"date": later, "friendly": True, "time": "19:00", "end_time": "20:30", "opponent": "化工系"}
        self.assertEqual(c.post("/api/cup_matches", json={**friendly, "end_time": "18:30"}, headers=csrf()).status_code, 400)
        first = c.post("/api/cup_matches", json=friendly, headers=csrf())
        self.assertEqual((first.status_code, first.json["cup"], first.json["end_time"]), (201, "友誼賽", "20:30"))
        clash = c.post("/api/cup_matches", json={**friendly, "time": "20:00", "end_time": "21:00"}, headers=csrf())
        self.assertEqual((clash.status_code, clash.json["code"]), (409, "friendly_taken"))
        after = c.post("/api/cup_matches", json={**friendly, "time": "20:30", "end_time": "22:00"}, headers=csrf())
        self.assertEqual(after.status_code, 201)
        self.assertEqual(c.put(f"/api/cup_matches/{first.json['id']}", json={"end_time": "21:00"}, headers=csrf()).status_code, 409)
        for made in (first, after):
            c.delete(f"/api/cup_matches/{made.json['id']}", headers=csrf())

        # first week of the semester (weeks run Sunday..Saturday; 16 weeks, then 寒訓 / 暑訓)
        info = c.put("/api/practice_calendar/semester_start", json={"date": "2025-09-10"}, headers=csrf()).json
        self.assertEqual(info["set"], "2025-09-07")  # the Sunday of that week
        weeks = {d["date"]: d["week"] for d in c.get("/api/practice_calendar?month=2025-12").json["days"]}
        self.assertEqual((weeks["2025-12-27"], weeks["2025-12-28"]), ("W16", "寒訓"))
        weeks = {d["date"]: d["week"] for d in c.get("/api/practice_calendar?month=2025-09").json["days"]}
        self.assertEqual((weeks["2025-09-06"], weeks["2025-09-07"], weeks["2025-09-14"]), ("暑訓", "W1", "W2"))
        c.put("/api/practice_calendar/semester_start", json={"date": "2025-09-14"}, headers=csrf())  # replaces it
        weeks = {d["date"]: d["week"] for d in c.get("/api/practice_calendar?month=2025-09").json["days"]}
        self.assertEqual((weeks["2025-09-13"], weeks["2025-09-14"]), ("暑訓", "W1"))
        self.assertEqual(c.put("/api/practice_calendar/semester_start", json={"date": "x"}, headers=csrf()).status_code, 400)

        c.post("/api/logout", headers=csrf())
        self.assertEqual(c.post("/api/cup_matches", json={"date": soon, "cup": "x"}, headers=csrf()).status_code, 401)
        self.assertIn(c.put("/api/practice_calendar/semester_start", json={"date": "2025-09-10"},
                            headers=csrf()).status_code, (401, 403))
        # members can only look: practice days, matches and the first week are captain-only
        login("active1", "Member1234")
        self.assertEqual(c.get(f"/api/practice_calendar?month={soon[:7]}").status_code, 200)
        self.assertEqual(c.post("/api/cup_matches", json={"date": soon, "cup": "x"}, headers=csrf()).status_code, 403)
        self.assertEqual(c.put(f"/api/cup_matches/{far_match['id']}", json={"cup": "x"}, headers=csrf()).status_code, 403)
        self.assertEqual(c.delete(f"/api/cup_matches/{far_match['id']}", headers=csrf()).status_code, 403)
        self.assertEqual(c.put("/api/practice_calendar/semester_start", json={"date": "2025-09-10"},
                               headers=csrf()).status_code, 403)
        self.assertEqual(c.put(f"/api/practice_calendar/{soon}", json={"practice": True}, headers=csrf()).status_code, 403)
        c.post("/api/logout", headers=csrf())
        self.assertEqual(c.get(f"/api/posts/{practice_id}").status_code, 404)  # members-only

    def test_static_files_are_compressed_and_cached(self):
        import gzip
        c = self.app.test_client()
        plain = c.get("/static/theme.css?v=1")
        packed = c.get("/static/theme.css?v=1", headers={"Accept-Encoding": "gzip"})
        again = c.get("/static/theme.css?v=1", headers={"Accept-Encoding": "gzip"})
        self.assertNotIn("Content-Encoding", plain.headers)
        self.assertEqual(packed.headers["Content-Encoding"], "gzip")
        self.assertEqual(gzip.decompress(packed.data), plain.data)
        self.assertEqual(again.data, packed.data)
        self.assertIn("immutable", packed.headers["Cache-Control"])
        self.assertEqual(c.get("/static/theme.css?v=1", headers={
            "Accept-Encoding": "gzip", "If-None-Match": packed.headers["ETag"]}).status_code, 304)
        # without a version in the address the file must be checked every time
        self.assertNotIn("immutable", c.get("/static/theme.css").headers.get("Cache-Control", ""))
        # private answers are never compressed or cached
        me = c.get("/api/me", headers={"Accept-Encoding": "gzip"})
        self.assertNotIn("Content-Encoding", me.headers)
        self.assertEqual(me.headers["Cache-Control"], "no-store")

    def test_zz_menu_is_not_overwritten_by_an_old_page(self):
        c = self.client
        c.post("/api/login", json={"username": "cap", "password": "Captain123"}, headers=self.csrf())
        before = c.get("/api/practice_menu").json

        def save(name, rev):
            return c.post("/api/practice_menu", json={**before, "first_half": [{"name": name}], "rev": rev}, headers=self.csrf())

        first = save("先改的", before["rev"])
        self.assertEqual(first.status_code, 200)
        late = save("舊頁面", before["rev"])
        self.assertEqual((late.status_code, late.json["practice_menu"]["first_half"][0]["name"]), (409, "先改的"))
        self.assertEqual(c.get("/api/practice_menu").json["first_half"][0]["name"], "先改的")
        c.post("/api/practice_menu", json={**before, "rev": first.json["practice_menu"]["rev"]}, headers=self.csrf())

    def test_zz_menu_import_keeps_the_library_when_it_fails(self):
        import io
        import logging
        from unittest import mock
        from vbt import db
        c = self.client
        c.post("/api/login", json={"username": "cap", "password": "Captain123"}, headers=self.csrf())

        def send(text, replace):
            return c.post("/api/menu_data/import", headers=self.csrf(), data={
                "file": (io.BytesIO(text.encode("utf-8-sig")), "m.csv"), "replace": replace})

        def names():
            return [row["name"] for row in db.select("menu_drills", "*", order_by="id")]

        self.assertEqual(send("name,people_count\n舊的,2-4 人\n", "true").status_code, 200)
        self.assertEqual(names(), ["舊的"])
        self.assertEqual(db.select_one("menu_drills")["people_count"], 2)
        # a file that cannot be read, or a write that breaks, leaves the library alone
        self.assertEqual(send("foo,bar\n1,2\n", "true").status_code, 400)
        logging.disable(logging.CRITICAL)  # the broken write below is on purpose
        self.addCleanup(logging.disable, logging.NOTSET)
        with mock.patch("vbt.blueprints.content.db.insert", side_effect=RuntimeError("disk")):
            try:
                self.assertEqual(send("name\n新的\n", "true").status_code, 500)
            except RuntimeError:
                pass
        self.assertEqual(names(), ["舊的"])
        self.assertEqual(send("name\n新的\n", "true").status_code, 200)
        self.assertEqual(names(), ["新的"])
        self.assertEqual(send("name\n再一個\n", "false").status_code, 200)
        self.assertEqual(names(), ["新的", "再一個"])
        row = c.get("/api/menu_data").json["rows"][0]
        self.assertEqual((row["focuses"], row["court_modes"], row["fatigue_levels"], row["difficulty_levels"]), ([], [], [], []))
        self.assertEqual(c.post("/api/menu_data", json={"name": "表單新增", "court_modes": "有場"}, headers=self.csrf()).status_code, 200)
        row = next(r for r in c.get("/api/menu_data").json["rows"] if r["name"] == "表單新增")
        self.assertEqual((row["court_modes"], row["complexities"], row["difficulty_levels"]), (["有場"], [], []))

    def test_model_recovers_competition(self):
        """Simulated pools with a known number of competing tickets."""
        import random
        rng = random.Random(1)
        truth = {("slot1", "Court 4"): 3.0, ("slot2", "Court 4"): 12.0}
        records = []
        for month in range(1, 13):
            for day in range(4):
                for (slot, court), base in truth.items():
                    bids = rng.randint(1, 4)
                    win = rng.random() < bids / (bids + base)
                    records.append({"month_id": f"2025-{month:02d}", "date": f"2025-{month:02d}-{day + 1:02d}",
                                    "weekday": 0, "slot": slot, "court": court, "bids": bids, "wins": int(win)})
        model = lm.fit(records, ["slot1", "slot2"], ["Court 4"], [1.0] * len(records))
        term = lm.term_of("2025-06-01")
        low = model.eta(0, "slot1", "Court 4", term)[0]
        high = model.eta(0, "slot2", "Court 4", term)[0]
        self.assertLess(low, high)  # busier slot has more competition


    def test_zz_posts_images_and_google(self):
        import io
        from unittest import mock

        from PIL import Image

        from vbt import db as vdb
        from vbt.services import google, posts as post_svc

        c = self.app.test_client()
        csrf = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda u, p: c.post("/api/login", json={"username": u, "password": p}, headers=csrf())  # noqa: E731
        if login("cap", "Captain123").status_code != 200:
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf())
            self.assertEqual(login("cap", "Captain123").status_code, 200)
        for name in ("poster1", "poster2"):
            c.post("/api/logout", headers=csrf())
            c.post("/api/register", json={"username": name, "password": "Member1234"}, headers=csrf())
            login("cap", "Captain123")
        for user in c.get("/api/pending_users").json:
            if user["username"] in ("poster1", "poster2"):
                c.post("/api/approve_user", json={"user_id": user["id"], "action": "approve"}, headers=csrf())

        # security headers
        page = c.get("/")
        self.assertIn("default-src 'self'", page.headers.get("Content-Security-Policy", ""))
        self.assertIn("object-src 'none'", page.headers["Content-Security-Policy"])

        # Google endpoints are captain-only; a forged callback is refused
        self.assertEqual(c.get("/api/google/status").status_code, 200)
        r = c.get("/google/callback?state=forged&code=x")
        self.assertIn("google_error", r.headers["Location"])
        r = c.get("/google/connect")  # not configured yet -> back to the site with an error
        self.assertIn("google_error", r.headers["Location"])

        c.post("/api/logout", headers=csrf())
        login("poster1", "Member1234")
        self.assertEqual(c.get("/api/google/status").status_code, 403)
        r = c.post("/api/posts", json={"category": "practice", "title": "x", "event_date": "2026-01-01"}, headers=csrf())
        self.assertEqual(r.status_code, 400)  # 練球文 is auto / captain only
        r = c.post("/api/posts", json={"category": "match", "title": "", "event_date": "2026-01-01"}, headers=csrf())
        self.assertEqual(r.status_code, 400)  # nothing written, no photos
        r = c.post("/api/posts", json={"category": "trip", "title": "隊遊", "event_date": "2026-02-03",
                                       "end_date": "2026-02-01"}, headers=csrf())
        self.assertEqual(r.status_code, 400)  # end before start
        r = c.post("/api/posts", json={
            "category": "match", "title": "大電盃 <b>決賽</b>", "event_date": "2025-11-30", "visibility": "members",
            "body": "100% 拚了", "videos": ["https://youtu.be/dQw4w9WgXcQ", "https://evil.example/x"]}, headers=csrf())
        self.assertEqual(r.status_code, 201, r.json)
        match_post = r.json
        self.assertEqual(match_post["videos"], ["dQw4w9WgXcQ"])
        public = c.post("/api/posts", json={"category": "trip", "title": "墾丁隊遊", "event_date": "2026-07-01",
                                            "end_date": "2026-07-03", "visibility": "public"}, headers=csrf()).json

        # photos: EXIF/GPS stripped, fake images rejected
        img = Image.new("RGB", (800, 600), "orange")
        exif = Image.Exif()
        exif[0x010F] = "PhoneMaker"
        exif[0x8825] = {1: "N", 2: (25.0, 1.0, 0.0), 3: "E", 4: (121.0, 32.0, 0.0)}
        raw = io.BytesIO()
        img.save(raw, "JPEG", exif=exif)
        self.assertIn(b"PhoneMaker", raw.getvalue())
        files = {"file": [(io.BytesIO(raw.getvalue()), "IMG_1.jpg"), (io.BytesIO(b"<svg onload=alert(1)>"), "x.jpg")]}
        r = c.post(f"/api/posts/{match_post['id']}/photos", data=files, headers=csrf(),
                   content_type="multipart/form-data")
        self.assertEqual(r.json["saved"], 1)
        self.assertEqual(len(r.json["rejected"]), 1)
        photo_url = r.json["post"]["photos"][0]["url"]
        stored = c.get(photo_url)
        self.assertEqual(stored.status_code, 200)
        self.assertNotIn(b"PhoneMaker", stored.data)
        self.assertFalse(Image.open(io.BytesIO(stored.data)).getexif())
        c.post(f"/api/posts/{public['id']}/photos", data={"file": [(io.BytesIO(raw.getvalue()), "p.jpg")]},
               headers=csrf(), content_type="multipart/form-data")

        # search (LIKE wildcards are escaped), archive counts
        self.assertEqual(c.get("/api/posts?q=100%").json["total"], 1)
        self.assertEqual(c.get("/api/posts?q=%25%25").json["total"], 0)
        self.assertEqual(c.get("/api/posts?category=trip&year=2026&month=7").json["total"], 1)
        self.assertIn("2025", c.get("/api/posts/archive").json["years"])

        # someone else can't edit or delete; the captain can
        c.post("/api/logout", headers=csrf())
        login("poster2", "Member1234")
        self.assertFalse(c.get(f"/api/posts/{match_post['id']}").json["can_edit"])
        self.assertEqual(c.put(f"/api/posts/{match_post['id']}", json={**match_post, "title": "hack"},
                               headers=csrf()).status_code, 403)
        self.assertEqual(c.delete(f"/api/posts/{match_post['id']}", headers=csrf()).status_code, 403)

        # logged out: only public posts and public photos
        c.post("/api/logout", headers=csrf())
        listing = c.get("/api/posts").json
        self.assertEqual([p["title"] for p in listing["posts"]], ["墾丁隊遊"])
        self.assertEqual(c.get(f"/api/posts/{match_post['id']}").status_code, 404)
        self.assertEqual(c.get(photo_url).status_code, 404)
        self.assertEqual(c.get(listing["posts"][0]["photos"][0]["url"]).status_code, 200)
        self.assertEqual(c.post("/api/posts", json={"category": "match", "title": "x", "event_date": "2026-01-01"},
                                headers=csrf()).status_code, 401)

        login("cap", "Captain123")
        r = c.put(f"/api/posts/{match_post['id']}", json={**match_post, "title": "大電盃決賽"}, headers=csrf())
        self.assertEqual(r.json["title"], "大電盃決賽")

        # automatic practice post: once per day, editable afterwards
        first = post_svc.create_practice_post("2026-03-02")
        self.assertEqual(first["category"], "practice")
        self.assertTrue(first["auto"])
        self.assertIsNone(post_svc.create_practice_post("2026-03-02"))
        self.assertEqual(c.post("/api/posts/practice_now", json={"date": "2026-03-02"}, headers=csrf()).json["id"],
                         first["id"])

        # YouTube playlist sync: new videos added once, private/deleted skipped
        settings = c.get("/api/settings").json["config"]
        settings["google"]["youtube_playlists"] = [{"playlist_id": "https://www.youtube.com/playlist?list=PLtest1234567",
                                                    "section_title": "比賽影片"}]
        saved = c.post("/api/settings", json=settings, headers=csrf()).json["config"]
        self.assertEqual(saved["google"]["youtube_playlists"][0]["playlist_id"], "PLtest1234567")
        items = [{"snippet": {"title": "大電盃 G1"}, "contentDetails": {"videoId": "abcdefghijk",
                                                                       "videoPublishedAt": "2026-03-01T10:00:00Z"}},
                 {"snippet": {"title": "Private video"}, "contentDetails": {"videoId": "zzzzzzzzzzz"}}]
        with mock.patch.object(google, "_playlist_items", return_value=items), \
                mock.patch.object(google, "get_secret", return_value="key"):
            self.assertEqual(google.sync_youtube()["added"], 1)
            self.assertEqual(google.sync_youtube()["added"], 0)
        self.assertEqual(len(vdb.select("videos", "id", [("eq", "yt_video_id", "abcdefghijk")])), 1)

        # Drive queue only fills while backup is on, and post docs escape user text
        google.enqueue("post_doc", str(match_post["id"]), "x", "y")
        self.assertEqual(vdb.select("drive_sync", "id"), [])
        vdb.update("posts", {"body": "<script>alert(1)</script>"}, [("eq", "id", public["id"])])
        doc = post_svc.post_as_html(public["id"])
        self.assertIn("&lt;script&gt;", doc)
        self.assertNotIn("<script>", doc)

        # with Drive on: photos + a Google Doc per post are uploaded; failures retry, edits replace the doc
        settings = c.get("/api/settings").json["config"]
        settings["google"]["drive_enabled"] = True
        c.post("/api/settings", json=settings, headers=csrf())
        uploads, trashed = [], []

        def fake_upload(content, name, mime, folder_id, convert_to=None):
            uploads.append((name, folder_id, convert_to))
            return f"drive-{len(uploads)}"

        with mock.patch.object(google, "mirror_enabled", return_value=True), \
                mock.patch.object(google, "ensure_folder", side_effect=lambda path: "folder:" + path), \
                mock.patch.object(google, "upload_bytes", side_effect=fake_upload), \
                mock.patch.object(google, "trash_file", side_effect=trashed.append), \
                mock.patch.object(google, "kick"):
            queued = post_svc.backfill_drive()
            self.assertGreaterEqual(queued, 4)
            self.assertEqual(google.process_queue(50), queued)
            docs = [u for u in uploads if u[2] == google.DOC_MIME]
            self.assertTrue(any("貼文/比賽/2025" in u[1] for u in docs))
            self.assertTrue(any(u[1].startswith("folder:貼文/隊遊/2026/") for u in uploads if u[2] is None))
            self.assertEqual(post_svc.backfill_drive(), 0)  # nothing new
            post_svc.queue_post(public["id"])  # edited post -> new doc, old one trashed
            google.process_queue(10)
            self.assertEqual(len(trashed), 1)
        self.assertEqual(google.queue_stats()["pending"], 0)

        self.assertEqual(c.delete(f"/api/posts/{match_post['id']}", headers=csrf()).status_code, 200)
        self.assertEqual(c.get(photo_url).status_code, 404)

    def test_zz_photos_only_on_drive(self):
        import io
        from types import SimpleNamespace
        from unittest import mock

        from PIL import Image

        from vbt import config as vconfig
        from vbt import db as vdb
        from vbt.services import google

        c = self.app.test_client()
        csrf = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        if c.post("/api/login", json={"username": "cap", "password": "Captain123"}, headers=csrf()).status_code != 200:
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf())
            c.post("/api/login", json={"username": "cap", "password": "Captain123"}, headers=csrf())

        def jpeg(color):
            buf = io.BytesIO()
            Image.new("RGB", (1200, 900), color).save(buf, "JPEG")
            return buf.getvalue()

        # a photo uploaded while photos are still on the server
        r = c.post("/api/upload-photo", data={"file": [(io.BytesIO(jpeg("red")), "old.jpg")]}, headers=csrf(),
                   content_type="multipart/form-data")
        self.assertEqual(r.status_code, 200)
        old_name = vdb.select("gallery", "filename", order_by="id", desc=True, limit=1)[0]["filename"]
        self.assertTrue((vconfig.UPLOAD_DIR / "gallery" / old_name).exists())

        settings = c.get("/api/settings").json["config"]
        settings["google"]["photo_storage"] = "drive"
        self.assertEqual(c.post("/api/settings", json=settings, headers=csrf()).json["config"]["google"]["photo_storage"],
                         "drive")

        # Drive selected but not connected: uploads are refused, nothing written to disk
        before = set((vconfig.UPLOAD_DIR / "gallery").iterdir())
        r = c.post("/api/upload-photo", data={"file": [(io.BytesIO(jpeg("blue")), "x.jpg")]}, headers=csrf(),
                   content_type="multipart/form-data").json
        self.assertIn("Google", r["rejected"][0])
        self.assertEqual(set((vconfig.UPLOAD_DIR / "gallery").iterdir()), before)

        drive, trashed = {}, []

        def fake_upload(content, name, mime, folder_id, convert_to=None):
            file_id = f"id{len(drive) + 1}"
            drive[file_id] = (content, mime, folder_id, name)
            return file_id

        def fake_get(url, params=None, headers=None, timeout=None):
            file_id = url.rsplit("/", 1)[-1]
            content, mime = drive[file_id][:2]
            return SimpleNamespace(status_code=200, content=content, headers={"content-type": mime})

        with mock.patch.object(google, "is_configured", return_value=True), \
                mock.patch.object(google, "is_connected", return_value=True), \
                mock.patch.object(google, "ensure_folder", side_effect=lambda path: "folder:" + path), \
                mock.patch.object(google, "upload_bytes", side_effect=fake_upload), \
                mock.patch.object(google, "trash_file", side_effect=trashed.append), \
                mock.patch.object(google, "_auth_headers", return_value={}), \
                mock.patch.object(google.requests, "get", side_effect=fake_get):
            r = c.post("/api/upload-photo", data={"file": [(io.BytesIO(jpeg("green")), "new.jpg")]}, headers=csrf(),
                       content_type="multipart/form-data").json
            self.assertEqual(r["rejected"], [])
            self.assertEqual(set((vconfig.UPLOAD_DIR / "gallery").iterdir()), before)  # nothing on the server
            new = vdb.select("gallery", "*", order_by="id", desc=True, limit=1)[0]
            self.assertTrue(new["drive_file_id"] and new["drive_thumb_id"])
            self.assertTrue(drive[new["drive_file_id"]][2].startswith("folder:照片/相簿/"))
            listed = next(p for p in c.get("/api/gallery").json if p["filename"] == new["filename"])
            full, thumb = c.get(listed["src"]), c.get(listed["thumb"])
            self.assertEqual(full.status_code, 200)
            self.assertEqual(Image.open(io.BytesIO(full.data)).size, (1200, 900))
            self.assertLessEqual(max(Image.open(io.BytesIO(thumb.data)).size), 640)
            self.assertIn("immutable", full.headers["Cache-Control"])

            # members-only post photo on Drive still needs a login
            post = c.post("/api/posts", json={"category": "match", "title": "雲端照片", "event_date": "2026-05-01"},
                          headers=csrf()).json
            r = c.post(f"/api/posts/{post['id']}/photos", data={"file": [(io.BytesIO(jpeg("navy")), "m.jpg")]},
                       headers=csrf(), content_type="multipart/form-data").json
            photo = r["post"]["photos"][0]
            self.assertTrue(photo["thumb_url"].endswith("size=thumb"))
            anon = self.app.test_client()
            self.assertEqual(anon.get(photo["url"]).status_code, 404)
            self.assertEqual(c.get(photo["url"]).status_code, 200)

            # move the old server photo to Drive: server copy removed only after the upload worked
            self.assertGreaterEqual(google.local_photo_count(), 1)
            progress = google.migrate_local_photos()
            self.assertEqual(progress["failed"], 0)
            self.assertFalse((vconfig.UPLOAD_DIR / "gallery" / old_name).exists())
            self.assertEqual(google.local_photo_count(), 0)
            moved = vdb.select_one("gallery", "*", [("eq", "filename", old_name)])
            self.assertEqual(c.get(f"/media/gallery/{old_name}").status_code, 200)

            # deleting moves the Drive files to the trash
            c.post("/api/delete-photo", json={"filename": old_name}, headers=csrf())
            self.assertIn(moved["drive_file_id"], trashed)
            self.assertIn(moved["drive_thumb_id"], trashed)
            c.delete(f"/api/posts/{post['id']}", headers=csrf())

        # Google unreachable -> 503 instead of a crash
        with mock.patch.object(google, "fetch_photo", side_effect=google.GoogleError("down")):
            self.assertEqual(c.get(listed["src"]).status_code, 503)

        settings["google"]["photo_storage"] = "server"
        c.post("/api/settings", json=settings, headers=csrf())

    def test_zz_replies_and_notifications(self):
        c = self.app.test_client()
        csrf = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda u, p: c.post("/api/login", json={"username": u, "password": p}, headers=csrf())  # noqa: E731
        as_user = lambda u, p="Member1234": (c.post("/api/logout", headers=csrf()), login(u, p))  # noqa: E731
        if login("cap", "Captain123").status_code != 200:
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf())
            self.assertEqual(login("cap", "Captain123").status_code, 200)
        for name in ("noti1", "noti2", "noti3"):
            c.post("/api/logout", headers=csrf())
            c.post("/api/register", json={"username": name, "password": "Member1234"}, headers=csrf())
            login("cap", "Captain123")
        for user in c.get("/api/pending_users").json:
            if user["username"].startswith("noti"):
                c.post("/api/approve_user", json={"user_id": user["id"], "action": "approve"}, headers=csrf())

        from vbt import db
        db.delete("notifications", [("eq", "kind", "welcome")])  # only the comment notifications matter below
        as_user("noti1")
        post = c.post("/api/posts", json={"category": "other", "body": "週六要不要加練？"}, headers=csrf()).json
        self.assertTrue(post["following"])  # the author follows their own post
        plain = c.get("/api/posts?category=plain").json["posts"]
        self.assertIn(post["id"], [p["id"] for p in plain])
        self.assertFalse(any(p["category"] in ("practice", "match") for p in plain))
        as_user("noti2")
        self.assertFalse(c.get(f"/api/posts/{post['id']}").json["following"])
        top = c.post(f"/api/posts/{post['id']}/comments", json={"body": "我可以"}, headers=csrf()).json["comments"][-1]
        as_user("noti1")
        box = c.get("/api/notifications").json
        self.assertEqual((box["unread"], box["items"][0]["kind"], box["items"][0]["actor"]), (1, "comment", "noti2"))
        self.assertEqual(box["items"][0]["snippet"], "我可以")
        # noti3 turns notifications on, then noti1 replies to noti2
        as_user("noti3")
        self.assertTrue(c.put(f"/api/posts/{post['id']}/follow", json={"on": True}, headers=csrf()).json["following"])
        as_user("noti1")
        after = c.post(f"/api/posts/{post['id']}/comments", json={"body": "好，那就約", "parent_id": top["id"]},
                       headers=csrf()).json
        reply = after["comments"][-1]
        self.assertEqual((reply["parent_id"], reply["reply_to"]), (top["id"], "noti2"))
        # a reply to a reply stays in the same thread and names whom it answers
        as_user("noti3")
        nested = c.post(f"/api/posts/{post['id']}/comments", json={"body": "+1", "parent_id": reply["id"]},
                        headers=csrf()).json["comments"][-1]
        self.assertEqual((nested["parent_id"], nested["reply_to"]), (top["id"], "noti1"))
        self.assertEqual(c.post(f"/api/posts/{post['id']}/comments", json={"body": "x", "parent_id": 999999},
                                headers=csrf()).status_code, 404)
        as_user("noti2")
        kinds = [(n["kind"], n["actor"]) for n in c.get("/api/notifications").json["items"]]
        # noti2 isn't following: only replies in their thread (also the reply to noti1 under it)
        self.assertEqual(kinds, [("reply", "noti3"), ("reply", "noti1")])
        self.assertEqual(c.get("/api/notifications?count_only=1").json, {"unread": 2})
        self.assertEqual(c.post("/api/notifications/read", json={}, headers=csrf()).json["unread"], 0)
        as_user("noti1")
        kinds = [(n["kind"], n["actor"]) for n in c.get("/api/notifications").json["items"]]
        self.assertEqual(kinds, [("reply", "noti3"), ("comment", "noti2")])  # none for their own reply
        # turning it off stops the follow notifications (replies to you still come)
        c.put(f"/api/posts/{post['id']}/follow", json={"on": False}, headers=csrf())
        as_user("noti3")
        c.post(f"/api/posts/{post['id']}/comments", json={"body": "還有誰？"}, headers=csrf())
        as_user("noti1")
        self.assertEqual(len(c.get("/api/notifications").json["items"]), 2)
        as_user("noti3")  # noti3 still follows and sees noti1's reply... but not their own comment
        self.assertEqual([n["actor"] for n in c.get("/api/notifications").json["items"]], ["noti1"])
        # deleting the top comment removes its replies and their notifications
        as_user("noti2")
        left = c.delete(f"/api/post_comments/{top['id']}", headers=csrf()).json["comments"]
        self.assertEqual([x["body"] for x in left], ["還有誰？"])
        as_user("noti1")
        self.assertEqual(c.get("/api/notifications").json["items"], [])
        self.assertEqual(c.delete(f"/api/posts/{post['id']}", headers=csrf()).status_code, 200)
        as_user("noti3")
        self.assertEqual(c.get("/api/notifications").json["items"], [])
        c.post("/api/logout", headers=csrf())
        self.assertEqual(c.get("/api/notifications").status_code, 401)

    def test_zz_edit_videos_and_links(self):
        c = self.app.test_client()
        head = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda: c.post("/api/login", json={"username": "cap", "password": "Captain123"}, headers=head())  # noqa: E731
        if login().status_code != 200:
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=head())
            self.assertEqual(login().status_code, 200)
        for title in ("甲盃", "乙盃"):
            c.post("/api/video_sections", json={"title": title}, headers=head())
            c.post("/api/team_resources/sections", json={"title": title, "visibility": "all"}, headers=head())
        shelves = lambda url: {s["title"]: s for s in c.get(url).json}  # noqa: E731
        first, second = (shelves("/api/video_sections")[t]["id"] for t in ("甲盃", "乙盃"))
        c.post("/add_video", json={"url": "https://youtu.be/dQw4w9WgXcQ", "title": "打措", "section_id": first}, headers=head())
        video = shelves("/api/video_sections")["甲盃"]["videos"][0]
        edit = lambda **k: c.put(f"/api/videos/{video['id']}", json={"url": video["url"], "title": "打對", "section_id": second, **k}, headers=head()).status_code  # noqa: E731
        self.assertEqual((edit(url="https://example.com/x"), edit(section_id=999999), edit()), (400, 400, 200))
        self.assertEqual(shelves("/api/video_sections")["甲盃"]["videos"], [])
        self.assertEqual(shelves("/api/video_sections")["乙盃"]["videos"][0]["title"], "打對")

        first, second = (shelves("/api/team_resources")[t]["id"] for t in ("甲盃", "乙盃"))
        item = c.post("/api/team_resources/items", json={"url": "https://a.example.com/x", "title": "舊", "section_id": first}, headers=head()).json["item"]
        change = lambda **k: c.put(f"/api/team_resources/items/{item['id']}", json={"url": "https://a.example.com/y", "title": "新", "section_id": second, **k}, headers=head()).status_code  # noqa: E731
        self.assertEqual((change(url="javascript:alert(1)"), change(section_id="nope"), change()), (400, 404, 200))
        self.assertEqual(shelves("/api/team_resources")["甲盃"]["resources"], [])
        moved = shelves("/api/team_resources")["乙盃"]["resources"][0]
        self.assertEqual((moved["title"], moved["url"]), ("新", "https://a.example.com/y"))
        self.assertEqual(self.app.test_client().put(f"/api/videos/{video['id']}", json={}).status_code, 400)  # no CSRF token

    def test_zz_signup_tells_captains(self):
        cap, new = self.app.test_client(), self.app.test_client()
        head = lambda c: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda c, u, p: c.post("/api/login", json={"username": u, "password": p}, headers=head(c))  # noqa: E731
        signup = lambda: new.post("/api/register", json={"username": "newbie", "password": "Member1234"}, headers=head(new))  # noqa: E731
        answer = lambda uid, action: cap.post("/api/approve_user", json={"user_id": uid, "action": action}, headers=head(cap))  # noqa: E731
        asked = lambda: [n for n in cap.get("/api/notifications").json["items"] if n["kind"] == "signup" and n["actor"] == "newbie"]  # noqa: E731
        waiting = lambda: next(u["id"] for u in cap.get("/api/pending_users").json if u["username"] == "newbie")  # noqa: E731
        if login(cap, "cap", "Captain123").status_code != 200:
            cap.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=head(cap))
            self.assertEqual(login(cap, "cap", "Captain123").status_code, 200)

        self.assertEqual(signup().status_code, 200)
        self.assertEqual(signup().status_code, 400)  # the name is taken while they wait
        self.assertEqual(len(asked()), 1)
        # turned down: gone from the list, and the same name can ask again
        self.assertEqual(answer(waiting(), "reject").status_code, 200)
        self.assertEqual(asked(), [])
        self.assertEqual(signup().status_code, 200)
        user_id = waiting()
        self.assertEqual(answer(user_id, "approve").status_code, 200)
        self.assertEqual(answer(user_id, "reject").status_code, 404)  # a member is never removed this way
        self.assertEqual(asked(), [])
        self.assertEqual(login(new, "newbie", "Member1234").status_code, 200)
        box = new.get("/api/notifications").json
        self.assertEqual((box["unread"], box["items"][0]["kind"], box["items"][0]["actor"]), (1, "welcome", "cap"))

        # forgot the password: only a captain can reset it, never their own; the old one and old sessions stop working
        reset = lambda c, uid: c.post("/api/reset_password", json={"user_id": uid}, headers=head(c))  # noqa: E731
        own = cap.get("/api/me").json["user"]["id"]
        self.assertEqual(reset(new, own).status_code, 403)
        self.assertEqual(reset(cap, own).status_code, 400)
        temporary = reset(cap, user_id).json["password"]
        self.assertIsNone(new.get("/api/me").json["user"])
        self.assertEqual(login(new, "newbie", "Member1234").status_code, 401)
        self.assertTrue(login(new, "newbie", temporary).json["user"]["temp_password"])
        self.assertEqual(new.post("/api/change_password", json={"old_password": temporary, "new_password": "Fresh12345"},
                                  headers=head(new)).status_code, 200)
        self.assertFalse(new.get("/api/me").json["user"]["temp_password"])

    def test_zz_lineups(self):
        c = self.app.test_client()
        csrf = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda u, p: c.post("/api/login", json={"username": u, "password": p}, headers=csrf())  # noqa: E731
        if login("cap", "Captain123").status_code != 200:
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf())
            self.assertEqual(login("cap", "Captain123").status_code, 200)
        c.post("/api/logout", headers=csrf())
        c.post("/api/register", json={"username": "lineup1", "password": "Member1234"}, headers=csrf())
        login("cap", "Captain123")
        for user in c.get("/api/pending_users").json:
            if user["username"] == "lineup1":
                c.post("/api/approve_user", json={"user_id": user["id"], "action": "approve"}, headers=csrf())

        data = {"court": "half", "players": [{"id": "p1", "name": "小明", "role": "S", "slot": 1}],
                "frames": [{"pos": {"p1": [7.5, 15.5]}, "ball": [4.5, 12], "strokes": [], "note": "發球"}]}
        self.assertEqual(c.post("/api/lineups", json={"name": "", "data": data}, headers=csrf()).status_code, 400)
        bad = {**data, "players": [{"id": "p1", "role": "XX"}]}
        self.assertEqual(c.post("/api/lineups", json={"name": "x", "data": bad}, headers=csrf()).status_code, 400)
        self.assertEqual(c.post("/api/lineups", json={"name": "x", "data": {**data, "frames": []}},
                                headers=csrf()).status_code, 400)
        huge = {**data, "frames": [{"strokes": [{"pts": [[1.0, 2.0]] * 20000}]}]}
        self.assertEqual(c.post("/api/lineups", json={"name": "x", "data": huge}, headers=csrf()).status_code, 400)
        made = c.post("/api/lineups", json={"name": "5-1 接發 R1", "data": data}, headers=csrf())
        self.assertEqual(made.status_code, 201)
        lineup = made.json
        self.assertEqual(lineup["data"]["frames"][0]["note"], "發球")
        data["frames"].append({"pos": {"p1": [6, 11]}, "ball": [6, 10], "strokes": [], "note": "舉球"})
        self.assertEqual(len(c.put(f"/api/lineups/{lineup['id']}", json={"name": "5-1 接發 R1", "data": data},
                                   headers=csrf()).json["data"]["frames"]), 2)
        names = [m["username"] for m in c.get("/api/lineups/members").json]
        self.assertIn("lineup1", names)

        # members can look and use the board, but saving to the team list is captain-only
        c.post("/api/logout", headers=csrf())
        login("lineup1", "Member1234")
        self.assertEqual([x["name"] for x in c.get("/api/lineups").json if x["id"] == lineup["id"]], ["5-1 接發 R1"])
        self.assertEqual(c.post("/api/lineups", json={"name": "x", "data": data}, headers=csrf()).status_code, 403)
        self.assertEqual(c.put(f"/api/lineups/{lineup['id']}", json={"name": "x", "data": data},
                               headers=csrf()).status_code, 403)
        self.assertEqual(c.delete(f"/api/lineups/{lineup['id']}", headers=csrf()).status_code, 403)
        c.post("/api/logout", headers=csrf())
        self.assertEqual(c.get("/api/lineups").status_code, 401)
        login("cap", "Captain123")
        self.assertEqual(c.delete(f"/api/lineups/{lineup['id']}", headers=csrf()).status_code, 200)
        self.assertEqual(c.get(f"/api/lineups").json, [])

    def test_zz_publish_rules(self):
        """練球文 go out on Saturdays, the coming week's (semester and 寒訓 / 暑訓);
        leave only once it is out; a day taken off the calendar loses an untouched 練球文."""
        from datetime import date, timedelta

        from vbt.services import posts as posts_svc

        c = self.app.test_client()
        csrf = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda u, p: c.post("/api/login", json={"username": u, "password": p}, headers=csrf())  # noqa: E731
        if login("cap", "Captain123").status_code != 200:
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf())
            self.assertEqual(login("cap", "Captain123").status_code, 200)
        today = date.today()
        sunday = today - timedelta(days=(today.weekday() + 1) % 7)
        saturday = today.weekday() == 5  # today is the publish day for next week

        def practice_posts():
            out, page = set(), 1
            while True:
                data = c.get(f"/api/posts?category=practice&page={page}").json
                out |= {p["event_date"] for p in data["posts"]}
                if page * data["page_size"] >= data["total"]:
                    return out
                page += 1

        def set_day(day, on):
            r = c.put(f"/api/practice_calendar/{day.isoformat()}", json={"practice": on}, headers=csrf())
            self.assertEqual(r.status_code, 200)

        def upcoming():
            return {d["date"]: d for d in c.get("/api/practice_calendar/upcoming").json}

        def set_start(day):
            c.put("/api/practice_calendar/semester_start", json={"date": day.isoformat()}, headers=csrf())

        # earlier tests left 練球文 (with leaves) on some days; late in the week no free day would be left
        for post in posts_svc.db.select("posts", "id", [("eq", "category", "practice"), ("gte", "event_date", today.isoformat())]):
            c.delete(f"/api/posts/{post['id']}", headers=csrf())
        taken = practice_posts()
        # a day whose week goes out on or before today: this week, or next week on a Saturday
        near = next(d for d in (today + timedelta(days=n) for n in range(1, 8))
                    if d.isoformat() not in taken and (d <= sunday + timedelta(days=6) or saturday))
        later = sunday + timedelta(days=17)  # the week after next

        # mid-semester (today is in week 2): this week is out, the week after next is not
        set_start(sunday - timedelta(days=7))
        for day in (near, later):
            set_day(day, True)
        up = upcoming()
        self.assertEqual((up[later.isoformat()]["published"], up[later.isoformat()]["publish_on"]),
                         (False, (sunday + timedelta(days=13)).isoformat()))  # the Saturday before its week
        self.assertTrue(up[near.isoformat()]["published"])
        r = c.post("/api/attendance", json={"date": later.isoformat(), "start": "18:00", "end": "19:00",
                                            "reason": "x"}, headers=csrf())
        self.assertEqual(r.status_code, 400)
        self.assertIn("才會發", r.json["error"])
        self.assertEqual(c.get(f"/api/posts/next_practice?date={later.isoformat()}").status_code, 400)
        self.assertNotIn(later.isoformat(), practice_posts())  # nothing created early
        r = c.post("/api/attendance", json={"date": near.isoformat(), "start": "18:00", "end": "19:00",
                                            "reason": "x"}, headers=csrf())
        self.assertEqual(r.status_code, 200)
        self.assertIn(near.isoformat(), practice_posts())
        c.delete(f"/api/attendance/{r.json['id']}", headers=csrf())

        # 寒訓 / 暑訓 (today is in week 16, the break starts next week): also one week at a time
        set_start(sunday - timedelta(weeks=15))
        next_week = sunday + timedelta(days=8)
        third_week = sunday + timedelta(days=22)
        for day in (next_week, third_week):
            set_day(day, True)
        self.assertEqual(posts_svc.practice_publish_date(next_week), sunday + timedelta(days=6))
        self.assertEqual(posts_svc.is_practice_published(next_week, today), saturday)
        self.assertFalse(posts_svc.is_practice_published(later, today))
        self.assertFalse(posts_svc.is_practice_published(third_week, today))
        self.assertNotIn(third_week.isoformat(), practice_posts())

        # one that went out too early is taken back when the rule is applied again
        posts_svc.ensure_practice_post(third_week.isoformat())
        set_start(sunday - timedelta(weeks=15))
        self.assertNotIn(third_week.isoformat(), practice_posts())

        # taking a day off the calendar removes its 練球文, unless someone commented on it
        kept = c.get(f"/api/posts/next_practice?date={near.isoformat()}").json["post"]
        c.post(f"/api/posts/{kept['id']}/comments", json={"body": "那天可以"}, headers=csrf())
        gone = next(d for d in (today + timedelta(days=n) for n in range(0, 8))
                    if d != near and d.isoformat() not in taken and (d <= sunday + timedelta(days=6) or saturday))
        set_day(gone, True)
        self.assertIn(gone.isoformat(), practice_posts())
        for day in (near, gone, later, next_week, third_week):
            set_day(day, False)
        left = practice_posts()
        self.assertNotIn(gone.isoformat(), left)
        self.assertIn(near.isoformat(), left)
        c.delete(f"/api/posts/{kept['id']}", headers=csrf())


    def test_zz_team_profiles_and_presence(self):
        """隊員 page: own profile + 頭貼, others read it; online status and hiding it."""
        import io

        from PIL import Image

        c = self.app.test_client()
        csrf = lambda: {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}  # noqa: E731
        login = lambda u, p: c.post("/api/login", json={"username": u, "password": p}, headers=csrf())  # noqa: E731
        if login("cap", "Captain123").status_code != 200:
            c.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf())
            self.assertEqual(login("cap", "Captain123").status_code, 200)
        c.post("/api/logout", headers=csrf())
        c.post("/api/register", json={"username": "prof1", "password": "Member1234"}, headers=csrf())
        login("cap", "Captain123")
        for user in c.get("/api/pending_users").json:
            if user["username"] == "prof1":
                c.post("/api/approve_user", json={"user_id": user["id"], "action": "approve"}, headers=csrf())
        c.post("/api/logout", headers=csrf())
        self.assertEqual(c.get("/api/team").status_code, 401)

        login("prof1", "Member1234")
        r = c.put("/api/profile", json={"nickname": "小芳", "motto": "每球都要救", "dept_year": "電機三",
                                        "title": "器材", "positions": ["L", "OH"], "member_type": "retired"},
                  headers=csrf())
        self.assertEqual(r.status_code, 200)
        self.assertEqual((r.json["nickname"], r.json["positions"], r.json["member_type"]), ("小芳", ["OH", "L"], "retired"))
        self.assertEqual(r.json["title"], "")  # 職位 is the captain's to set
        self.assertEqual(c.put("/api/team/prof1/title", json={"title": "隊長"}, headers=csrf()).status_code, 403)
        self.assertEqual(c.put("/api/profile", json={"positions": ["XX"]}, headers=csrf()).status_code, 400)
        self.assertEqual(c.put("/api/profile", json={"motto": "長" * 61}, headers=csrf()).status_code, 400)
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (200, 80, 40)).save(buf, "PNG")
        buf.seek(0)
        r = c.post("/api/profile/avatar", data={"file": (buf, "me.png")}, headers=csrf(),
                   content_type="multipart/form-data")
        self.assertEqual(r.status_code, 200)
        avatar = r.json["avatar_url"]
        self.assertTrue(avatar.startswith("/media/avatars/"))
        self.assertEqual(c.get(avatar).status_code, 200)
        self.assertEqual(c.post("/api/presence", json={"idle_seconds": 0}, headers=csrf()).json["statuses"]["prof1"],
                         "online")
        c.post("/api/logout", headers=csrf())
        self.assertEqual(c.get(avatar).status_code, 404)  # team only

        login("cap", "Captain123")
        self.assertEqual(c.put("/api/team/prof1/title", json={"title": "器材"}, headers=csrf()).json["title"], "器材")
        self.assertEqual(c.put("/api/team/nobody/title", json={"title": "x"}, headers=csrf()).status_code, 404)
        self.assertEqual(c.put("/api/team/prof1/title", json={"title": "長" * 21}, headers=csrf()).status_code, 400)
        team = {m["username"]: m for m in c.get("/api/team").json["members"]}
        self.assertEqual((team["prof1"]["nickname"], team["prof1"]["title"]), ("小芳", "器材"))
        self.assertNotIn("show_presence", team["prof1"])
        c.post("/api/presence", json={"idle_seconds": 600}, headers=csrf())
        self.assertEqual(c.get("/api/team").json["statuses"].get("cap"), "idle")
        c.post("/api/logout", headers=csrf())  # logout -> prof1 sees cap offline

        login("prof1", "Member1234")
        self.assertNotIn("cap", c.post("/api/presence", json={}, headers=csrf()).json["statuses"])
        c.put("/api/profile", json={"show_presence": False}, headers=csrf())
        self.assertEqual(c.get("/api/team").json["statuses"].get("prof1"), "online")  # I still see myself
        c.post("/api/logout", headers=csrf())
        login("cap", "Captain123")
        c.post("/api/presence", json={}, headers=csrf())
        self.assertNotIn("prof1", c.get("/api/team").json["statuses"])  # hidden = offline to others
        c.post("/api/logout", headers=csrf())

    def test_zz_game_rooms(self):
        """小遊戲 rooms: invite an online teammate, they join, host and player sync, host leaves."""
        host, guest = self.app.test_client(), self.app.test_client()

        def csrf(c):
            return {"X-CSRF-Token": c.get("/api/me").json["csrf_token"]}

        def login(c, u, p):
            return c.post("/api/login", json={"username": u, "password": p}, headers=csrf(c))

        if login(host, "cap", "Captain123").status_code != 200:
            host.post("/api/register", json={"username": "cap", "password": "Captain123"}, headers=csrf(host))
            self.assertEqual(login(host, "cap", "Captain123").status_code, 200)
        guest.post("/api/register", json={"username": "gamer1", "password": "Member1234"}, headers=csrf(guest))
        for user in host.get("/api/pending_users").json:
            if user["username"] == "gamer1":
                host.post("/api/approve_user", json={"user_id": user["id"], "action": "approve"}, headers=csrf(host))
        self.assertEqual(login(guest, "gamer1", "Member1234").status_code, 200)

        room = host.post("/api/game/rooms", headers=csrf(host)).json["id"]
        self.assertEqual(guest.post(f"/api/game/rooms/{room}/join", headers=csrf(guest)).status_code, 403)
        self.assertEqual(host.post(f"/api/game/rooms/{room}/invite", json={"username": "nobody"},
                                   headers=csrf(host)).status_code, 400)
        host.post(f"/api/game/rooms/{room}/invite", json={"username": "gamer1"}, headers=csrf(host))
        self.assertEqual([i["room"] for i in guest.get("/api/game/invites").json], [room])
        self.assertEqual(guest.post(f"/api/game/rooms/{room}/join", headers=csrf(guest)).json["members"], ["gamer1"])
        self.assertEqual(guest.get("/api/game/invites").json, [])

        r = guest.post(f"/api/game/rooms/{room}/sync", json={"input": {"l": True, "jc": 3, "bc": 2, "uc": 4, "bad": 1}}, headers=csrf(guest))
        self.assertEqual(r.status_code, 200)
        r = host.post(f"/api/game/rooms/{room}/sync", json={"status": "playing", "lobby": {"mode": "versus"},
                                                             "state": {"ball": [1, 2]}}, headers=csrf(host))
        self.assertEqual(r.json["inputs"]["gamer1"]["jc"], 3)
        self.assertEqual(r.json["inputs"]["gamer1"]["bc"], 2)
        self.assertEqual(r.json["inputs"]["gamer1"]["uc"], 4)
        self.assertNotIn("bad", r.json["inputs"]["gamer1"])
        r = guest.post(f"/api/game/rooms/{room}/sync", json={"input": {}}, headers=csrf(guest)).json
        self.assertEqual((r["status"], r["state"], r["lobby"]["mode"]), ("playing", {"ball": [1, 2]}, "versus"))
        self.assertEqual(guest.post(f"/api/game/rooms/{room}/sync", json={"state": {"hack": 1}},
                                    headers=csrf(guest)).json["state"], {"ball": [1, 2]})  # players can't write state

        host.post(f"/api/game/rooms/{room}/leave", headers=csrf(host))
        r = guest.post(f"/api/game/rooms/{room}/sync", json={"input": {}}, headers=csrf(guest))
        self.assertEqual(r.status_code, 404)
        self.assertTrue(r.json["closed"])

        # leaderboard: each person's best solo game, highest first
        post = lambda c, body: c.post("/api/game/scores", json=body, headers=csrf(c))  # noqa: E731
        self.assertEqual(post(host, {"mode": "coop", "level": "normal", "score": 500, "orders": 4}).status_code, 200)
        post(host, {"mode": "coop", "level": "hard", "score": 900, "orders": 7, "stars": 2})
        board = post(guest, {"mode": "coop", "level": "easy", "score": 10**9}).json  # capped
        self.assertEqual(board["me"]["score"], 50_000)
        self.assertEqual(board["levels"]["easy"]["entries"][0]["username"], "gamer1")
        self.assertEqual([e["username"] for e in board["levels"]["hard"]["entries"]], ["cap"])  # each level has its own top 5
        levels = host.get("/api/game/leaderboard?mode=coop").json["levels"]
        mine = levels["hard"]["me"]
        self.assertEqual((mine["score"], mine["rank"], mine["detail"]["stars"]), (900, 1, 2))
        self.assertEqual(levels["normal"]["me"]["score"], 500)
        self.assertIsNone(levels["easy"]["me"])
        self.assertEqual(post(host, {"mode": "coop", "level": "hell", "score": 70}).json["levels"]["hell"]["me"]["score"], 70)
        self.assertEqual(post(host, {"mode": "bowling", "level": "easy", "score": 1}).status_code, 400)
        self.assertEqual(post(host, {"mode": "versus", "level": "easy", "score": True}).status_code, 400)
        self.assertEqual(host.get("/api/game/leaderboard?mode=versus").json["levels"]["hard"]["entries"], [])
        # 對戰: the match score decides, the total only breaks ties
        versus = lambda c, points, score: post(c, {"mode": "versus", "level": "hard", "points": points, "score": score})  # noqa: E731
        self.assertEqual(versus(host, "lots", 5).status_code, 400)
        versus(host, "11-9", 3000)
        versus(host, "11-4", 700)  # a bigger win beats a bigger total
        versus(guest, "9-11", 9000)
        self.assertEqual([(e["username"], e["detail"]["points"], e["detail"]["won"]) for e in
                          versus(host, "11-9", 2000).json["levels"]["hard"]["entries"]],
                         [("cap", "11-4", True), ("gamer1", "9-11", False)])
        top = versus(guest, "11-4", 701).json["levels"]["hard"]["entries"]
        self.assertEqual([e["username"] for e in top], ["gamer1", "cap"])

if __name__ == "__main__":
    unittest.main()

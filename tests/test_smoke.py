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
        day = (date.today() + timedelta(days=3)).isoformat()

        c.post("/api/logout", headers=csrf())
        login("active1", "Member1234")
        r = c.post("/api/attendance", json={"date": day, "start": "18:00", "end": "19:00"}, headers=csrf())
        self.assertEqual(r.status_code, 400)  # reason required for leave
        r = c.post("/api/attendance", json={"date": day, "start": "19:00", "end": "18:30", "reason": "x"},
                   headers=csrf())
        self.assertEqual(r.status_code, 400)  # end before start
        r = c.post("/api/attendance", json={"date": day, "start": "18:30", "end": "19:30", "reason": "期中考",
                                            "private": True}, headers=csrf())
        self.assertEqual(r.status_code, 200)
        # overlapping range merges into 18:30-20:15; times outside the window are clamped
        r = c.post("/api/attendance", json={"date": day, "start": "19:00", "end": "20:15", "reason": "期中考"},
                   headers=csrf()).json
        self.assertEqual((r["start_min"], r["end_min"]), (18 * 60 + 30, 20 * 60 + 15))
        r = c.post("/api/attendance", json={"date": day, "start": "21:30", "end": "23:59", "reason": "趕車"},
                   headers=csrf()).json
        self.assertEqual(r["end_min"], 22 * 60)
        self.assertEqual(c.get("/api/attendance/roster").status_code, 403)
        post = c.post("/api/board", json={"body": "週五要帶球"}, headers=csrf()).json["post"]

        c.post("/api/logout", headers=csrf())
        login("retired1", "Member1234")
        self.assertEqual(c.get("/api/me").json["user"]["member_type"], "retired")
        r = c.post("/api/attendance", json={"date": day, "start": "20:00", "end": "22:00"}, headers=csrf())
        self.assertEqual(r.status_code, 200)  # retired: "I'm coming", no reason needed
        board = c.get("/api/board").json
        leaves = [a for a in board["attendance"] if a["username"] == "active1"]
        self.assertEqual(len(leaves), 2)
        self.assertTrue(all(a["reason"] == "" for a in leaves if a["private"]))  # private reason hidden
        self.assertEqual(c.delete(f"/api/attendance/{leaves[0]['id']}", headers=csrf()).status_code, 403)
        self.assertEqual(c.delete(f"/api/board/{post['id']}", headers=csrf()).status_code, 403)
        c.post("/api/board", json={"body": "收到", "parent_id": post["id"]}, headers=csrf())

        c.post("/api/logout", headers=csrf())
        login("cap", "Captain123")
        roster = c.get(f"/api/attendance/roster?date={day}").json
        self.assertEqual(roster["window"], {"start_min": 18 * 60, "end_min": 22 * 60})
        members = {m["username"]: m for m in roster["members"]}
        self.assertEqual([(r["start_min"], r["end_min"]) for r in members["active1"]["ranges"]],
                         [(18 * 60 + 30, 20 * 60 + 15), (21 * 60 + 30, 22 * 60)])
        self.assertEqual(members["active1"]["ranges"][0]["reason"], "期中考")  # captain sees private reason
        self.assertEqual(members["retired1"]["member_type"], "retired")
        self.assertEqual(len(c.get("/api/board").json["posts"][0]["replies"]), 1)
        self.assertEqual(c.delete(f"/api/board/{post['id']}", headers=csrf()).status_code, 200)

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


if __name__ == "__main__":
    unittest.main()

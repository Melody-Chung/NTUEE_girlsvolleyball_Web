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

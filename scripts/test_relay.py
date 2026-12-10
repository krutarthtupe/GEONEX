import unittest
from pathlib import Path
from unittest.mock import patch
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "integrations"))
import geonex_telegram_relay as relay
import geonex_relay_windows as win
import hashlib

class RelayTests(unittest.TestCase):
    def test_windows_approval(self):
        fake_key = "a" * 64
        with patch.object(win.secrets, "token_hex", return_value=fake_key), patch.object(win.webbrowser, "open") as browser, patch.object(win, "dashboard", side_effect=[win.RelayError(401, "not approved"), {"accepted": True}]) as server, patch.object(win.time, "sleep"):
            self.assertEqual(win.authorize_pc(), fake_key)
            self.assertIn(hashlib.sha256(fake_key.encode("ascii")).hexdigest(), browser.call_args.args[0])
            self.assertNotIn(fake_key, browser.call_args.args[0])
            self.assertEqual(server.call_count, 2)

    def test_private_pairing_only(self):
        code = "abc"
        updates = [
            {"message": {"chat": {"type": "group", "id": 99}, "text": "/start abc"}},
            {"message": {"chat": {"type": "private", "id": 100}, "text": "/start wrong"}},
            {"message": {"chat": {"type": "private", "id": 101}, "text": "/start abc"}},
        ]
        self.assertEqual(relay.match_pair(updates, code), 101)
        self.assertIsNone(relay.match_pair(updates[:2], code))

    def test_delivery_ack_and_no_resend(self):
        job = {"id": "test", "lease": "lease", "kind": "test", "body": "TEST"}
        with patch.object(relay, "telegram", return_value={"message_id": 8}) as bot, patch.object(relay, "dashboard", side_effect=[relay.RelayError(0, "network"), {"accepted": True}]) as server, patch.object(relay.time, "sleep"):
            relay.deliver("mock_token", 123, "mock_key", job)
            bot.assert_called_once()
            self.assertEqual(server.call_count, 2)
            self.assertTrue(server.call_args.args[2]["accepted"])

    def test_failed_delivery_ack(self):
        job = {"id": "test", "lease": "lease", "kind": "live", "body": "WARNING"}
        with patch.object(relay, "telegram", side_effect=relay.RelayError(403, "Rejected", "rejected")) as bot, patch.object(relay, "dashboard", return_value={"accepted": True}) as server:
            relay.deliver("mock_token", 123, "mock_key", job)
            bot.assert_called_once()
            self.assertFalse(server.call_args.args[2]["accepted"])
            self.assertEqual(server.call_args.args[2]["reason"], "rejected")

if __name__ == "__main__":
    unittest.main()

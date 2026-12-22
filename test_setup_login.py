import unittest

from setup_login import is_blocked_login


class LoginStatusTest(unittest.TestCase):
    def test_rejected_login_stops_setup(self):
        self.assertTrue(
            is_blocked_login("https://accounts.google.com/v3/signin/rejected", "")
        )

    def test_regular_verification_prompt_allows_manual_login(self):
        self.assertFalse(
            is_blocked_login("https://accounts.google.com/v3/signin/challenge", "Verify")
        )

    def test_google_reports_unsupported_browser(self):
        self.assertTrue(
            is_blocked_login(
                "https://accounts.google.com/v3/signin/identifier",
                "This browser or app may not be secure.",
            )
        )

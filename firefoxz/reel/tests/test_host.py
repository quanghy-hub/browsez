import io
import json
import os
import struct
import sys
import unittest
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
HOST_DIR = os.path.join(ROOT_DIR, "host")
sys.path.insert(0, HOST_DIR)

import download_options
import firefox_cookies
import helium_cookies
import mpv_player
import runtime
import terminal_commands
import url_tools


class NativeMessageTests(unittest.TestCase):
    def test_reads_framed_object(self):
        payload = json.dumps({"action": "check_tools"}).encode("utf-8")
        stream = io.BytesIO(struct.pack("@I", len(payload)) + payload)
        stdin = mock.Mock(buffer=stream)

        with mock.patch.object(runtime.sys, "stdin", stdin):
            self.assertEqual(runtime.read_message(), {"action": "check_tools"})

    def test_rejects_oversized_message(self):
        stream = io.BytesIO(struct.pack("@I", runtime.MAX_NATIVE_MESSAGE_BYTES + 1))
        stdin = mock.Mock(buffer=stream)

        with mock.patch.object(runtime.sys, "stdin", stdin):
            with self.assertRaises(SystemExit):
                runtime.read_message()


class InputValidationTests(unittest.TestCase):
    def test_accepts_http_urls(self):
        self.assertEqual(url_tools.validate_url("https://example.com/video"), "https://example.com/video")

    def test_rejects_non_web_schemes(self):
        for value in ("file:///tmp/video.mp4", "javascript://example.com/code", "ftp://example.com/file"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                url_tools.validate_url(value)

    def test_sanitizes_file_names(self):
        self.assertEqual(download_options.sanitize_filename('  bad/name: "video".mp4  '), 'bad name video .mp4')

    def test_shell_command_quotes_untrusted_values(self):
        command = terminal_commands.build_shell_command(
            "/opt/homebrew/bin/yt-dlp",
            ["https://example.com/watch?v=1; touch /tmp/reel-test"],
            "/tmp/My Downloads",
        )
        self.assertIn("cd '/tmp/My Downloads'", command)
        self.assertIn("'https://example.com/watch?v=1; touch /tmp/reel-test'", command)


class MpvPlayerTests(unittest.TestCase):
    def test_adds_config_dir_and_cookie_options(self):
        with mock.patch.object(mpv_player.os.path, "exists", return_value=True), \
                mock.patch.object(mpv_player.os.path, "getsize", return_value=12):
            args = mpv_player.build_mpv_args("/opt/homebrew/bin/mpv", "https://example.com/video")

        self.assertIn(f"--config-dir={os.path.expanduser('~/.config/mpv')}", args)
        self.assertIn(f"--ytdl-raw-options=cookies={runtime.COOKIE_FILE}", args)
        self.assertEqual(args[-2:], ["--", "https://example.com/video"])

    def test_tries_fallback_when_primary_exits_immediately(self):
        launched_urls = []

        class FakeProcess:
            def __init__(self, returncode):
                self.returncode = returncode

            def poll(self):
                return self.returncode

        def fake_popen(args, **_kwargs):
            launched_urls.append(args[-1])
            return FakeProcess(1 if len(launched_urls) == 1 else None)

        with mock.patch.object(mpv_player, "resolve_executable", return_value="/opt/homebrew/bin/mpv"), \
                mock.patch.object(mpv_player.subprocess, "Popen", side_effect=fake_popen), \
                mock.patch.object(mpv_player.time, "sleep"):
            result = mpv_player.play_url("https://example.com/page", "https://cdn.example.com/video.mp4")

        self.assertEqual(result["status"], "success")
        self.assertTrue(result["used_fallback"])
        self.assertEqual(launched_urls, ["https://example.com/page", "https://cdn.example.com/video.mp4"])


class HeliumCookiesTests(unittest.TestCase):
    def test_derive_key_length(self):
        key = helium_cookies.derive_key(b"test_password")
        self.assertEqual(len(key), 16)

    def test_format_netscape_cookie(self):
        formatted = helium_cookies.format_netscape_cookie(
            ".example.com", "/", True, "session_id", "abc123val", None, 1700000000000000
        )
        parts = formatted.split("\t")
        self.assertEqual(parts[0], ".example.com")
        self.assertEqual(parts[1], "TRUE")
        self.assertEqual(parts[2], "/")
        self.assertEqual(parts[3], "TRUE")
        self.assertEqual(parts[5], "session_id")
        self.assertEqual(parts[6], "abc123val")

    def test_cookies_are_fresh(self):
        fake_path = "/tmp/fake_cookies_test.txt"
        with mock.patch.object(helium_cookies.os.path, "exists", return_value=False):
            self.assertFalse(helium_cookies._cookies_are_fresh(fake_path, 1800))

        with mock.patch.object(helium_cookies.os.path, "exists", return_value=True), \
                mock.patch.object(helium_cookies.os.path, "getsize", return_value=100), \
                mock.patch.object(helium_cookies.os.path, "getmtime", return_value=helium_cookies.time.time() - 100):
            self.assertTrue(helium_cookies._cookies_are_fresh(fake_path, 1800))

        with mock.patch.object(helium_cookies.os.path, "exists", return_value=True), \
                mock.patch.object(helium_cookies.os.path, "getsize", return_value=100), \
                mock.patch.object(helium_cookies.os.path, "getmtime", return_value=helium_cookies.time.time() - 2000):
            self.assertFalse(helium_cookies._cookies_are_fresh(fake_path, 1800))

    def test_get_keychain_password(self):
        fake_res = mock.Mock(stdout="  secret_password_123 \n")
        with mock.patch.object(helium_cookies.subprocess, "run", return_value=fake_res):
            password = helium_cookies.get_keychain_password()
            self.assertEqual(password, b"secret_password_123")

    def test_refresh_cookies_file_missing_db(self):
        with mock.patch.object(helium_cookies, "_cookies_are_fresh", return_value=False), \
                mock.patch.object(helium_cookies.os.path, "exists", return_value=False):
            result = helium_cookies.refresh_cookies_file("/tmp/out_cookies.txt", force=True)
            self.assertFalse(result)


class FirefoxCookiesTests(unittest.TestCase):
    def test_format_netscape_cookie(self):
        formatted = firefox_cookies.format_netscape_cookie(
            ".youtube.com", "/", 1, "LOGIN_INFO", "xyz789", 1822921407659
        )
        parts = formatted.split("\t")
        self.assertEqual(parts[0], ".youtube.com")
        self.assertEqual(parts[1], "TRUE")
        self.assertEqual(parts[2], "/")
        self.assertEqual(parts[3], "TRUE")
        self.assertEqual(parts[4], "1822921407")
        self.assertEqual(parts[5], "LOGIN_INFO")
        self.assertEqual(parts[6], "xyz789")

    def test_format_netscape_cookie_non_subdomain(self):
        formatted = firefox_cookies.format_netscape_cookie(
            "example.com", "/path", 0, "session", "val", 1700000000
        )
        parts = formatted.split("\t")
        self.assertEqual(parts[0], "example.com")
        self.assertEqual(parts[1], "FALSE")
        self.assertEqual(parts[3], "FALSE")
        self.assertEqual(parts[4], "1700000000")

    def test_find_firefox_cookie_dbs_priority(self):
        fake_paths = [
            "/path/to/wbfur2mv.default-release/cookies.sqlite",
            "/path/to/554qk2lh.dev-edition-default/cookies.sqlite",
            "/path/to/custom-profile/cookies.sqlite",
        ]
        with mock.patch.object(firefox_cookies.glob, "glob", return_value=fake_paths):
            ordered = firefox_cookies.find_firefox_cookie_dbs()
            self.assertEqual(ordered[0], "/path/to/554qk2lh.dev-edition-default/cookies.sqlite")
            self.assertEqual(ordered[1], "/path/to/wbfur2mv.default-release/cookies.sqlite")
            self.assertEqual(ordered[2], "/path/to/custom-profile/cookies.sqlite")

    def test_refresh_firefox_cookies_missing_dbs(self):
        with mock.patch.object(firefox_cookies, "_cookies_are_fresh", return_value=False), \
                mock.patch.object(firefox_cookies, "find_firefox_cookie_dbs", return_value=[]):
            result = firefox_cookies.refresh_firefox_cookies("/tmp/out_firefox_cookies.txt", force=True)
            self.assertFalse(result)


class TerminalCommandsTests(unittest.TestCase):
    def test_applescript_string_escaping(self):
        raw = 'echo "hello \\ world"\nnext_line'
        escaped = terminal_commands.applescript_string(raw)
        self.assertNotIn("\n", escaped)
        self.assertIn('\\"', escaped)
        self.assertIn('\\\\', escaped)

    def test_open_terminal_command_success(self):
        fake_res = mock.Mock(returncode=0)
        with mock.patch.object(terminal_commands.subprocess, "run", return_value=fake_res):
            res = terminal_commands.open_terminal_command("echo hello")
            self.assertEqual(res, {"status": "success"})

    def test_open_terminal_command_error(self):
        fake_res = mock.Mock(returncode=1, stderr="Permission denied", stdout="")
        with mock.patch.object(terminal_commands.subprocess, "run", return_value=fake_res):
            res = terminal_commands.open_terminal_command("invalid command")
            self.assertEqual(res["status"], "error")
            self.assertIn("Permission denied", res["message"])

    def test_stop_download_processes(self):
        def fake_pkill(cmd, capture_output=True, text=True, env=None):
            pattern = cmd[-1]
            if pattern in ("yt-dlp", "gallery-dl"):
                return mock.Mock(returncode=0)
            return mock.Mock(returncode=1)

        with mock.patch.object(terminal_commands.subprocess, "run", side_effect=fake_pkill):
            stopped = terminal_commands.stop_download_processes()
            self.assertIn("gallery-dl", stopped)
            self.assertIn("yt-dlp", stopped)
            self.assertNotIn("aria2c", stopped)


if __name__ == "__main__":
    unittest.main()

import io
import json
import os
import sqlite3
import stat
import struct
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def _find_host_dir(start):
    # Tests run from shared/apps/reel or dist/<platform>/reel; the native host lives in shared/native-host-reel.
    d = start
    while not os.path.isdir(os.path.join(d, "shared", "native-host-reel")):
        up = os.path.dirname(d)
        if up == d:
            raise RuntimeError("native host dir not found")
        d = up
    return os.path.join(d, "shared", "native-host-reel")


HOST_DIR = _find_host_dir(ROOT_DIR)
sys.path.insert(0, HOST_DIR)

import download_dispatcher
import download_options
import firefox_cookies
import helium_cookies
import mpv_player
import runtime
import terminal_commands
import url_tools
import video_info
import yt_dlp_host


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
    def setUp(self):
        # Never write job scripts into the real ~/.cache/reel during tests.
        self._jobs = tempfile.TemporaryDirectory()
        patcher = mock.patch.object(terminal_commands.runtime, "JOBS_DIR", self._jobs.name)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.addCleanup(self._jobs.cleanup)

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

    def test_open_terminal_command_runs_private_script_not_typed_text(self):
        with tempfile.TemporaryDirectory() as jobs_dir, \
                mock.patch.object(terminal_commands.runtime, "JOBS_DIR", jobs_dir), \
                mock.patch.object(terminal_commands.subprocess, "run", return_value=mock.Mock(returncode=0)) as run:
            untrusted = "name\x03\x15; touch /tmp/pwned"
            res = terminal_commands.open_terminal_command(f"echo {untrusted}", "yt-dlp")
            self.assertEqual(res, {"status": "success"})
            applescript = run.call_args[0][0][2]
            self.assertNotIn("touch", applescript)
            self.assertNotIn("\x03", applescript)
            scripts = [name for name in os.listdir(jobs_dir) if name.endswith(".sh")]
            self.assertEqual(len(scripts), 1)
            self.assertTrue(scripts[0].startswith("job-yt-dlp-"))
            script_path = os.path.join(jobs_dir, scripts[0])
            self.assertIn(script_path, applescript)
            self.assertEqual(stat.S_IMODE(os.stat(script_path).st_mode), 0o600)
            with open(script_path, encoding="utf-8") as file:
                body = file.read()
            self.assertIn("echo $$ >", body)
            self.assertIn(untrusted, body)

    def test_open_terminal_command_removes_script_on_failure(self):
        fake_res = mock.Mock(returncode=1, stderr="denied", stdout="")
        with tempfile.TemporaryDirectory() as jobs_dir, \
                mock.patch.object(terminal_commands.runtime, "JOBS_DIR", jobs_dir), \
                mock.patch.object(terminal_commands.subprocess, "run", return_value=fake_res):
            terminal_commands.open_terminal_command("echo hi", "aria2c")
            self.assertEqual([n for n in os.listdir(jobs_dir) if n.endswith(".sh")], [])

    def test_stop_download_processes_only_kills_tracked_jobs(self):
        with tempfile.TemporaryDirectory() as jobs_dir, \
                mock.patch.object(terminal_commands.runtime, "JOBS_DIR", jobs_dir):
            for name, pid in (("job-yt-dlp-aaa.pid", 4242), ("job-aria2c-bbb.pid", 4343), ("junk.pid", 1)):
                with open(os.path.join(jobs_dir, name), "w", encoding="utf-8") as file:
                    file.write(str(pid))

            def fake_is_job(pid, _jobs_dir):
                return pid == 4242

            with mock.patch.object(terminal_commands, "is_reel_job", side_effect=fake_is_job), \
                    mock.patch.object(terminal_commands.os, "getpgid", return_value=4242), \
                    mock.patch.object(terminal_commands.os, "killpg") as killpg, \
                    mock.patch.object(terminal_commands.subprocess, "run") as run:
                stopped = terminal_commands.stop_download_processes()

            self.assertEqual(stopped, ["yt-dlp"])
            killpg.assert_called_once_with(4242, terminal_commands.signal.SIGTERM)
            run.assert_not_called()  # no pkill -f by name any more
            self.assertFalse(os.path.exists(os.path.join(jobs_dir, "job-aria2c-bbb.pid")))


class PrivateStateTests(unittest.TestCase):
    def test_cookie_file_is_outside_extension_tree(self):
        cookie_dir = os.path.realpath(os.path.dirname(runtime.COOKIE_FILE))
        self.assertEqual(cookie_dir, os.path.realpath(os.path.expanduser("~/.cache/reel")))
        self.assertNotIn(os.path.realpath(ROOT_DIR), os.path.realpath(runtime.COOKIE_FILE))

    def test_detect_caller(self):
        self.assertEqual(runtime.detect_caller(["host", "chrome-extension://abc/"]), "chromium")
        self.assertEqual(runtime.detect_caller(["host", "/path/com.best.ytdlp.json", "reel@quanghy.hub"]), "firefox")
        self.assertEqual(runtime.detect_caller(["host"]), "unknown")

    def test_cookie_source_follows_caller(self):
        chromium = yt_dlp_host.cookie_sources("chromium")
        firefox = yt_dlp_host.cookie_sources("firefox")
        self.assertIs(chromium[0], yt_dlp_host.refresh_helium_cookies)
        self.assertIs(firefox[0], yt_dlp_host.refresh_firefox_cookies)

    def test_write_private_file_is_0600_from_creation(self):
        with tempfile.TemporaryDirectory() as base:
            target = os.path.join(base, "state", "cookies.txt")
            runtime.write_private_file(target, "secret")
            self.assertEqual(stat.S_IMODE(os.stat(target).st_mode), 0o600)
            self.assertEqual(stat.S_IMODE(os.stat(os.path.dirname(target)).st_mode), 0o700)

    def test_log_event_does_not_follow_symlinks(self):
        with tempfile.TemporaryDirectory() as base:
            victim = os.path.join(base, "victim.txt")
            with open(victim, "w", encoding="utf-8") as file:
                file.write("original")
            log_dir = os.path.join(base, "logs")
            os.makedirs(log_dir, mode=0o700)
            log_file = os.path.join(log_dir, "native-host.log")
            os.symlink(victim, log_file)
            with mock.patch.object(runtime, "LOG_DIR", log_dir), mock.patch.object(runtime, "LOG_FILE", log_file):
                runtime.log_event("should not land in victim")
            with open(victim, encoding="utf-8") as file:
                self.assertEqual(file.read(), "original")

    def test_firefox_cookie_export_is_private_and_cleans_sqlite_copies(self):
        with tempfile.TemporaryDirectory() as base:
            source_db = os.path.join(base, "cookies.sqlite")
            conn = sqlite3.connect(source_db)
            conn.execute(
                "CREATE TABLE moz_cookies (host TEXT, path TEXT, isSecure INT, name TEXT, value TEXT, expiry INT)"
            )
            conn.execute("INSERT INTO moz_cookies VALUES ('.example.com', '/', 1, 'sid', 'v', 1700000000)")
            conn.commit()
            conn.close()
            cache_dir = os.path.join(base, "cache")
            out_file = os.path.join(cache_dir, "cookies-firefox.txt")
            with mock.patch.object(firefox_cookies, "CACHE_DIR", cache_dir), \
                    mock.patch.object(firefox_cookies, "find_firefox_cookie_dbs", return_value=[source_db]):
                self.assertTrue(firefox_cookies.refresh_firefox_cookies(out_file, force=True))
            self.assertEqual(stat.S_IMODE(os.stat(out_file).st_mode), 0o600)
            self.assertEqual(sorted(os.listdir(cache_dir)), ["cookies-firefox.txt"])


class DownloadRequestTests(unittest.TestCase):
    def test_save_dir_only_accepts_fixed_labels(self):
        with tempfile.TemporaryDirectory() as base:
            dirs = {
                "Downloads": os.path.join(base, "dl"),
                "Desktop": os.path.join(base, "desk"),
                "Reel": os.path.join(base, "reel"),
            }
            with mock.patch.dict(download_options.SAVE_DIRS, dirs, clear=True):
                self.assertEqual(download_options.resolve_save_dir("Reel"), dirs["Reel"])
                launch_agents = os.path.expanduser("~/Library/LaunchAgents")
                for hostile in (launch_agents, "/tmp", "~/Library/LaunchAgents", "../..", ""):
                    with self.subTest(hostile=hostile):
                        self.assertEqual(download_options.resolve_save_dir(hostile), dirs["Downloads"])

    def test_sanitize_filename_strips_c0_and_c1_controls(self):
        cleaned = download_options.sanitize_filename("a\x03b\x15c\x16d\x1be\x7ff\x85g\x9bh")
        self.assertEqual(cleaned, "a b c d e f g h")

    def test_format_value_allow_list(self):
        selector = "bv*[height<=1080]+ba/b[height<=1080]"
        self.assertEqual(download_options.normalize_format_value(selector), selector)
        self.assertEqual(download_options.normalize_format_value("audio_mp3"), "audio_mp3")
        for hostile in ("--exec=touch /tmp/x", "best --exec x", "bv*[height<=1080]+ba/b[height<=720]", None):
            with self.subTest(hostile=hostile):
                self.assertEqual(download_options.normalize_format_value(hostile), "best")

    def test_ytdlp_and_gallerydl_end_options_before_url(self):
        request = download_dispatcher.build_download_request(
            {"format_value": "--exec=x", "save_dir": "/etc"}, "https://example.com/v", "ytdlp")
        self.assertEqual(request["format_val"], "best")
        self.assertNotEqual(request["save_dir"], "/etc")
        args = download_dispatcher.build_ytdlp_args(request, "%(title)s.%(ext)s")
        self.assertEqual(args[-2:], ["--", "https://example.com/v"])

    def test_non_url_sources_are_validated(self):
        self.assertIn("status", yt_dlp_host.normalize_source("--exec=x", "download", "spotdl"))
        self.assertEqual(yt_dlp_host.normalize_source("artist song", "download", "spotdl"), "artist song")
        self.assertIn("status", yt_dlp_host.normalize_source("-rf /", "download", "subliminal"))
        self.assertIn("status", yt_dlp_host.normalize_source("/no/such/path", "download", "subliminal"))
        with tempfile.TemporaryDirectory() as base:
            self.assertEqual(yt_dlp_host.normalize_source(base, "download", "subliminal"), os.path.realpath(base))


class VideoInfoTests(unittest.TestCase):
    def test_metadata_request_has_timeout_and_single_entry(self):
        fake = mock.Mock(stdout='{"title": "first"}\n{"title": "second"}\n')
        with mock.patch.object(video_info, "resolve_executable", return_value="/opt/homebrew/bin/yt-dlp"), \
                mock.patch.object(video_info.subprocess, "run", return_value=fake) as run:
            info = video_info.run_ytdlp_info("https://example.com/playlist")
        self.assertEqual(info["title"], "first")
        cmd = run.call_args[0][0]
        self.assertIn("--playlist-items", cmd)
        self.assertEqual(cmd[-2:], ["--", "https://example.com/playlist"])
        self.assertEqual(run.call_args[1]["timeout"], video_info.YTDLP_INFO_TIMEOUT_SECONDS)

    def test_timeout_returns_error(self):
        with mock.patch.object(video_info, "run_ytdlp_info",
                               side_effect=subprocess.TimeoutExpired(cmd="yt-dlp", timeout=1)):
            res = video_info.get_video_info("https://example.com/v")
        self.assertEqual(res["status"], "error")
        self.assertIn("timed out", res["message"])


if __name__ == "__main__":
    unittest.main()

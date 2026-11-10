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

import cookie_jar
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

# Tests must never read the real browser cookie stores (or ask the Keychain
# for Helium's key). Tests that need a store patch these again.
_REAL_STORE_GUARDS = [
    mock.patch.object(helium_cookies, "HELIUM_COOKIES_DB_PATH", "/nonexistent/reel-tests/Cookies"),
    mock.patch.object(helium_cookies, "get_keychain_password", side_effect=AssertionError("Keychain access in tests")),
    mock.patch.object(firefox_cookies, "FIREFOX_PROFILES_DIR", "/nonexistent/reel-tests/Profiles"),
]


def setUpModule():
    for guard in _REAL_STORE_GUARDS:
        guard.start()


def tearDownModule():
    for guard in _REAL_STORE_GUARDS:
        guard.stop()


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

    def test_site_checks_need_a_real_subdomain(self):
        self.assertTrue(url_tools.is_tiktok_url("https://www.tiktok.com/@a/video/1"))
        self.assertFalse(url_tools.is_tiktok_url("https://eviltiktok.com/video"))
        self.assertTrue(url_tools.is_facebook_reels_listing("https://www.facebook.com/someone/reels"))
        self.assertFalse(url_tools.is_facebook_reels_listing("https://notfacebook.com/someone/reels"))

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
        args = mpv_player.build_mpv_args("/opt/homebrew/bin/mpv", "https://example.com/video", "/tmp/c.txt")
        self.assertIn(f"--config-dir={os.path.expanduser('~/.config/mpv')}", args)
        self.assertIn("--ytdl-raw-options-append=cookies=/tmp/c.txt", args)
        self.assertEqual(args[-2:], ["--", "https://example.com/video"])
        no_cookies = mpv_player.build_mpv_args("/opt/homebrew/bin/mpv", "https://example.com/video")
        self.assertFalse(any("cookies" in arg for arg in no_cookies))

    def test_mpv_removes_its_cookie_copy_when_it_exits(self):
        with tempfile.TemporaryDirectory() as base:
            cookie = os.path.join(base, "it's $(x).txt")
            with open(cookie, "w", encoding="utf-8") as file:
                file.write("c")
            for binary, code in (("/usr/bin/true", 0), ("/usr/bin/false", 1)):
                with self.subTest(binary=binary):
                    copy = os.path.join(base, "copy.txt")
                    with open(copy, "w", encoding="utf-8") as file:
                        file.write("c")
                    command = mpv_player.build_mpv_command(binary, "https://example.com/v", copy)
                    self.assertEqual(subprocess.run(command).returncode, code)
                    self.assertFalse(os.path.exists(copy))
            self.assertTrue(os.path.exists(cookie), "only the copy it was given")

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

    def test_get_keychain_password(self):
        fake_res = mock.Mock(stdout="  secret_password_123 \n")
        real_lookup = _REAL_STORE_GUARDS[1].temp_original
        with mock.patch.object(helium_cookies.subprocess, "run", return_value=fake_res):
            password = real_lookup()
            self.assertEqual(password, b"secret_password_123")

    def test_read_cookie_lines_without_helium(self):
        with mock.patch.object(helium_cookies.os.path, "exists", return_value=False), \
                mock.patch.object(helium_cookies, "_ensure_cache_dir"):
            self.assertIsNone(helium_cookies.read_cookie_lines())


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

    def test_read_cookie_lines_without_firefox(self):
        with mock.patch.object(firefox_cookies, "find_firefox_cookie_dbs", return_value=[]), \
                mock.patch.object(firefox_cookies, "_ensure_cache_dir"):
            self.assertIsNone(firefox_cookies.read_cookie_lines())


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
    def test_cookie_files_are_outside_extension_tree(self):
        cookie_dir = os.path.realpath(cookie_jar.COOKIE_DIR)
        self.assertEqual(cookie_dir, os.path.realpath(os.path.expanduser("~/.cache/reel/cookies")))
        self.assertNotIn(os.path.realpath(ROOT_DIR), cookie_dir)

    def test_detect_caller(self):
        self.assertEqual(runtime.detect_caller(["host", "chrome-extension://abc/"]), "chromium")
        self.assertEqual(runtime.detect_caller(["host", "/path/com.best.ytdlp.json", "reel@quanghy.hub"]), "firefox")
        self.assertEqual(runtime.detect_caller(["host"]), "unknown")

    def test_cookie_source_follows_caller(self):
        self.assertIs(cookie_jar.cookie_readers("chromium")[0], helium_cookies.read_cookie_lines)
        self.assertIs(cookie_jar.cookie_readers("firefox")[0], firefox_cookies.read_cookie_lines)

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

    def test_cookie_export_keeps_only_the_requested_sites(self):
        with tempfile.TemporaryDirectory() as base:
            source_db = os.path.join(base, "cookies.sqlite")
            conn = sqlite3.connect(source_db)
            conn.execute(
                "CREATE TABLE moz_cookies (host TEXT, path TEXT, isSecure INT, name TEXT, value TEXT, expiry INT)"
            )
            for host, name in (
                (".youtube.com", "LOGIN_INFO"),
                ("music.youtube.com", "pref"),
                (".google.com", "SID"),
                (".mybank.example", "bank_session"),
                (".notyoutube.com", "lookalike"),
            ):
                conn.execute("INSERT INTO moz_cookies VALUES (?, '/', 1, ?, 'v', 1700000000)", (host, name))
            conn.commit()
            conn.close()
            cache_dir = os.path.join(base, "cache")
            cookie_dir = os.path.join(cache_dir, "cookies")
            os.makedirs(cache_dir)
            legacy = os.path.join(cache_dir, "cookies-firefox.txt")
            with open(legacy, "w", encoding="utf-8") as file:
                file.write("every cookie of every site")
            with mock.patch.object(firefox_cookies, "CACHE_DIR", cache_dir), \
                    mock.patch.object(cookie_jar, "CACHE_DIR", cache_dir), \
                    mock.patch.object(cookie_jar, "COOKIE_DIR", cookie_dir), \
                    mock.patch.object(firefox_cookies, "find_firefox_cookie_dbs", return_value=[source_db]):
                path = cookie_jar.export_cookies(["https://www.youtube.com/watch?v=1"], caller="firefox")
                self.assertEqual(cookie_jar.export_cookies(["https://nothing-saved.example/"], caller="firefox"), "")
            with open(path, encoding="utf-8") as file:
                names = sorted(line.split("\t")[5] for line in file if line.strip() and not line.startswith("#"))
            self.assertEqual(names, ["LOGIN_INFO", "SID", "pref"])
            self.assertEqual(stat.S_IMODE(os.stat(path).st_mode), 0o600)
            self.assertFalse(os.path.exists(legacy), "the old all-site export is deleted")
            self.assertEqual(sorted(os.listdir(cache_dir)), ["cookies"], "no SQLite copies are left")

    def test_cookie_roots(self):
        roots = cookie_jar.cookie_roots
        self.assertEqual(roots(["https://www.youtube.com/watch?v=1"]), {"youtube.com", "google.com"})
        self.assertEqual(roots(["https://m.bbc.co.uk/x", ""]), {"bbc.co.uk"})
        self.assertEqual(roots(["https://user.github.io/v.mp4"]), {"user.github.io"})
        self.assertEqual(roots(["http://113.161.160.233/ris"]), {"113.161.160.233"})
        self.assertEqual(roots(["https://x.com/a/status/1"]), {"x.com", "twitter.com"})
        self.assertTrue(cookie_jar.cookie_matches(".www.tiktok.com", {"tiktok.com"}))
        self.assertFalse(cookie_jar.cookie_matches(".eviltiktok.com", {"tiktok.com"}))

    def test_stale_cookie_files_are_removed(self):
        with tempfile.TemporaryDirectory() as base:
            cookie_dir = os.path.join(base, "cookies")
            os.makedirs(cookie_dir)
            old, fresh = (os.path.join(cookie_dir, f"cookies-{n}.txt") for n in ("old", "fresh"))
            for path in (old, fresh):
                with open(path, "w", encoding="utf-8") as file:
                    file.write("c")
            os.utime(old, (1, 1))
            with mock.patch.object(cookie_jar, "CACHE_DIR", base), \
                    mock.patch.object(cookie_jar, "COOKIE_DIR", cookie_dir):
                cookie_jar.cleanup_cookie_files()
            self.assertEqual(os.listdir(cookie_dir), ["cookies-fresh.txt"])

    def test_job_script_removes_its_cookie_file_when_it_ends(self):
        with tempfile.TemporaryDirectory() as base:
            cookie = os.path.join(base, "it's $(x).txt")
            with open(cookie, "w", encoding="utf-8") as file:
                file.write("c")
            pid_file = os.path.join(base, "job.pid")
            script = os.path.join(base, "job.sh")
            with open(script, "w", encoding="utf-8") as file:
                file.write(terminal_commands.build_job_script("exit 3", pid_file, [cookie]))
            self.assertEqual(subprocess.run(["/bin/bash", script]).returncode, 3)
            self.assertFalse(os.path.exists(cookie))
            self.assertFalse(os.path.exists(pid_file))

    def test_requests_only_get_cookies_their_tool_reads(self):
        urls = yt_dlp_host.cookie_urls
        page = {"page_url": "https://www.facebook.com/watch"}
        self.assertEqual(urls(page, "download", "aria2c", "https://cdn.example/v.mp4", ""), [])
        self.assertEqual(urls({}, "download", "subliminal", "/tmp/movie.mkv", ""), [])
        self.assertEqual(urls({}, "download", "spotdl", "artist song", ""), yt_dlp_host.SPOTDL_COOKIE_URLS)
        self.assertEqual(
            urls(page, "get_formats", "ytdlp", "https://www.facebook.com/reel/1", "https://video.fbcdn.net/v.mp4"),
            ["https://www.facebook.com/reel/1", "https://video.fbcdn.net/v.mp4", "https://www.facebook.com/watch"],
        )

    def test_a_download_that_never_starts_removes_its_cookie_file(self):
        with tempfile.TemporaryDirectory() as base:
            cookie = os.path.join(base, "c.txt")
            with open(cookie, "w", encoding="utf-8") as file:
                file.write("c")
            with mock.patch.object(download_dispatcher, "resolve_executable", return_value=""), \
                    mock.patch.object(download_options, "SAVE_DIRS", {"Downloads": base}):
                result = download_dispatcher.run_download({}, "https://example.com/v", "ytdlp", cookie)
            self.assertEqual(result["status"], "error")
            self.assertFalse(os.path.exists(cookie))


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
        self.assertNotIn("--cookies", args)
        request["cookie_file"] = "/tmp/job-cookies.txt"
        args = download_dispatcher.build_ytdlp_args(request, "%(title)s.%(ext)s")
        self.assertEqual(args[args.index("--cookies") + 1], "/tmp/job-cookies.txt")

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

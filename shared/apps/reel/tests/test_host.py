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

import cli_status
import cookie_jar
import download_dispatcher
import download_options
import firefox_cookies
import helium_cookies
import job_manager
import job_runner
import mpv_player
import runtime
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

    def test_requests_only_get_cookies_their_tool_reads(self):
        urls = yt_dlp_host.cookie_urls
        page = {"page_url": "https://www.facebook.com/watch"}
        # Cookie-less primaries still export cookies when an auto-fallback candidate reads them,
        # so a fallback attempt does not silently lose the session (audit fix).
        self.assertEqual(
            urls(page, "download", "gopeed", "https://cdn.example/v.mp4", ""),
            ["https://cdn.example/v.mp4", "https://www.facebook.com/watch"],
        )
        self.assertEqual(
            urls(page, "download", "n-m3u8dl-re", "https://cdn.example/m.m3u8", ""),
            ["https://cdn.example/m.m3u8", "https://www.facebook.com/watch"],
        )
        self.assertEqual(
            urls({"page_url": "https://gofile.io/d/abc"}, "download", "cyberdrop-dl", "https://gofile.io/d/abc", ""),
            ["https://gofile.io/d/abc", "https://gofile.io/d/abc"],
        )
        self.assertEqual(
            urls(page, "get_formats", "ytdlp", "https://www.facebook.com/reel/1", "https://video.fbcdn.net/v.mp4"),
            ["https://www.facebook.com/reel/1", "https://video.fbcdn.net/v.mp4", "https://www.facebook.com/watch"],
        )

    def test_a_download_that_never_starts_removes_its_cookie_file(self):
        with tempfile.TemporaryDirectory() as base:
            cookie = os.path.join(base, "cookies-test.txt")
            with open(cookie, "w", encoding="utf-8") as file:
                file.write("c")
            with mock.patch.object(cookie_jar, "COOKIE_DIR", base), \
                    mock.patch.object(download_dispatcher, "resolve_executable", return_value=""), \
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

    def test_gopeed_and_removed_downloader_sources(self):
        magnet = "magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567&dn=test"
        self.assertEqual(yt_dlp_host.normalize_source(magnet, "download", "gopeed"), magnet)
        self.assertEqual(
            yt_dlp_host.normalize_source("https://example.com/file.zip", "download", "gopeed"),
            "https://example.com/file.zip",
        )
        self.assertIn("status", yt_dlp_host.normalize_source("file:///tmp/x", "download", "gopeed"))
        self.assertIn("status", yt_dlp_host.normalize_source("--exec=x", "download", "gopeed"))
        self.assertIn("status", yt_dlp_host.normalize_source(magnet + "\n", "download", "gopeed"))
        self.assertEqual(yt_dlp_host.normalize_downloader("spotdl"), "ytdlp")
        self.assertEqual(yt_dlp_host.normalize_downloader("subliminal"), "ytdlp")
        self.assertEqual(yt_dlp_host.normalize_downloader("aria2c"), "ytdlp")
        self.assertEqual(yt_dlp_host.normalize_downloader("cyberdrop-dl"), "cyberdrop-dl")
        self.assertEqual(yt_dlp_host.normalize_downloader("gopeed"), "gopeed")
        self.assertEqual(yt_dlp_host.normalize_downloader("n-m3u8dl-re"), "n-m3u8dl-re")

    def test_cyberdropdl_and_gopeed_dispatch_end_options_before_url(self):
        with tempfile.TemporaryDirectory() as base:
            captured = []

            def fake_start(spec, **_kwargs):
                captured.append(spec)
                return {"status": "success", "job_id": "job-test-1234", "job": {"job_id": "job-test-1234"}}

            with mock.patch.object(download_options, "SAVE_DIRS", {"Downloads": base}), \
                    mock.patch.object(download_dispatcher, "resolve_executable", return_value="/bin/tool"), \
                    mock.patch.object(job_manager, "start_background_job", side_effect=fake_start):
                res_cd = download_dispatcher.run_download(
                    {"save_dir": "Downloads"}, "https://gofile.io/d/abc", "cyberdrop-dl", "/tmp/c.txt"
                )
                res_gp = download_dispatcher.run_download(
                    {"save_dir": "Downloads", "thread_count": 12}, "https://example.com/a.zip", "gopeed", ""
                )
            self.assertEqual(res_cd["status"], "success")
            self.assertEqual(res_gp["status"], "success")
            cd_args = captured[0]["engines"][0]["args"]
            self.assertEqual(cd_args[0], "download")
            self.assertEqual(cd_args[cd_args.index("--download-folder") + 1], base)
            self.assertEqual(cd_args[cd_args.index("--ui") + 1], "disabled")
            self.assertEqual(cd_args[cd_args.index("--cookies") + 1], "/tmp/c.txt")
            self.assertEqual(cd_args[-2:], ["--", "https://gofile.io/d/abc"])
            self.assertEqual(captured[0]["engines"][1]["engine"], "ytdlp")
            gp_args = captured[1]["engines"][0]["args"]
            self.assertEqual(gp_args, ["-D", base, "-C", "12", "--", "https://example.com/a.zip"])
            self.assertIn("cyberdrop-dl", [e["engine"] for e in captured[1]["engines"]])

    def test_nm3u8dl_falls_back_to_ytdlp_when_missing(self):
        with tempfile.TemporaryDirectory() as base:
            def fake_resolve(path):
                return "" if "N_m3u8DL-RE" in path else "/opt/homebrew/bin/yt-dlp"

            with mock.patch.object(download_options, "SAVE_DIRS", {"Downloads": base}), \
                    mock.patch.object(download_dispatcher, "resolve_executable", side_effect=fake_resolve):
                request = download_dispatcher.build_download_request(
                    {"save_dir": "Downloads"}, "https://cdn.example/master.m3u8", "n-m3u8dl-re"
                )
                request["cookie_file"] = ""
                candidates = download_dispatcher.build_engine_candidates(request)
            self.assertEqual(candidates[0]["engine"], "ytdlp")

    def test_job_id_rejects_traversal(self):
        self.assertEqual(job_manager.validate_job_id("job-ytdlp-abc123"), "job-ytdlp-abc123")
        for bad in ("../secret", "job-../x", "job-a/b", "", "notajob"):
            with self.subTest(bad=bad):
                self.assertEqual(job_manager.validate_job_id(bad), "")

    def test_job_runner_progress_parsing(self):
        parsed = job_runner.parse_progress("[download]  45.2% of ~120.50MiB at    5.23MiB/s ETA 00:12")
        self.assertEqual(parsed, {"progress": 45.2, "size": "120.50MiB", "speed": "5.23MiB/s", "eta": "00:12"})
        generic = job_runner.parse_progress("\x1b[32mDownloading 78.5% 4.1 MB/s ETA: 01:05\x1b[0m")
        self.assertEqual(generic, {"progress": 78.5, "size": "", "speed": "4.1MB/s", "eta": "01:05"})
        self.assertEqual(
            job_runner.parse_destination_title(
                '[Merger] Merging formats into "/Users/u/Downloads/Cool Video [abc12345].mp4"'
            ),
            "Cool Video",
        )
        self.assertEqual(
            job_runner.parse_destination_title("[download] Destination: /tmp/Clip [id1234].f137.mp4"),
            "Clip",
        )
        self.assertIsNone(job_runner.parse_progress("just a normal log line"))

    def test_ytdlp_uses_stable_template_and_continue_for_resume(self):
        with tempfile.TemporaryDirectory() as base, \
                mock.patch.object(download_options, "SAVE_DIRS", {"Downloads": base}):
            req = download_dispatcher.build_download_request(
                {"save_dir": "Downloads"}, "https://www.youtube.com/watch?v=abc", "ytdlp"
            )
            self.assertNotIn("%(epoch)s", req["output_template"])
            self.assertEqual(req["output_template"], "%(title).160B [%(id)s].%(ext)s")
            args = download_dispatcher.build_ytdlp_args(req, req["output_template"])
            self.assertIn("--continue", args)

            # A resumed job preserves its exact saved output_template.
            resumed = download_dispatcher.build_download_request(
                {"save_dir": "Downloads", "output_template": "My Video [abc].%(ext)s"},
                "https://www.youtube.com/watch?v=abc",
                "ytdlp",
            )
            self.assertEqual(resumed["output_template"], "My Video [abc].%(ext)s")

            # Hostile template paths are rejected.
            bad = download_dispatcher.build_download_request(
                {"save_dir": "Downloads", "output_template": "../evil.%(ext)s"},
                "https://www.youtube.com/watch?v=abc",
                "ytdlp",
            )
            self.assertEqual(bad["output_template"], "%(title).160B [%(id)s].%(ext)s")

    def test_stop_job_marks_paused_and_keeps_progress(self):
        with tempfile.TemporaryDirectory() as base, \
                mock.patch.object(job_manager.runtime, "JOBS_DIR", base), \
                mock.patch.object(job_manager, "is_pid_alive", return_value=False), \
                mock.patch.object(job_manager, "is_job_runner_pid", return_value=False):
            job_id = "job-ytdlp-pause01"
            job_manager.write_job_state(job_id, {
                "job_id": job_id,
                "url": "https://www.youtube.com/watch?v=abc",
                "status": "running",
                "engine": "ytdlp",
                "progress": 64.5,
                "size": "50.00MiB",
                "output_template": "%(title).160B [%(id)s].%(ext)s",
                "created_at": 1.0,
            })
            res = job_manager.stop_job(job_id, pause=True)
            self.assertEqual(res["status"], "success")
            self.assertEqual(res["job"]["status"], "paused")
            self.assertEqual(res["job"]["progress"], 64.5)
            self.assertEqual(res["job"]["size"], "50.00MiB")

    def test_switching_job_starts_a_new_run_and_stale_runner_cannot_overwrite_state(self):
        with tempfile.TemporaryDirectory() as base, \
                mock.patch.object(job_manager.runtime, "JOBS_DIR", base):
            job_id = "job-ytdlp-race01"
            job_manager.write_job_state(job_id, {
                "job_id": job_id,
                "url": "https://example.com/v",
                "status": "running",
                "engine": "ytdlp",
                "attempts": [],
                "created_at": 1.0,
                "run_id": "old-run",
            })
            spec = {
                "url": "https://example.com/v",
                "page_url": "",
                "title": "Demo",
                "requested_engine": "ytdlp",
                "engines": [{"engine": "ytdlp", "binary": "/bin/echo", "args": []}],
                "save_dir": base,
                "save_dir_label": "Downloads",
                "format_val": "best",
                "output_template": "",
                "item_limit": 0,
                "thread_count": 4,
                "cookie_file": "",
            }
            fake_proc = mock.Mock(pid=4321)
            with mock.patch.object(job_manager.subprocess, "Popen", return_value=fake_proc) as popen:
                res = job_manager.start_background_job(spec, existing_job_id=job_id, reset_progress=True)
            self.assertEqual(res["status"], "success")
            state = job_manager.read_job_state(job_id)
            self.assertTrue(state["run_id"])
            self.assertNotEqual(state["run_id"], "old-run")
            self.assertEqual(popen.call_args[0][0][-1], state["run_id"])

            # The old runner finishing late must not write its paused/final state.
            stale = dict(state, run_id="old-run", status="paused", attempts=[{"engine": "ytdlp", "code": 1}])
            self.assertFalse(job_runner._save_state(job_id, stale))
            current = job_manager.read_job_state(job_id)
            self.assertEqual(current["run_id"], state["run_id"])
            self.assertEqual(current["status"], "running")
            self.assertEqual(current["attempts"], [])

            # ...and its stop poll notices the newer run owns the job.
            job_runner._STATE["run_id"] = "old-run"
            job_runner._STATE["stop_requested"] = False
            self.assertTrue(job_runner._is_stop_requested(job_id))

    def test_stale_runner_exits_without_touching_newer_state_or_spec(self):
        with tempfile.TemporaryDirectory() as base, \
                mock.patch.object(job_manager.runtime, "JOBS_DIR", base):
            job_id = "job-ytdlp-race02"
            _, spec_path, _ = job_manager.job_paths(job_id)
            new_spec = {
                "run_id": "new-run",
                "url": "https://example.com/v",
                "cookie_file": "",
                "engines": [{"engine": "ytdlp", "binary": "/bin/echo", "args": []}],
            }
            runtime.write_private_file(spec_path, json.dumps(new_spec))
            job_manager.write_job_state(job_id, {
                "job_id": job_id,
                "url": "https://example.com/v",
                "status": "running",
                "engine": "ytdlp",
                "run_id": "new-run",
                "attempts": [],
                "created_at": 1.0,
            })

            # An old runner launched with the previous run id sees the newer spec
            # and exits without deleting it or touching the state.
            self.assertEqual(job_runner.run_job(job_id, "old-run"), 1)
            self.assertTrue(os.path.exists(spec_path))
            state = job_manager.read_job_state(job_id)
            self.assertEqual(state["run_id"], "new-run")
            self.assertEqual(state["status"], "running")
            self.assertEqual(state["attempts"], [])

            # Even without an argv run id, a stale spec never overwrites a newer state.
            runtime.write_private_file(spec_path, json.dumps(dict(new_spec, run_id="old-run")))
            self.assertEqual(job_runner.run_job(job_id), 1)
            state = job_manager.read_job_state(job_id)
            self.assertEqual(state["run_id"], "new-run")
            self.assertEqual(state["status"], "running")
            self.assertEqual(state["attempts"], [])

    def test_job_runner_executes_fallback_and_cleans_cookie(self):
        with tempfile.TemporaryDirectory() as base, \
                mock.patch.object(job_manager.runtime, "JOBS_DIR", base), \
                mock.patch.object(cookie_jar, "COOKIE_DIR", base):
            cookie = os.path.join(base, "cookies-fallback.txt")
            with open(cookie, "w", encoding="utf-8") as file:
                file.write("secret-cookie")
            job_id = "job-test-fallback01"
            _, spec_path, log_path = job_manager.job_paths(job_id)
            spec = {
                "url": "https://example.com/item",
                "title": "Demo",
                "requested_engine": "ytdlp",
                "save_dir": base,
                "save_dir_label": "Downloads",
                "format_val": "best",
                "item_limit": 0,
                "thread_count": 4,
                "cookie_file": cookie,
                "engines": [
                    {"engine": "ytdlp", "binary": "/usr/bin/false", "args": []},
                    {"engine": "gallery-dl", "binary": "/bin/echo", "args": ["[download]  100.0% at 2MiB/s ETA 00:00"]},
                ],
            }
            runtime.write_private_file(spec_path, json.dumps(spec))
            job_manager.write_job_state(job_id, {
                "job_id": job_id,
                "url": spec["url"],
                "status": "running",
                "engine": "ytdlp",
                "attempts": [],
                "created_at": 1.0,
            })
            exit_code = job_runner.run_job(job_id)
            self.assertEqual(exit_code, 0)
            self.assertFalse(os.path.exists(cookie))
            self.assertFalse(os.path.exists(spec_path))
            state = job_manager.read_job_state(job_id)
            self.assertEqual(state["status"], "done")
            self.assertTrue(state["fallback_used"])
            self.assertEqual(state["engine"], "gallery-dl")
            self.assertEqual(state["attempts"], [{"engine": "ytdlp", "code": 1}, {"engine": "gallery-dl", "code": 0}])
            self.assertIn("Completed via gallery-dl", job_manager.read_log_tail(log_path))

    def test_cli_status_normalizes_gopeed_help_output(self):
        fake = mock.Mock(returncode=0, stdout="", stderr="Usage of gopeed:\n  -C int\n")
        with mock.patch.object(cli_status.subprocess, "run", return_value=fake):
            info = cli_status.run_version_check("/opt/homebrew/bin/gopeed", ["-h"])
        self.assertTrue(info["available"])
        self.assertEqual(info["version"], "CLI ready")


class VideoInfoTests(unittest.TestCase):
    def test_metadata_request_has_timeout_and_single_entry(self):
        # run_ytdlp_info now streams through a bounded Popen capture (audit fix):
        # mock Popen with pipe-like streams instead of subprocess.run.
        fake_proc = mock.Mock()
        fake_proc.stdout = io.BytesIO(b'{"title": "first"}\n{"title": "second"}\n')
        fake_proc.stderr = io.BytesIO(b"")
        fake_proc.wait.return_value = 0
        with mock.patch.object(video_info, "resolve_executable", return_value="/opt/homebrew/bin/yt-dlp"), \
                mock.patch.object(video_info.subprocess, "Popen", return_value=fake_proc) as popen:
            info = video_info.run_ytdlp_info("https://example.com/playlist")
        self.assertEqual(info["title"], "first")
        cmd = popen.call_args[0][0]
        self.assertIn("--playlist-items", cmd)
        self.assertEqual(cmd[-2:], ["--", "https://example.com/playlist"])
        self.assertEqual(fake_proc.wait.call_args[1]["timeout"], video_info.YTDLP_INFO_TIMEOUT_SECONDS)

    def test_timeout_returns_error(self):
        with mock.patch.object(video_info, "run_ytdlp_info",
                               side_effect=subprocess.TimeoutExpired(cmd="yt-dlp", timeout=1)):
            res = video_info.get_video_info("https://example.com/v")
        self.assertEqual(res["status"], "error")
        self.assertIn("timed out", res["message"])

    def test_build_resolutions_defaults_to_best_when_no_heights(self):
        resolutions = video_info.build_resolutions([{"format_id": "0", "ext": "mp4"}])
        self.assertEqual(resolutions[0], {"label": "Best Quality (Default)", "value": "best"})
        self.assertEqual(resolutions[-1], {"label": "Audio MP3", "value": "audio_mp3"})

    def test_manual_engine_pin_disables_fallback_to_ytdlp(self):
        with tempfile.TemporaryDirectory() as base, \
                mock.patch.object(download_options, "SAVE_DIRS", {"Downloads": base}), \
                mock.patch.object(download_dispatcher, "resolve_executable", return_value="/bin/tool"):
            req = download_dispatcher.build_download_request(
                {"save_dir": "Downloads", "auto_fallback": 0},
                "https://gofile.io/d/abc",
                "cyberdrop-dl",
            )
            req["cookie_file"] = ""
            candidates = download_dispatcher.build_engine_candidates(req)
            self.assertEqual([c["engine"] for c in candidates], ["cyberdrop-dl"])

    def test_cyberdrop_silent_failure_detection(self):
        bad_tail = "INFO Downloaded: 0 files\nINFO Failed: 1 files\nINFO HLS Seg Error: 1"
        ok_tail = "INFO Downloaded: 3 files\nINFO Failed: 0 files"
        self.assertTrue(job_runner.did_cyberdrop_fail_silently("cyberdrop-dl", bad_tail))
        self.assertFalse(job_runner.did_cyberdrop_fail_silently("cyberdrop-dl", ok_tail))
        self.assertFalse(job_runner.did_cyberdrop_fail_silently("ytdlp", bad_tail))

    def test_nm3u8dl_uses_private_tmp_dir_and_referer(self):
        with tempfile.TemporaryDirectory() as base, \
                mock.patch.object(download_options, "SAVE_DIRS", {"Downloads": base}), \
                mock.patch.object(download_dispatcher, "CACHE_DIR", base), \
                mock.patch.object(download_dispatcher, "resolve_executable", return_value="/bin/nm3u8"):
            req = download_dispatcher.build_download_request(
                {"save_dir": "Downloads", "page_url": "https://site.example/watch/1"},
                "https://cdn.example/hls/index.m3u8",
                "n-m3u8dl-re",
            )
            candidate = download_dispatcher._candidate_nm3u8dl(req)
            self.assertEqual(candidate["args"][candidate["args"].index("--tmp-dir") + 1], os.path.join(base, "tmp"))
            self.assertIn("Referer: https://site.example/watch/1", candidate["args"])
            self.assertIn("Origin: https://site.example", candidate["args"])
            self.assertTrue(any(arg.startswith("User-Agent: Mozilla/5.0") for arg in candidate["args"]))


if __name__ == "__main__":
    unittest.main()

"""Hardening tests for the Reel native host: single-label hosts, cookie file
permissions. Kept in a separate file so the original host tests stay as they
were written (they would fail on the old behaviour).
"""
import os
import sqlite3
import stat
import sys
import tempfile
import unittest
from unittest import mock

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _find_host_dir(start):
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
import firefox_cookies
import helium_cookies
import url_tools

# Tests must never read the real browser cookie stores.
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


class SingleLabelHostTests(unittest.TestCase):
    def test_validate_url_rejects_a_single_label_host(self):
        for value in (
            "https://com/",
            "https://com",
            "http://localhost:8080/video",
            "https://intranet/file.mp4",
            "https://com./",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError):
                url_tools.validate_url(value)

    def test_validate_url_still_accepts_real_domains_and_ips(self):
        for value in (
            "https://example.com/video",
            "https://m.bbc.co.uk/iplayer",
            "http://113.161.160.233/ris",
            "https://www.facebook.com/reel/1",
        ):
            with self.subTest(value=value):
                self.assertEqual(url_tools.validate_url(value), value)

    def test_site_root_is_never_a_single_label(self):
        self.assertEqual(cookie_jar.site_root("com"), "")
        self.assertEqual(cookie_jar.site_root("localhost"), "")
        self.assertEqual(cookie_jar.site_root(""), "")
        self.assertEqual(cookie_jar.site_root("."), "")
        # A bare public suffix is not a registrable site either.
        self.assertEqual(cookie_jar.site_root("co.uk"), "")
        self.assertEqual(cookie_jar.site_root("github.io"), "")

    def test_site_root_unchanged_for_real_hosts(self):
        self.assertEqual(cookie_jar.site_root("www.youtube.com"), "youtube.com")
        self.assertEqual(cookie_jar.site_root("m.bbc.co.uk"), "bbc.co.uk")
        self.assertEqual(cookie_jar.site_root("user.github.io"), "user.github.io")
        self.assertEqual(cookie_jar.site_root("113.161.160.233"), "113.161.160.233")

    def test_a_single_label_url_yields_no_cookie_roots(self):
        self.assertEqual(cookie_jar.cookie_roots(["https://com/"]), set())
        self.assertEqual(cookie_jar.cookie_roots(["https://com/", "https://localhost/x"]), set())
        self.assertEqual(cookie_jar.cookie_roots(["https://www.youtube.com/watch?v=1"]), {"youtube.com", "google.com"})

    def test_cookies_for_a_tld_are_never_exported(self):
        with tempfile.TemporaryDirectory() as base:
            source_db = os.path.join(base, "cookies.sqlite")
            conn = sqlite3.connect(source_db)
            conn.execute(
                "CREATE TABLE moz_cookies (host TEXT, path TEXT, isSecure INT, name TEXT, value TEXT, expiry INT)"
            )
            for host, name in ((".com", "every_com_site"), ("com", "tld_session"), (".youtube.com", "LOGIN_INFO")):
                conn.execute("INSERT INTO moz_cookies VALUES (?, '/', 1, ?, 'v', 1700000000)", (host, name))
            conn.commit()
            conn.close()

            cache_dir = os.path.join(base, "cache")
            cookie_dir = os.path.join(cache_dir, "cookies")
            os.makedirs(cache_dir)
            with mock.patch.object(firefox_cookies, "CACHE_DIR", cache_dir), \
                    mock.patch.object(cookie_jar, "CACHE_DIR", cache_dir), \
                    mock.patch.object(cookie_jar, "COOKIE_DIR", cookie_dir), \
                    mock.patch.object(firefox_cookies, "find_firefox_cookie_dbs", return_value=[source_db]):
                self.assertEqual(cookie_jar.export_cookies(["https://com/"], caller="firefox"), "")
                path = cookie_jar.export_cookies(["https://www.youtube.com/watch?v=1"], caller="firefox")
            with open(path, encoding="utf-8") as file:
                names = sorted(line.split("\t")[5] for line in file if line.strip() and not line.startswith("#"))
            self.assertEqual(names, ["LOGIN_INFO"])


class CookieFilePermissionTests(unittest.TestCase):
    def _private_cookie_dir(self, base):
        cookie_dir = os.path.join(base, "cache", "cookies")
        return cookie_dir

    def test_copy_is_0600_from_creation(self):
        with tempfile.TemporaryDirectory() as base:
            cookie_dir = self._private_cookie_dir(base)
            source = os.path.join(base, "cookies-source.txt")
            with open(source, "w", encoding="utf-8") as file:
                file.write("# Netscape HTTP Cookie File\n\n.com\tTRUE\t/\tTRUE\t0\tname\tvalue\n")
            old_umask = os.umask(0o000)
            try:
                with mock.patch.object(cookie_jar, "COOKIE_DIR", cookie_dir):
                    copy = cookie_jar.copy_cookie_file(source)
            finally:
                os.umask(old_umask)
            self.assertTrue(copy.startswith(cookie_dir + os.sep))
            self.assertEqual(stat.S_IMODE(os.stat(copy).st_mode), 0o600)
            with open(copy, encoding="utf-8") as file:
                self.assertIn("name\tvalue", file.read())

    def test_copy_refuses_to_write_through_an_existing_path(self):
        with tempfile.TemporaryDirectory() as base:
            cookie_dir = self._private_cookie_dir(base)
            os.makedirs(cookie_dir, mode=0o700)
            source = os.path.join(base, "cookies-source.txt")
            with open(source, "w", encoding="utf-8") as file:
                file.write("cookie\n")
            victim = os.path.join(cookie_dir, "cookies-fixed.txt")
            with open(victim, "w", encoding="utf-8") as file:
                file.write("original\n")
            with mock.patch.object(cookie_jar, "COOKIE_DIR", cookie_dir), \
                    mock.patch.object(cookie_jar, "new_cookie_path", return_value=victim):
                # O_EXCL means an occupied path is never overwritten; after the
                # retries the call fails instead of leaking into the file.
                with self.assertRaises(OSError):
                    cookie_jar.copy_cookie_file(source)
                self.assertTrue(os.path.exists(victim))
            with open(victim, encoding="utf-8") as file:
                self.assertEqual(file.read(), "original\n")
            self.assertEqual(
                sorted(os.listdir(cookie_dir)),
                ["cookies-fixed.txt"],
                "no partial copy is left behind",
            )

    def test_missing_source_yields_no_copy(self):
        with tempfile.TemporaryDirectory() as base:
            with mock.patch.object(cookie_jar, "COOKIE_DIR", self._private_cookie_dir(base)):
                self.assertEqual(cookie_jar.copy_cookie_file(""), "")
                self.assertEqual(cookie_jar.copy_cookie_file(os.path.join(base, "nope.txt")), "")


if __name__ == "__main__":
    unittest.main()

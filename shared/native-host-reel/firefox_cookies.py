import glob
import os
import shutil
import sqlite3
import tempfile

from runtime import (
    CACHE_DIR,
    cleanup_stale_temp_files,
    ensure_private_dir,
    remove_sqlite_copy,
)

FIREFOX_PROFILES_DIR = os.path.expanduser("~/Library/Application Support/Firefox/Profiles")


def _ensure_cache_dir():
    ensure_private_dir(CACHE_DIR)
    cleanup_stale_temp_files(CACHE_DIR)


def find_firefox_cookie_dbs():
    pattern = os.path.join(FIREFOX_PROFILES_DIR, "*", "cookies.sqlite")
    found = glob.glob(pattern)

    def sort_key(p):
        if "dev-edition" in p:
            return 0
        if "default-release" in p:
            return 1
        return 2

    return sorted(found, key=sort_key)


def format_netscape_cookie(host, path, is_secure, name, value, expiry):
    secure_str = "TRUE" if is_secure else "FALSE"
    include_subdomains = "TRUE" if host.startswith(".") else "FALSE"

    if expiry and expiry > 100000000000:
        expiry_sec = int(expiry // 1000)
    else:
        expiry_sec = int(expiry) if expiry and expiry > 0 else 0

    return (
        f"{host}\t{include_subdomains}\t{path}\t"
        f"{secure_str}\t{expiry_sec}\t{name}\t{value}"
    )


def read_cookie_lines():
    """Cookies from the first Firefox profile that has any, as (host, Netscape
    line) pairs, or None when there is no Firefox profile. Nothing is written
    to disk here; the caller keeps only the sites it needs."""
    _ensure_cache_dir()
    dbs = find_firefox_cookie_dbs()
    if not dbs:
        return None

    fd, temp_db_path = tempfile.mkstemp(suffix=".sqlite", dir=CACHE_DIR)
    os.close(fd)
    rows = []
    try:
        for db_path in dbs:
            try:
                rows = _read_cookie_rows(db_path, temp_db_path)
            except Exception:
                rows = []
            finally:
                remove_sqlite_copy(temp_db_path)
            if rows:
                break
    finally:
        remove_sqlite_copy(temp_db_path)

    return [
        (host, format_netscape_cookie(host, path, is_secure, name, value or "", expiry))
        for host, path, is_secure, name, value, expiry in rows
        if host and name
    ]


def _read_cookie_rows(db_path, temp_db_path):
    """Copies a live cookies.sqlite (plus its WAL, so recent logins are seen)
    to a private temp path and reads it there; Firefox keeps the original locked."""
    shutil.copyfile(db_path, temp_db_path)
    os.chmod(temp_db_path, 0o600)
    wal_path = f"{db_path}-wal"
    if os.path.exists(wal_path):
        shutil.copyfile(wal_path, f"{temp_db_path}-wal")
        os.chmod(f"{temp_db_path}-wal", 0o600)
    conn = sqlite3.connect(temp_db_path)
    try:
        return conn.execute("SELECT host, path, isSecure, name, value, expiry FROM moz_cookies").fetchall()
    finally:
        conn.close()

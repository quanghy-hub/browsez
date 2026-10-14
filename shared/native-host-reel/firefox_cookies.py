import glob
import os
import shutil
import sqlite3
import tempfile
import time

from runtime import (
    CACHE_DIR,
    cleanup_stale_temp_files,
    ensure_private_dir,
    remove_sqlite_copy,
    write_private_file,
)

COOKIE_FILE_HEADER = (
    "# Netscape HTTP Cookie File\n"
    "# http://curl.haxx.se/rfc/cookie_spec.html\n"
    "# This is a generated file!  Do not edit.\n\n"
)


def _ensure_cache_dir():
    ensure_private_dir(CACHE_DIR)
    cleanup_stale_temp_files(CACHE_DIR)


def _cookies_are_fresh(cookie_file_path, max_age_seconds):
    try:
        if not os.path.exists(cookie_file_path) or os.path.getsize(cookie_file_path) == 0:
            return False
        age = time.time() - os.path.getmtime(cookie_file_path)
        return age < max_age_seconds
    except Exception:
        return False


def find_firefox_cookie_dbs():
    base = os.path.expanduser("~/Library/Application Support/Firefox/Profiles")
    pattern = os.path.join(base, "*", "cookies.sqlite")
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


def refresh_firefox_cookies(cookie_file_path, force=False, max_age_seconds=1800):
    _ensure_cache_dir()

    if not force and _cookies_are_fresh(cookie_file_path, max_age_seconds):
        return False

    dbs = find_firefox_cookie_dbs()
    if not dbs:
        return False

    temp_db_path = None
    try:
        fd, temp_db_path = tempfile.mkstemp(suffix=".sqlite", dir=CACHE_DIR)
        os.close(fd)

        # Iterate through candidate DBs, extract from first working one
        extracted_rows = []
        for db_path in dbs:
            try:
                rows = _read_cookie_rows(db_path, temp_db_path)
                if rows:
                    extracted_rows = rows
                    break
            except Exception:
                continue
            finally:
                remove_sqlite_copy(temp_db_path)

        if not extracted_rows:
            return False

        lines = [COOKIE_FILE_HEADER]
        for host, path, is_secure, name, value, expiry in extracted_rows:
            if not host or not name:
                continue
            lines.append(format_netscape_cookie(host, path, is_secure, name, value or "", expiry) + "\n")
        write_private_file(cookie_file_path, "".join(lines))
        return True
    except Exception:
        return False
    finally:
        remove_sqlite_copy(temp_db_path)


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

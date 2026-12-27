import glob
import os
import re
import shutil
import sqlite3
import tempfile
import urllib.parse

_CONTROL_RE = re.compile(r"[\r\n\t\x00]")


def _clean_field(value):
    return _CONTROL_RE.sub("", str(value or ""))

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
    host = _clean_field(host)
    path = _clean_field(path)
    name = _clean_field(name)
    value = _clean_field(value)
    secure_str = "TRUE" if is_secure else "FALSE"
    include_subdomains = "TRUE" if host.startswith(".") else "FALSE"

    try:
        expiry_num = float(expiry or 0)
    except (TypeError, ValueError):
        expiry_num = 0
    if expiry_num > 100000000000:
        expiry_sec = int(expiry_num // 1000)
    else:
        expiry_sec = int(expiry_num) if expiry_num > 0 else 0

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
    # Prefer the default release profile only: merging across all
    # profiles let a dev-edition profile (listed first) win duplicate
    # cookies over the profile the user actually browses with. Fall
    # back to all profiles (dev demoted last) only when no
    # default-release profile exists.
    release_dbs = [p for p in dbs if "default-release" in p]
    if release_dbs:
        dbs = release_dbs
    else:
        dbs = [p for p in dbs if "dev-edition" not in p] + [p for p in dbs if "dev-edition" in p]

    fd, temp_db_path = tempfile.mkstemp(suffix=".sqlite", dir=CACHE_DIR)
    os.close(fd)
    rows = []
    seen = set()
    try:
        # Merge across every profile: the first profile may hold no cookie
        # for the requested site while a later one does. Highest-priority
        # profiles come first in `dbs`, so first occurrence wins on dupes.
        for db_path in dbs:
            try:
                profile_rows = _read_cookie_rows(db_path, temp_db_path)
            except Exception:
                profile_rows = []
            finally:
                remove_sqlite_copy(temp_db_path)
            # First profile wins on duplicates (release profile above).
            for row in profile_rows or []:
                key = (row[0], row[1], row[3])
                if key in seen:
                    continue
                seen.add(key)
                rows.append(row)
    finally:
        remove_sqlite_copy(temp_db_path)

    lines = []
    for host, path, is_secure, name, value, expiry in rows:
        clean_host = _clean_field(host)
        clean_name = _clean_field(name)
        if not clean_host or not clean_name:
            continue
        lines.append((
            clean_host,
            format_netscape_cookie(host, path, is_secure, name, value or "", expiry),
        ))
    return lines


def _read_cookie_rows(db_path, temp_db_path):
    """Reads a live cookies.sqlite via the SQLite backup API.

    Sequentially copyfile-ing DB then WAL then SHM is not a snapshot:
    Firefox can write between copies, yielding a torn mix. The backup
    API gives a transactionally consistent copy (WAL included) of the
    live, locked original. Falls back to copying all three files as
    one step before opening if the read-only backup is refused.
    """
    remove_sqlite_copy(temp_db_path)
    try:
        uri = "file:" + urllib.parse.quote(os.path.abspath(db_path)) + "?mode=ro"
        src = sqlite3.connect(uri, uri=True)
        try:
            dst = sqlite3.connect(temp_db_path)
            try:
                src.backup(dst)
            finally:
                dst.close()
        finally:
            src.close()
        os.chmod(temp_db_path, 0o600)
    except Exception:
        remove_sqlite_copy(temp_db_path)
        shutil.copyfile(db_path, temp_db_path)
        os.chmod(temp_db_path, 0o600)
        # One snapshot step: all sidecars copied before the copy is opened.
        for suffix in ("-wal", "-shm"):
            sidecar = f"{db_path}{suffix}"
            if os.path.exists(sidecar):
                try:
                    shutil.copyfile(sidecar, f"{temp_db_path}{suffix}")
                    os.chmod(f"{temp_db_path}{suffix}", 0o600)
                except OSError:
                    continue
    conn = sqlite3.connect(temp_db_path)
    try:
        return conn.execute("SELECT host, path, isSecure, name, value, expiry FROM moz_cookies").fetchall()
    finally:
        conn.close()

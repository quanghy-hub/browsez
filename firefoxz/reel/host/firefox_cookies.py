import glob
import os
import shutil
import sqlite3
import tempfile
import time

CACHE_DIR = os.path.expanduser("~/.cache/reel")


def _ensure_cache_dir():
    os.makedirs(CACHE_DIR, exist_ok=True)
    os.chmod(CACHE_DIR, 0o700)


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
        with tempfile.NamedTemporaryFile(suffix=".sqlite", dir=CACHE_DIR, delete=False) as tmp:
            temp_db_path = tmp.name
            os.chmod(temp_db_path, 0o600)

        # Iterate through candidate DBs, extract from first working one
        extracted_rows = []
        for db_path in dbs:
            try:
                shutil.copyfile(db_path, temp_db_path)
                conn = sqlite3.connect(temp_db_path)
                cursor = conn.cursor()
                cursor.execute(
                    "SELECT host, path, isSecure, name, value, expiry FROM moz_cookies"
                )
                rows = cursor.fetchall()
                conn.close()
                if rows:
                    extracted_rows = rows
                    break
            except Exception:
                continue

        if not extracted_rows:
            return False

        with open(cookie_file_path, "w", encoding="utf-8") as f:
            f.write("# Netscape HTTP Cookie File\n")
            f.write("# http://curl.haxx.se/rfc/cookie_spec.html\n")
            f.write("# This is a generated file!  Do not edit.\n\n")

            for host, path, is_secure, name, value, expiry in extracted_rows:
                if not host or not name:
                    continue
                f.write(
                    format_netscape_cookie(
                        host, path, is_secure, name, value or "", expiry
                    )
                    + "\n"
                )

        os.chmod(cookie_file_path, 0o600)
        return True
    except Exception:
        return False
    finally:
        if temp_db_path and os.path.exists(temp_db_path):
            try:
                os.unlink(temp_db_path)
            except Exception:
                pass

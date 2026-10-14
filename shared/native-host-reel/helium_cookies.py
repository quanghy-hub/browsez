import os
import sys
import sqlite3
import shutil
import hashlib
import ctypes
import ctypes.util
import subprocess
import time
import tempfile

CHROME_EPOCH_OFFSET_US = 11644473600000000
PBKDF2_ITERATIONS = 1003
AES_KEY_LENGTH = 16
HELIUM_SALT = b"saltysalt"
HELIUM_IV = b" " * 16
HELIUM_KEYCHAIN_SERVICE = "Helium Storage Key"
HELIUM_KEYCHAIN_ACCOUNT = "Helium"
HELIUM_COOKIES_DB_PATH = os.path.expanduser(
    "~/Library/Application Support/net.imput.helium/Default/Cookies"
)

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


def _init_crypt_lib():
    libsystem = ctypes.CDLL(ctypes.util.find_library("System"))
    libsystem.CCCrypt.argtypes = [
        ctypes.c_uint32,
        ctypes.c_uint32,
        ctypes.c_uint32,
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_size_t),
    ]
    libsystem.CCCrypt.restype = ctypes.c_int32
    return libsystem


def aes_decrypt(libsystem, key, iv, ciphertext):
    out_size = len(ciphertext)
    out_buf = ctypes.create_string_buffer(out_size)
    out_moved = ctypes.c_size_t(0)
    status = libsystem.CCCrypt(
        1,  # kCCDecrypt
        0,  # kCCAlgorithmAES
        1,  # kCCOptionPKCS7Padding
        key,
        len(key),
        iv,
        ciphertext,
        len(ciphertext),
        out_buf,
        out_size,
        ctypes.byref(out_moved),
    )
    if status != 0:
        raise RuntimeError(f"AES decryption failed with status {status}")
    return out_buf.raw[: out_moved.value]


def get_keychain_password():
    cmd = [
        "security",
        "find-generic-password",
        "-w",
        "-s",
        HELIUM_KEYCHAIN_SERVICE,
        "-a",
        HELIUM_KEYCHAIN_ACCOUNT,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    return res.stdout.strip().encode("utf-8")


def derive_key(password):
    return hashlib.pbkdf2_hmac(
        "sha1", password, HELIUM_SALT, PBKDF2_ITERATIONS, AES_KEY_LENGTH
    )


def get_db_version(conn):
    try:
        cursor = conn.execute("SELECT value FROM meta WHERE key='version'")
        row = cursor.fetchone()
        if row:
            return int(row[0])
    except (sqlite3.Error, ValueError):
        pass
    return 0


def decrypt_value(libsystem, key, iv, encrypted_value, db_version):
    if encrypted_value.startswith(b"v10"):
        data = encrypted_value[3:]
    else:
        data = encrypted_value

    decrypted = aes_decrypt(libsystem, key, iv, data)
    if db_version >= 24:
        decrypted = decrypted[32:]
    return decrypted.decode("utf-8", errors="ignore")


def format_netscape_cookie(
    host_key, path, is_secure, name, value, encrypted_value, expires_utc
):
    secure_str = "TRUE" if is_secure else "FALSE"
    include_subdomains = "TRUE" if host_key.startswith(".") else "FALSE"

    if expires_utc > CHROME_EPOCH_OFFSET_US:
        expiry = int((expires_utc - CHROME_EPOCH_OFFSET_US) / 1000000)
    else:
        expiry = expires_utc if expires_utc > 0 else 0

    return (
        f"{host_key}\t{include_subdomains}\t{path}\t"
        f"{secure_str}\t{expiry}\t{name}\t{value}"
    )


def read_cookies_from_db(cursor):
    try:
        cursor.execute(
            "SELECT host_key, path, is_secure, name, value, encrypted_value, expires_utc FROM cookies"
        )
    except sqlite3.OperationalError:
        cursor.execute(
            "SELECT host_key, path, secure, name, value, encrypted_value, expires_utc FROM cookies"
        )
    return cursor.fetchall()


def refresh_cookies_file(cookie_file_path, force=False, max_age_seconds=1800):
    _ensure_cache_dir()

    if not force and _cookies_are_fresh(cookie_file_path, max_age_seconds):
        return False

    if not os.path.exists(HELIUM_COOKIES_DB_PATH):
        return False

    temp_db_path = None
    try:
        password = get_keychain_password()
        key = derive_key(password)
        iv = HELIUM_IV
        libsystem = _init_crypt_lib()

        fd, temp_db_path = tempfile.mkstemp(suffix=".db", dir=CACHE_DIR)
        os.close(fd)
        rows, db_version = _read_cookie_rows(temp_db_path)

        lines = [COOKIE_FILE_HEADER]
        for host_key, path, is_secure, name, value, encrypted_value, expires_utc in rows:
            if encrypted_value:
                try:
                    value = decrypt_value(libsystem, key, iv, encrypted_value, db_version)
                except Exception:
                    continue
            lines.append(
                format_netscape_cookie(host_key, path, is_secure, name, value, encrypted_value, expires_utc) + "\n"
            )
        write_private_file(cookie_file_path, "".join(lines))
        return True
    except Exception:
        return False
    finally:
        remove_sqlite_copy(temp_db_path)


def _read_cookie_rows(temp_db_path):
    shutil.copyfile(HELIUM_COOKIES_DB_PATH, temp_db_path)
    os.chmod(temp_db_path, 0o600)
    wal_path = f"{HELIUM_COOKIES_DB_PATH}-wal"
    if os.path.exists(wal_path):
        shutil.copyfile(wal_path, f"{temp_db_path}-wal")
        os.chmod(f"{temp_db_path}-wal", 0o600)
    conn = sqlite3.connect(temp_db_path)
    try:
        return read_cookies_from_db(conn.cursor()), get_db_version(conn)
    finally:
        conn.close()


def _cookies_are_fresh(cookie_file_path, max_age_seconds):
    try:
        if not os.path.exists(cookie_file_path) or os.path.getsize(cookie_file_path) == 0:
            return False
        age = time.time() - os.path.getmtime(cookie_file_path)
        return age < max_age_seconds
    except Exception:
        return False


def dump_cookies(output=sys.stdout):
    _ensure_cache_dir()
    password = get_keychain_password()
    key = derive_key(password)
    iv = HELIUM_IV
    libsystem = _init_crypt_lib()

    if not os.path.exists(HELIUM_COOKIES_DB_PATH):
        print(f"Error: Cookies file not found at {HELIUM_COOKIES_DB_PATH}", file=sys.stderr)
        sys.exit(1)

    fd, temp_db_path = tempfile.mkstemp(suffix=".db", dir=CACHE_DIR)
    os.close(fd)

    try:
        rows, db_version = _read_cookie_rows(temp_db_path)

        print("# Netscape HTTP Cookie File", file=output)
        print("# http://curl.haxx.se/rfc/cookie_spec.html", file=output)
        print("# This is a generated file!  Do not edit.", file=output)
        print(file=output)

        for host_key, path, is_secure, name, value, encrypted_value, expires_utc in rows:
            if encrypted_value:
                try:
                    value = decrypt_value(
                        libsystem, key, iv, encrypted_value, db_version
                    )
                except Exception:
                    continue

            print(
                format_netscape_cookie(
                    host_key, path, is_secure, name, value, encrypted_value, expires_utc
                ),
                file=output,
            )
    finally:
        remove_sqlite_copy(temp_db_path)

import os
import re
import sqlite3
import shutil

_CONTROL_RE = re.compile(r"[\r\n\t\x00]")


def _clean_field(value):
    return _CONTROL_RE.sub("", str(value or ""))
import hashlib
import ctypes
import ctypes.util
import subprocess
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
    res = subprocess.run(cmd, capture_output=True, text=True, check=True, timeout=10)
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
    host_key = _clean_field(host_key)
    path = _clean_field(path)
    name = _clean_field(name)
    value = _clean_field(value)
    secure_str = "TRUE" if is_secure else "FALSE"
    include_subdomains = "TRUE" if host_key.startswith(".") else "FALSE"

    try:
        expires_num = float(expires_utc or 0)
    except (TypeError, ValueError):
        expires_num = 0
    if expires_num > CHROME_EPOCH_OFFSET_US:
        expiry = int((expires_num - CHROME_EPOCH_OFFSET_US) / 1000000)
    else:
        expiry = int(expires_num) if expires_num > 0 else 0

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


def read_cookie_lines():
    """Decrypted cookies from Helium as (host, Netscape line) pairs, or None
    when Helium has no cookie store. Nothing is written to disk here; the
    caller keeps only the sites it needs (cookie_jar.export_cookies)."""
    _ensure_cache_dir()
    if not os.path.exists(HELIUM_COOKIES_DB_PATH):
        return None

    temp_db_path = None
    try:
        key = derive_key(get_keychain_password())
        libsystem = _init_crypt_lib()
        fd, temp_db_path = tempfile.mkstemp(suffix=".db", dir=CACHE_DIR)
        os.close(fd)
        rows, db_version = _read_cookie_rows(temp_db_path)

        lines = []
        for host_key, path, is_secure, name, value, encrypted_value, expires_utc in rows:
            if encrypted_value:
                try:
                    value = decrypt_value(libsystem, key, HELIUM_IV, encrypted_value, db_version)
                except Exception:
                    continue
            elif value is None:
                value = ""
            clean_host = _clean_field(host_key)
            clean_name = _clean_field(name)
            if not clean_host or not clean_name:
                continue
            lines.append((
                clean_host,
                format_netscape_cookie(host_key, path, is_secure, name, value or "", encrypted_value, expires_utc),
            ))
        return lines
    finally:
        remove_sqlite_copy(temp_db_path)


def _read_cookie_rows(temp_db_path):
    shutil.copyfile(HELIUM_COOKIES_DB_PATH, temp_db_path)
    os.chmod(temp_db_path, 0o600)
    # Best-effort WAL/SHM sidecars so the snapshot matches a live Helium.
    for suffix in ("-wal", "-shm"):
        sidecar = f"{HELIUM_COOKIES_DB_PATH}{suffix}"
        if os.path.exists(sidecar):
            try:
                shutil.copyfile(sidecar, f"{temp_db_path}{suffix}")
                os.chmod(f"{temp_db_path}{suffix}", 0o600)
            except OSError:
                continue
    conn = sqlite3.connect(temp_db_path)
    try:
        return read_cookies_from_db(conn.cursor()), get_db_version(conn)
    finally:
        conn.close()

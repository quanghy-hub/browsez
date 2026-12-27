"""Per-request cookie files for the download tools.

Each request gets its own private file holding only the cookies of the sites
it touches, and the tool that reads it deletes it when done. Older builds
exported every browser cookie into one long-lived file; those are removed.
"""
import glob
import os
import re
import stat
import time
import urllib.parse
import uuid

import firefox_cookies
import helium_cookies
from runtime import CACHE_DIR, CALLER, ensure_private_dir, write_private_file

COOKIE_DIR = os.path.join(CACHE_DIR, "cookies")
# A job that crashed before its cleanup ran leaves its file behind.
STALE_COOKIE_FILE_SECONDS = 24 * 60 * 60

COOKIE_FILE_RE = re.compile(r"^cookies-.*\.txt$")
_CONTROL_CHARS = ("\r", "\n", "\t", "\x00")


def _cookie_line_is_safe(line):
    """A Netscape row is exactly 7 tab-separated fields with no CR/LF/
    NUL/control characters inside any field (tabs only as separators)."""
    text = str(line or "")
    if any(char in text for char in ("\r", "\n", "\x00")):
        return False
    parts = text.split("\t")
    if len(parts) != 7:
        return False
    if any(any(char in part for char in _CONTROL_CHARS) for part in parts):
        return False
    return bool(parts[0]) and bool(parts[5])


COOKIE_FILE_HEADER = (
    "# Netscape HTTP Cookie File\n"
    "# http://curl.haxx.se/rfc/cookie_spec.html\n"
    "# This is a generated file!  Do not edit.\n\n"
)

# Second-level labels that country domains use as public suffixes (co.uk,
# com.vn, ...) and shared hosting suffixes, so a site's root is never a
# suffix shared by unrelated sites.
PUBLIC_SECOND_LEVEL_LABELS = {
    "ac", "biz", "co", "com", "edu", "gob", "gov", "govt", "gv", "health",
    "id", "info", "int", "ltd", "mil", "name", "ne", "net", "nhs", "nom",
    "or", "org", "plc", "pro", "sch",
}
SHARED_HOSTING_SUFFIXES = {
    "appspot.com", "azurewebsites.net", "blogspot.com", "cloudfront.net",
    "firebaseapp.com", "fly.dev", "github.io", "gitlab.io", "glitch.me",
    "herokuapp.com", "netlify.app", "ngrok-free.app", "ngrok.io",
    "onrender.com", "pages.dev", "vercel.app", "web.app", "workers.dev",
}

# Sites whose login lives on another site too.
RELATED_SITES = {
    "youtube.com": ("google.com",),
    "youtu.be": ("youtube.com", "google.com"),
    "x.com": ("twitter.com",),
    "twitter.com": ("x.com",),
    "fb.watch": ("facebook.com",),
}


def site_root(host):
    """The registrable domain of host (www.youtube.com -> youtube.com)."""
    host = (host or "").strip(".").lower()
    labels = [label for label in host.split(".") if label]
    # A single label ("com", "localhost") has no registrable root: using it as
    # one would match every cookie under that label.
    if len(labels) < 2:
        return ""
    if all(label.isdigit() for label in labels):
        return ".".join(labels)
    suffix = ".".join(labels[-2:])
    if suffix in SHARED_HOSTING_SUFFIXES or (
        len(labels[-1]) == 2 and labels[-2] in PUBLIC_SECOND_LEVEL_LABELS
    ):
        # Escalate one label, but only when there is one: "co.uk" is a public
        # suffix, not a site, so it must not become a root either.
        return ".".join(labels[-3:]) if len(labels) >= 3 else ""
    return suffix


def cookie_roots(urls):
    roots = set()
    for url in urls:
        try:
            host = urllib.parse.urlparse(url or "").hostname or ""
        except ValueError:
            continue
        root = site_root(host)
        if not root:
            continue
        roots.add(root)
        roots.update(RELATED_SITES.get(root, ()))
    return roots


def cookie_matches(host, roots):
    host = (host or "").lstrip(".").lower()
    return any(host == root or host.endswith(f".{root}") for root in roots)


def cookie_readers(caller=CALLER):
    """Prefer the cookie store of the browser that sent the request."""
    if caller == "chromium":
        return (helium_cookies.read_cookie_lines, firefox_cookies.read_cookie_lines)
    return (firefox_cookies.read_cookie_lines, helium_cookies.read_cookie_lines)


def export_cookies(urls, caller=CALLER):
    """Writes the cookies of the sites behind urls to a new private file and
    returns its path, or "" when no browser has cookies for them."""
    roots = cookie_roots(urls)
    if not roots:
        return ""
    cleanup_cookie_files()
    for read in cookie_readers(caller):
        try:
            lines = read() or []
        except Exception:
            continue
        kept = [
            line for host, line in lines
            if cookie_matches(host, roots) and _cookie_line_is_safe(line)
        ]
        if not kept:
            continue
        path = new_cookie_path()
        write_private_file(path, COOKIE_FILE_HEADER + "".join(f"{line}\n" for line in kept))
        return path
    return ""


def new_cookie_path():
    ensure_private_dir(COOKIE_DIR)
    return os.path.join(COOKIE_DIR, f"cookies-{uuid.uuid4().hex}.txt")


def copy_cookie_file(path):
    """A copy for a second process; each one deletes its own file.

    The copy is created with mode 0600 before any byte is written, so there is
    no window in which another user can read the cookies.
    """
    if not path or not os.path.exists(path):
        return ""
    try:
        source_fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        # Symlinks (ELOOP under O_NOFOLLOW), vanished or unreadable sources
        # are refused rather than followed.
        return ""
    try:
        with os.fdopen(source_fd, "rb") as source:
            if not stat.S_ISREG(os.fstat(source.fileno()).st_mode):
                return ""
            data = source.read()
    except OSError:
        return ""

    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    for _ in range(5):
        copy = new_cookie_path()
        try:
            fd = os.open(copy, flags, 0o600)
        except FileExistsError:
            continue
        try:
            with os.fdopen(fd, "wb") as target:
                target.write(data)
        except BaseException:
            remove_cookie_file(copy)
            raise
        os.chmod(copy, 0o600)
        return copy
    raise OSError("Could not create a private cookie file")


def remove_cookie_file(path):
    if not path:
        return
    try:
        resolved_dir = os.path.realpath(COOKIE_DIR)
        resolved_path = os.path.realpath(path)
    except (OSError, ValueError):
        return
    if os.path.dirname(resolved_path) != resolved_dir:
        return
    if not COOKIE_FILE_RE.match(os.path.basename(resolved_path)):
        return
    try:
        info = os.lstat(path)
        if stat.S_ISLNK(info.st_mode) or not stat.S_ISREG(info.st_mode):
            return
        os.unlink(resolved_path)
    except OSError:
        pass


def cleanup_cookie_files(now=None):
    now = time.time() if now is None else now
    # All-site exports written by older builds directly under CACHE_DIR.
    # The glob pins them to that directory with the cookies-*.txt shape;
    # unlink here directly because remove_cookie_file only governs
    # COOKIE_DIR itself.
    cache_dir = os.path.realpath(CACHE_DIR)
    for path in glob.glob(os.path.join(CACHE_DIR, "cookies-*.txt")):
        try:
            if os.path.dirname(os.path.realpath(path)) != cache_dir:
                continue
            if not COOKIE_FILE_RE.match(os.path.basename(path)):
                continue
            os.unlink(path)
        except OSError:
            pass
    # Per-request files: only stale (>24h) ones go; recently active cookie
    # files belonging to in-flight downloads/tools are left alone.
    for path in glob.glob(os.path.join(COOKIE_DIR, "cookies-*.txt")):
        try:
            if now - os.lstat(path).st_mtime > STALE_COOKIE_FILE_SECONDS:
                remove_cookie_file(path)
        except OSError:
            pass

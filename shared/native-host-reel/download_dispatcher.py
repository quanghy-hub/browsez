import math
import os
import re
import subprocess
import urllib.parse

import job_manager
from cookie_jar import remove_cookie_file
from download_options import (
    normalize_format_value,
    parse_int_option,
    resolve_save_dir,
    sanitize_filename,
    strip_media_extension,
    truncate_utf8_bytes,
    unique_output_basename,
)
from runtime import (
    CACHE_DIR,
    CYBERDROPDL_BIN,
    GALLERYDL_BIN,
    GOPEED_BIN,
    NM3U8DL_BIN,
    YTDLP_BIN,
    ensure_private_dir,
    log_event,
    native_env,
    resolve_executable,
)
from url_tools import is_facebook_reels_listing, is_magnet_url, normalize_optional_url

# Pure video platforms where falling back to cyberdrop-dl/gallery-dl adds noise.
VIDEO_ONLY_HOSTS = ("youtube.com", "youtu.be", "tiktok.com", "vimeo.com", "twitch.tv", "bilibili.com")
# Placeholder baked into a cookie-reading candidate's args when the
# primary engine needs no cookies: the runner replaces it with a real
# exported cookie file only if that candidate is actually attempted,
# so a cookie-less primary that succeeds never triggers an export.
LAZY_COOKIE_FILE = "__REEL_LAZY_COOKIES__"
BROWSER_USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
)


def _redact_url_userinfo(url):
    """Strips embedded username/password from a URL for logs/state/args."""
    if not isinstance(url, str):
        return ""
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.username is None and parsed.password is None and "@" not in (parsed.netloc or ""):
            return url
        host = parsed.hostname or ""
        netloc = f"[{host}]" if ":" in host else host
        try:
            port = parsed.port
        except ValueError:
            port = None
        if port:
            netloc = f"{netloc}:{port}"
        return urllib.parse.urlunparse(
            (parsed.scheme, netloc, parsed.path, parsed.params, parsed.query, parsed.fragment)
        )
    except ValueError:
        return ""


def _redact_text(text):
    if not isinstance(text, str):
        return ""
    return re.sub(r"://[^/@\s]+@", "://", text)


def _remove_cookie_file_safely(cookie_file):
    try:
        remove_cookie_file(cookie_file)
    except Exception:
        pass


def _page_origin(url):
    try:
        parsed = urllib.parse.urlparse(url or "")
        if parsed.scheme in ("http", "https") and parsed.hostname:
            host = parsed.hostname
            netloc = f"[{host}]" if ":" in host else host
            try:
                port = parsed.port
            except ValueError:
                return ""
            if port:
                netloc = f"{netloc}:{port}"
            return f"{parsed.scheme}://{netloc}"
    except (ValueError, TypeError, AttributeError):
        pass
    return ""


def _safe_referer(request):
    if not isinstance(request, dict):
        return ""
    referer = request.get("page_url")
    if not isinstance(referer, str):
        return ""
    if not referer or referer == request.get("url"):
        return ""
    if any(
        ord(ch) < 32 or 127 <= ord(ch) < 160 or ch.isspace() or ch == "\\"
        for ch in referer
    ):
        return ""
    try:
        parsed = urllib.parse.urlparse(referer)
        if parsed.scheme not in ("http", "https") or not parsed.hostname:
            return ""
        if parsed.username is not None or parsed.password is not None or "@" in (parsed.netloc or ""):
            return ""
    except ValueError:
        return ""
    return referer


def _parse_auto_fallback(value):
    """Strict parsing: only recognised truthy values enable fallback.
    Unrecognised/JSON container values never silently become True."""
    if isinstance(value, bool):
        return value
    if isinstance(value, int):
        return value != 0
    if isinstance(value, float):
        return value != 0.0 if math.isfinite(value) else False
    if isinstance(value, str):
        lowered = value.strip().lower()
        if lowered in ("1", "true", "yes", "on"):
            return True
        if lowered in ("0", "false", "no", "off"):
            return False
        return False
    return False


_PLACEHOLDER_TAIL_RE = re.compile(r"(?:\.\d+B?|[-+]?\d+(?:,\d+)?)?[A-Za-z]?")
_FIELD_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")


def _valid_saved_output_template(template):
    """Returns template only if it is a safe bare yt-dlp output template."""
    if not isinstance(template, str) or not template or len(template) > 200:
        return ""
    if any(ord(ch) < 32 or 127 <= ord(ch) < 160 for ch in template):
        return ""
    if "/" in template or "\\" in template or ".." in template:
        return ""
    if template.startswith("-"):
        return ""
    index = 0
    while index < len(template):
        if template[index] != "%":
            index += 1
            continue
        if index + 1 >= len(template):
            return ""
        following = template[index + 1]
        if following == "%":
            index += 2
            continue
        if following != "(":
            return ""
        close = template.find(")", index + 2)
        if close == -1:
            return ""
        inside = template[index + 2:close]
        field = re.split(r"[(>]", inside, maxsplit=1)[0]
        if not _FIELD_RE.fullmatch(field):
            return ""
        # A conversion "(%(...)s" may not contain separators/traversal.
        if "(" in inside and not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]*\([^)]*\)", inside):
            return ""
        tail = _PLACEHOLDER_TAIL_RE.match(template, close + 1)
        index = tail.end() if tail else close + 1
    return template


def _host_matches(url, hosts):
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return any(host == item or host.endswith(f".{item}") for item in hosts)


def run_download(message, url, downloader, cookie_file="", existing_job_id="", reset_progress=False):
    """Starts (or resumes/switches in-place) a detached background download job.
    The worker owns cookie_file and removes it when done; it is removed here
    if no job starts (including when building the request/candidates or
    spawning the job raises)."""
    safe_url = _redact_url_userinfo(url) if isinstance(url, str) else url
    # A lazy-cookie placeholder is not an export (yet): only a real file counts.
    cookies_refreshed = bool(cookie_file) and cookie_file != LAZY_COOKIE_FILE
    job_started = False
    res = None
    request = None
    candidates = None
    try:
        request = build_download_request(message, safe_url, downloader)
        request["cookie_file"] = cookie_file
        candidates = build_engine_candidates(request)
        if isinstance(candidates, dict):
            _remove_cookie_file_safely(cookie_file)
            if isinstance(candidates.get("message"), str):
                candidates["message"] = _redact_text(candidates["message"])
            candidates["cookies_refreshed"] = cookies_refreshed
            return candidates
        spec = {
            "url": safe_url,
            "fallback_url": request.get("fallback_url", ""),
            "cookie_urls": request.get("cookie_urls", []),
            "page_url": _redact_url_userinfo(request.get("page_url", "")),
            "title": request["page_title"],
            "requested_engine": downloader,
            "engines": candidates,
            "save_dir": request["save_dir"],
            "save_dir_label": request["save_dir_label"],
            "format_val": request["format_val"],
            "output_template": request["output_template"],
            "item_limit": request["item_limit"],
            "thread_count": request["thread_count"],
            "cookie_file": cookie_file,
        }
        res = job_manager.start_background_job(spec, existing_job_id=existing_job_id, reset_progress=reset_progress)
        if res["status"] == "error":
            _remove_cookie_file_safely(cookie_file)
            if isinstance(res.get("message"), str):
                res["message"] = _redact_text(res["message"])
            res["cookies_refreshed"] = cookies_refreshed
            return res
        job_started = True
    except Exception as error:
        if not job_started:
            _remove_cookie_file_safely(cookie_file)
        try:
            log_event(f"run_download failed: {type(error).__name__}")
        except Exception:
            pass
        if job_started and isinstance(res, dict):
            return {
                "status": "success",
                "job_id": res.get("job_id"),
                "job": res.get("job"),
                "url": safe_url,
                "downloader": candidates[0]["engine"] if candidates else downloader,
                "format": request.get("format_val") if isinstance(request, dict) else "best",
                "save_dir": request.get("save_dir") if isinstance(request, dict) else "",
                "cookies_refreshed": cookies_refreshed,
            }
        return {
            "status": "error",
            "message": "Failed to start download",
            "cookies_refreshed": cookies_refreshed,
        }
    return {
        "status": "success",
        "job_id": res["job_id"],
        "job": res.get("job"),
        "url": safe_url,
        "downloader": candidates[0]["engine"],
        "format": request["format_val"],
        "save_dir": request["save_dir"],
        "cookies_refreshed": cookies_refreshed,
    }


def cookie_args(option, request):
    return [option, request["cookie_file"]] if request.get("cookie_file") else []


def build_download_request(message, url, downloader):
    if not isinstance(message, dict):
        message = {}
    raw_save_label = message.get("save_dir")
    save_label = raw_save_label if isinstance(raw_save_label, str) and raw_save_label else "Downloads"
    save_dir = resolve_save_dir(save_label)
    page_title = strip_media_extension(sanitize_filename(message.get("page_title", "")))
    raw_template = message.get("output_template")
    saved_template = _valid_saved_output_template(raw_template if isinstance(raw_template, str) else "")
    if saved_template:
        output_template = saved_template
    elif page_title:
        base_name = truncate_utf8_bytes(unique_output_basename(save_dir, page_title), 192).rstrip(" .")
        # Escape any residual '%' (%% = literal in yt-dlp templates) so
        # page-title text can never inject %(field)s conversions.
        base_name = base_name.replace("%", "%%")
        output_template = f"{base_name}.%(ext)s"
    else:
        # Stable template (no %(epoch)s) so paused/stopped downloads resume the exact .part file.
        output_template = "%(title).160B [%(id)s].%(ext)s"
    # Fresh requests default auto_fallback to 1; only an explicit 0/False/
    # "0"/"false" (see _parse_auto_fallback) disables it.
    auto_fallback = _parse_auto_fallback(message.get("auto_fallback", 1))
    raw_fallback_url = normalize_optional_url(message.get("fallback_url", ""))
    fallback_url = _redact_url_userinfo(raw_fallback_url) if isinstance(raw_fallback_url, str) else ""
    raw_cookie_urls = message.get("cookie_urls")
    cookie_urls = (
        [item for item in raw_cookie_urls if isinstance(item, str) and item]
        if isinstance(raw_cookie_urls, list)
        else []
    )
    raw_downloader = downloader if isinstance(downloader, str) else "ytdlp"
    raw_platform = message.get("source_platform", "")
    return {
        "url": _redact_url_userinfo(url) if isinstance(url, str) else "",
        "fallback_url": fallback_url,
        "cookie_urls": cookie_urls,
        "page_url": normalize_optional_url(message.get("page_url", "")),
        "downloader": raw_downloader,
        "auto_fallback": auto_fallback,
        "format_val": normalize_format_value(message.get("format_value", "best")),
        "save_dir_label": save_label,
        "save_dir": save_dir,
        "output_template": output_template,
        "source_platform": raw_platform if isinstance(raw_platform, str) else "",
        "page_title": page_title,
        "item_limit": parse_int_option(message.get("item_limit"), 0, 0, 9999),
        "thread_count": parse_int_option(message.get("thread_count"), 8, 1, 64),
    }


def fallback_chain(downloader, url):
    if downloader == "n-m3u8dl-re":
        return ["ytdlp"]
    if downloader == "ytdlp":
        if _host_matches(url, VIDEO_ONLY_HOSTS):
            return []
        return ["gallery-dl", "cyberdrop-dl"]
    if downloader == "gallery-dl":
        return ["ytdlp", "cyberdrop-dl"]
    if downloader == "cyberdrop-dl":
        return ["ytdlp"]
    if downloader == "gopeed" and not is_magnet_url(url):
        return ["cyberdrop-dl", "ytdlp"]
    return []


def build_candidate(engine, request, require=False):
    if engine == "gopeed":
        return _candidate_gopeed(request, require)
    if engine == "cyberdrop-dl":
        return _candidate_cyberdropdl(request, require)
    if engine == "n-m3u8dl-re":
        return _candidate_nm3u8dl(request)
    if engine == "gallery-dl":
        return _candidate_gallerydl(request, require)
    return _candidate_ytdlp(request, require)


def build_engine_candidates(request):
    primary_name = request["downloader"]
    primary = build_candidate(primary_name, request, require=True)
    if isinstance(primary, dict) and primary.get("status") == "error":
        return primary
    candidates = []
    if primary:
        candidates.append(primary)
    # Only auto-fallback when the caller didn't explicitly pin an engine.
    if not request.get("auto_fallback", True):
        if not candidates:
            return {"status": "error", "message": f"{primary_name} is not installed"}
        return candidates
    seen = {item["engine"] for item in candidates}
    for fb_name in fallback_chain(primary_name, request["url"]):
        if fb_name in seen:
            continue
        # The primary/direct engines run on request["url"] (the media
        # URL when the modal detected one); the yt-dlp fallback instead
        # runs on fallback_url (the page URL) when one was supplied and
        # differs, so a failed direct-media attempt can still be
        # rescued by extracting from the page.
        fb_request = request
        if fb_name == "ytdlp":
            fb_url = request.get("fallback_url", "")
            if fb_url and fb_url != request["url"]:
                fb_request = dict(request, url=fb_url)
        candidate = build_candidate(fb_name, fb_request, require=False)
        if candidate and not (isinstance(candidate, dict) and candidate.get("status") == "error"):
            candidates.append(candidate)
            seen.add(candidate["engine"])
    if not candidates:
        return {"status": "error", "message": "No available downloader CLI found"}
    return candidates


def _candidate_gopeed(request, require=False):
    gopeed_bin = resolve_executable(GOPEED_BIN)
    if not gopeed_bin:
        if require:
            return {"status": "error", "message": "gopeed not found (install: brew install gopeed)"}
        return None
    connections = min(request["thread_count"], 64)
    args = ["-D", request["save_dir"], "-C", str(connections), "--", request["url"]]
    return {"engine": "gopeed", "binary": gopeed_bin, "args": args}


def _candidate_cyberdropdl(request, require=False):
    cyberdrop_bin = resolve_executable(CYBERDROPDL_BIN)
    if not cyberdrop_bin:
        if require:
            return {
                "status": "error",
                "message": "cyberdrop-dl not found (install: uv tool install cyberdrop-dl-patched)",
            }
        return None
    args = [
        "download",
        "--download-folder", request["save_dir"],
        "--ui", "disabled",
        *cookie_args("--cookies", request),
        "--", request["url"],
    ]
    return {"engine": "cyberdrop-dl", "binary": cyberdrop_bin, "args": args}


def _candidate_nm3u8dl(request):
    nm3u8_bin = resolve_executable(NM3U8DL_BIN)
    if not nm3u8_bin:
        return None
    threads = min(request["thread_count"], 64)
    tmp_dir = ensure_private_dir(os.path.join(CACHE_DIR, "tmp"))
    args = [
        request["url"],
        "--save-dir", request["save_dir"],
        "--tmp-dir", tmp_dir,
        "--thread-count", str(threads),
        "--auto-select",
        "--no-log",
    ]
    referer = _safe_referer(request)
    if referer:
        args.extend(["-H", f"Referer: {referer}"])
        origin = _page_origin(referer)
        if origin:
            args.extend(["-H", f"Origin: {origin}"])
        args.extend(["-H", f"User-Agent: {BROWSER_USER_AGENT}"])
    if request["page_title"]:
        save_name = unique_output_basename(request["save_dir"], request["page_title"])
        args.extend(["--save-name", save_name])
    return {"engine": "n-m3u8dl-re", "binary": nm3u8_bin, "args": args}


def _candidate_gallerydl(request, require=False):
    if is_facebook_reels_listing(request["url"]):
        if require:
            return {
                "status": "error",
                "message": "gallery-dl does not support Facebook reels listings. Open single reel with yt-dlp.",
            }
        return None
    gallerydl_bin = resolve_executable(GALLERYDL_BIN)
    if not gallerydl_bin:
        if require:
            return {"status": "error", "message": "gallery-dl not found in ~/.local/bin or PATH"}
        return None
    args = [*cookie_args("--cookies", request), "--no-input", "-D", request["save_dir"]]
    if request["item_limit"] > 0:
        args.extend(["--range", f"1-{request['item_limit']}", "--post-range", f"1-{request['item_limit']}"])
    args.extend(["--", request["url"]])
    return {"engine": "gallery-dl", "binary": gallerydl_bin, "args": args}


def _candidate_ytdlp(request, require=False):
    ytdlp_bin = resolve_executable(YTDLP_BIN)
    if not ytdlp_bin:
        if require:
            return {"status": "error", "message": "yt-dlp not found in /opt/homebrew/bin or PATH"}
        return None
    output_template = request.get("output_template") or "%(title).160B [%(id)s].%(ext)s"
    args = build_ytdlp_args(request, output_template)
    return {"engine": "ytdlp", "binary": ytdlp_bin, "args": args}


def build_ytdlp_args(request, output_template):
    args = [
        "--continue", "--newline", "--progress",
        "--retries", "10", "--fragment-retries", "10", "--retry-sleep", "2",
        "-N", str(request["thread_count"]), *cookie_args("--cookies", request),
        "--embed-thumbnail", "--add-metadata", "--convert-thumbnails", "jpg",
    ]
    referer = _safe_referer(request)
    if referer:
        args.extend(["--referer", referer])
        origin = _page_origin(referer)
        if origin:
            args.extend(["--add-header", f"Origin: {origin}"])
    if request["format_val"] in ("audio_mp3", "ba/b"):
        args.extend(["-f", "ba/b", "-x", "--audio-format", "mp3", "--audio-quality", "0"])
    else:
        args.extend(["-f", request["format_val"], "--merge-output-format", "mp4"])
    args.extend(["--no-overwrites", "-o", output_template])
    if request["item_limit"] > 0:
        args.extend(["--max-downloads", str(request["item_limit"]), "--playlist-items", f"1-{request['item_limit']}"])
    args.extend(["--", request["url"]])
    return args


def open_save_folder(label):
    # resolve_save_dir only ever returns a SAVE_DIRS allowlisted directory;
    # arbitrary/non-string labels fall back to the default directory.
    save_dir = resolve_save_dir(label if isinstance(label, str) else "Downloads")
    try:
        res = subprocess.run(["open", save_dir], capture_output=True, text=True, env=native_env(), timeout=10)
    except (OSError, subprocess.TimeoutExpired) as error:
        return {"status": "error", "message": _redact_text(str(error))[:200]}
    if res.returncode != 0:
        stderr = res.stderr.strip() if isinstance(res.stderr, str) else ""
        return {"status": "error", "message": _redact_text(stderr)[:200] or f"open exited {res.returncode}"}
    log_event(f"opened save folder: {save_dir}")
    return {"status": "success", "save_dir": save_dir}

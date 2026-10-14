#!/usr/bin/env python3
import os
import sys

from cli_status import check_cli_status
from download_dispatcher import run_download
from firefox_cookies import refresh_firefox_cookies
from helium_cookies import refresh_cookies_file as refresh_helium_cookies
from mpv_player import play_url
from runtime import (
    CALLER,
    COOKIE_FILE,
    COOKIE_REFRESH_INTERVAL_SECONDS,
    DOWNLOADERS,
    URL_DOWNLOADERS,
    read_message,
    send_response,
)
from terminal_commands import stop_download_processes
from url_tools import (
    is_tiktok_url,
    normalize_optional_url,
    normalize_single_watch_url,
    validate_url,
)
from video_info import get_video_info


def main():
    message = read_message()
    action = message.get("action")
    downloader = normalize_downloader(message.get("downloader", "ytdlp"))
    url = normalize_source(message.get("url"), action, downloader)
    fallback_url = normalize_optional_url(message.get("fallback_url", ""))

    if action == "check_tools":
        return respond(check_cli_status())
    if action == "stop_downloads":
        return respond({"status": "success", "stopped": stop_download_processes()})
    if action not in ("play", "get_formats", "download"):
        return respond({"status": "error", "message": f"Unsupported action: {action}"})
    if isinstance(url, dict):
        return respond(url)

    cookies_refreshed = refresh_cookies(
        COOKIE_FILE,
        force=is_tiktok_url(url),
        max_age_seconds=COOKIE_REFRESH_INTERVAL_SECONDS,
    )

    if action == "play":
        return respond(play_url(url, fallback_url=fallback_url, cookies_refreshed=cookies_refreshed))
    if action == "get_formats":
        info_res = get_video_info(url, fallback_url=fallback_url)
        info_res["cookies_refreshed"] = cookies_refreshed
        return respond(info_res)
    return respond(run_download(message, url, downloader, cookies_refreshed))


def normalize_downloader(value):
    return value if value in DOWNLOADERS else "ytdlp"


def cookie_sources(caller=CALLER):
    """Prefer the cookie jar of the browser that sent the request."""
    if caller == "chromium":
        return (refresh_helium_cookies, refresh_firefox_cookies)
    return (refresh_firefox_cookies, refresh_helium_cookies)


def refresh_cookies(cookie_file, force=False, max_age_seconds=COOKIE_REFRESH_INTERVAL_SECONDS, caller=CALLER):
    for refresh in cookie_sources(caller):
        try:
            if refresh(cookie_file, force=force, max_age_seconds=max_age_seconds):
                return True
        except Exception:
            continue
    return False


def normalize_source(value, action, downloader):
    if not value:
        return {"status": "error", "message": "No URL or source provided"}

    source = str(value).strip()
    if action in ("play", "get_formats") or (action == "download" and downloader in URL_DOWNLOADERS):
        try:
            return normalize_single_watch_url(validate_url(source))
        except ValueError as error:
            return {"status": "error", "message": str(error)}
    if action == "download" and downloader == "subliminal":
        return normalize_local_path(source)
    if action == "download" and downloader == "spotdl":
        return normalize_spotdl_source(source)
    return source


def normalize_local_path(source):
    path = os.path.realpath(os.path.expanduser(source))
    if not os.path.isabs(path) or not os.path.exists(path):
        return {"status": "error", "message": "subliminal needs an existing local file or folder path"}
    return path


def normalize_spotdl_source(source):
    if source.startswith("-") or any(ord(char) < 32 or 127 <= ord(char) < 160 for char in source):
        return {"status": "error", "message": "Invalid spotdl source"}
    if "://" in source:
        try:
            return validate_url(source)
        except ValueError as error:
            return {"status": "error", "message": str(error)}
    return source[:500]


def respond(payload):
    send_response(payload)
    sys.exit(0)


if __name__ == "__main__":
    main()

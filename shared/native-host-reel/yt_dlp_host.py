#!/usr/bin/env python3
import os
import sys

from cli_status import check_cli_status
from cookie_jar import export_cookies, remove_cookie_file
from download_dispatcher import run_download
from mpv_player import play_url
from runtime import (
    DOWNLOADERS,
    URL_DOWNLOADERS,
    read_message,
    send_response,
)
from terminal_commands import stop_download_processes
from url_tools import (
    normalize_optional_url,
    normalize_single_watch_url,
    validate_url,
)
from video_info import get_video_info

# Tools that read a cookie file. aria2c and subliminal get none.
COOKIE_DOWNLOADERS = {"ytdlp", "gallery-dl", "spotdl"}
# spotdl takes Spotify links or search text and finds the audio on YouTube Music.
SPOTDL_COOKIE_URLS = ["https://open.spotify.com/", "https://music.youtube.com/"]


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

    cookie_file = export_cookies(cookie_urls(message, action, downloader, url, fallback_url))
    cookies_refreshed = bool(cookie_file)

    if action == "play":
        try:
            result = play_url(
                url, fallback_url=fallback_url, cookie_file=cookie_file, cookies_refreshed=cookies_refreshed
            )
        finally:
            # mpv got its own copy, which it removes when it exits.
            remove_cookie_file(cookie_file)
        return respond(result)
    if action == "get_formats":
        try:
            info_res = get_video_info(url, fallback_url=fallback_url, cookie_file=cookie_file)
        finally:
            remove_cookie_file(cookie_file)
        info_res["cookies_refreshed"] = cookies_refreshed
        return respond(info_res)
    # The download job removes the file when it ends.
    return respond(run_download(message, url, downloader, cookie_file))


def cookie_urls(message, action, downloader, url, fallback_url):
    """The pages whose sites' cookies a request may use."""
    if action == "download" and downloader not in COOKIE_DOWNLOADERS:
        return []
    if action == "download" and downloader == "spotdl":
        return SPOTDL_COOKIE_URLS
    page_url = normalize_optional_url(message.get("page_url", ""))
    return [item for item in (url, fallback_url, page_url) if item]


def normalize_downloader(value):
    return value if value in DOWNLOADERS else "ytdlp"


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

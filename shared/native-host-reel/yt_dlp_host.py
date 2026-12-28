#!/usr/bin/env python3
import sys

import job_manager
from cli_status import check_cli_status
from cookie_jar import export_cookies, remove_cookie_file
from download_dispatcher import LAZY_COOKIE_FILE, _parse_auto_fallback, fallback_chain, open_save_folder, run_download
from mpv_player import play_url
from runtime import (
    DOWNLOADERS,
    URL_DOWNLOADERS,
    read_message,
    send_response,
)
from url_tools import (
    normalize_optional_url,
    normalize_single_watch_url,
    validate_gopeed_source,
    validate_url,
)
from video_info import get_video_info

# Tools that read a Netscape cookie file. gopeed and N_m3u8DL-RE get none.
COOKIE_DOWNLOADERS = {"ytdlp", "gallery-dl", "cyberdrop-dl"}


def main():
    try:
        _dispatch()
    except SystemExit:
        raise
    except Exception:
        # Always emit a framed error response; never leak raw exception
        # text (paths, credentials) to the UI or stdout diagnostics.
        respond({"status": "error", "message": "Invalid request"})


def _dispatch():
    message = read_message()
    if not isinstance(message, dict):
        return respond({"status": "error", "message": "Invalid request"})
    action = message.get("action")
    if not isinstance(action, str):
        return respond({"status": "error", "message": "Unsupported action"})
    downloader = normalize_downloader(message.get("downloader", "ytdlp"))
    fallback_url = normalize_optional_url(message.get("fallback_url", ""))

    if action == "check_tools":
        return respond(check_cli_status())
    if action == "list_jobs":
        return respond(job_manager.list_jobs())
    if action == "stop_job":
        job_id = message.get("job_id", "")
        if not isinstance(job_id, str):
            return respond({"status": "error", "message": "Invalid job_id"})
        return respond(job_manager.stop_job(job_id, pause=True))
    if action == "remove_job":
        job_id = message.get("job_id", "")
        if not isinstance(job_id, str):
            return respond({"status": "error", "message": "Invalid job_id"})
        return respond(job_manager.remove_job(job_id))
    if action == "clear_finished_jobs":
        return respond(job_manager.clear_finished_jobs())
    if action == "open_folder":
        save_dir = message.get("save_dir", "Downloads")
        if save_dir is None:
            save_dir = "Downloads"
        if not isinstance(save_dir, str):
            return respond({"status": "error", "message": "Invalid save_dir"})
        return respond(open_save_folder(save_dir))
    if action == "stop_downloads":
        return respond({"status": "success", "stopped": job_manager.stop_all_jobs()})
    if action in ("retry_job", "resume_job"):
        return respond(handle_retry_job(message))
    if action not in ("play", "get_formats", "download"):
        return respond({"status": "error", "message": f"Unsupported action: {action}"})

    url = normalize_source(message.get("url"), action, downloader)
    if isinstance(url, dict):
        return respond(url)

    if action == "download":
        cookie_file, message = _prepare_download_cookies(message, downloader, url, fallback_url)
    else:
        cookie_file = export_cookies(cookie_urls(message, action, downloader, url, fallback_url))
    cookies_refreshed = bool(cookie_file) and cookie_file != LAZY_COOKIE_FILE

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
    # The background worker removes the cookie file when it ends.
    return respond(run_download(message, url, downloader, cookie_file))


def handle_retry_job(message):
    if not isinstance(message, dict):
        return {"status": "error", "message": "Invalid job_id"}
    raw_job_id = message.get("job_id", "")
    if not isinstance(raw_job_id, str):
        return {"status": "error", "message": "Invalid job_id"}
    job_id = job_manager.validate_job_id(raw_job_id)
    if not job_id:
        return {"status": "error", "message": "Invalid job_id"}
    state = job_manager.read_job_state(job_id)
    if not state or not isinstance(state, dict):
        return {"status": "error", "message": "Job not found"}
    raw_override = message.get("downloader")
    override = raw_override.strip() if isinstance(raw_override, str) else ""
    switching = bool(override)
    downloader = normalize_downloader(override or state.get("requested_engine") or state.get("engine") or "ytdlp")
    url = normalize_source(state.get("url"), "download", downloader)
    if isinstance(url, dict):
        return url
    # Never spawn a second runner on the same job/save-dir/output
    # template: two yt-dlp --continue writers corrupt one .part file.
    # Plain retry/resume of an active job stop-firsts too (previously
    # only engine-switch stopped, and its stop result was ignored);
    # then poll until the old runner/child are actually gone. A job in
    # a terminal/paused state with no live runner passes instantly.
    if state.get("status") in job_manager.ACTIVE_STATUSES:
        job_manager.stop_job(job_id, pause=True)
    if not job_manager.wait_for_job_runner_stopped(job_id):
        return {"status": "error", "message": "Previous runner is still stopping; try again in a moment"}
    retry_message = {
        "save_dir": state.get("save_dir_label", "Downloads"),
        "format_value": "best" if switching and downloader != "ytdlp" else state.get("format_val", "best"),
        "output_template": "" if switching else state.get("output_template", ""),
        "page_title": state.get("title", ""),
        "item_limit": state.get("item_limit", 0),
        "thread_count": state.get("thread_count", 8),
        "auto_fallback": 0 if switching else message.get("auto_fallback", 0),
        "page_url": state.get("page_url") or url,
    }
    cookie_file, retry_message = _prepare_download_cookies(retry_message, downloader, url, "")
    # Resume or switch engine directly on the same job card.
    return run_download(
        retry_message,
        url,
        downloader,
        cookie_file,
        existing_job_id=job_id,
        reset_progress=switching,
    )


def cookie_urls(message, action, downloader, url, fallback_url):
    """The pages whose sites' cookies a request may use."""
    safe_downloader = normalize_downloader(downloader)
    if action == "download":
        # Export when ANY candidate (not just the primary) reads cookies:
        # a gopeed/n-m3u8dl-re primary falls back to cookie-reading
        # engines, and cookie-less fallbacks fail with 403.
        engines = {safe_downloader}
        if _parse_auto_fallback(message.get("auto_fallback", 1) if isinstance(message, dict) else 1):
            engines.update(fallback_chain(safe_downloader, url))
        if not (engines & COOKIE_DOWNLOADERS):
            return []
    page_url = normalize_optional_url(message.get("page_url", "")) if isinstance(message, dict) else ""
    return [
        item for item in (url, fallback_url, page_url)
        if isinstance(item, str) and item
    ]


def _prepare_download_cookies(message, downloader, url, fallback_url):
    """Cookie file (or lazy placeholder) for a download request.

    When the primary engine reads no cookies (gopeed/N_m3u8DL-RE), do
    not extract browser cookies up front: bake a placeholder into any
    cookie-reading fallback candidate and let the runner export only
    if that candidate is actually attempted. Cookie-reading primaries
    still export immediately. Returns (cookie_file, message) where the
    message carries cookie_urls for the runner's lazy export.
    """
    urls = cookie_urls(message, "download", downloader, url, fallback_url)
    if urls and normalize_downloader(downloader) not in COOKIE_DOWNLOADERS:
        prepared = dict(message) if isinstance(message, dict) else {}
        prepared["cookie_urls"] = urls
        return LAZY_COOKIE_FILE, prepared
    return export_cookies(urls), message


def normalize_downloader(value):
    if not isinstance(value, str):
        return "ytdlp"
    return value if value in DOWNLOADERS else "ytdlp"


def normalize_source(value, action, downloader):
    if not isinstance(value, str) or not value.strip():
        return {"status": "error", "message": "No URL or source provided"}
    safe_downloader = normalize_downloader(downloader)
    source = value.strip()
    if action in ("play", "get_formats") or (action == "download" and safe_downloader in URL_DOWNLOADERS):
        try:
            return normalize_single_watch_url(validate_url(source))
        except (ValueError, TypeError) as error:
            return {"status": "error", "message": str(error)}
    if action == "download" and safe_downloader == "gopeed":
        try:
            # Use the unstripped value: trailing controls/whitespace in a
            # magnet/source must be rejected, not silently trimmed away.
            return validate_gopeed_source(value)
        except (ValueError, TypeError) as error:
            return {"status": "error", "message": str(error)}
    return source


def respond(payload):
    send_response(payload)
    sys.exit(0)


if __name__ == "__main__":
    main()

import re
import urllib.parse


def validate_url(url):
    if not url or not isinstance(url, str):
        raise ValueError("URL must be a non-empty string")
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"Invalid URL: {url}")
    return url


def is_tiktok_url(url):
    try:
        hostname = urllib.parse.urlparse(url).hostname or ""
        return hostname == "tiktok.com" or hostname.endswith(".tiktok.com")
    except Exception:
        return False


def normalize_single_watch_url(url):
    try:
        parsed = urllib.parse.urlparse(url)
        hostname = parsed.hostname or ""
        if hostname == "music.youtube.com" and parsed.path == "/watch":
            query = urllib.parse.parse_qs(parsed.query)
            video_id = query.get("v", [""])[0]
            if video_id:
                return urllib.parse.urlunparse((
                    "https",
                    "www.youtube.com",
                    parsed.path,
                    "",
                    urllib.parse.urlencode({"v": video_id}),
                    "",
                ))
    except Exception:
        pass
    return url


def normalize_optional_url(url):
    if not url:
        return ""
    try:
        parsed = urllib.parse.urlparse(url)
        if parsed.scheme in ("http", "https"):
            return url
    except Exception:
        pass
    return ""


def is_facebook_reels_listing(url):
    try:
        parsed = urllib.parse.urlparse(url)
        hostname = parsed.hostname or ""
        path = parsed.path.rstrip("/")
        on_facebook = hostname == "facebook.com" or hostname.endswith(".facebook.com")
        return on_facebook and path.endswith("/reels") and not re.search(r"/reel/\d+", path)
    except Exception:
        return False

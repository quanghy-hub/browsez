import functools
import ipaddress
import re
import socket
import threading
import urllib.parse


def hostname_labels(hostname):
    """Non-empty DNS labels of hostname ("www.example.com." -> [www, example, com])."""
    return [label for label in (hostname or "").strip(".").lower().split(".") if label]


def is_site_hostname(hostname):
    """A site needs a registrable domain: at least two labels. A single label
    ("com", "localhost") is not a site and its "root" would be shared with
    every other host under that label."""
    return len(hostname_labels(hostname)) >= 2


def _has_forbidden_chars(url):
    return any(
        ord(char) < 32 or 127 <= ord(char) < 160 or char.isspace() or char == "\\"
        for char in url
    )


def _parsed_ip(hostname):
    try:
        return ipaddress.ip_address(hostname)
    except (ValueError, TypeError):
        return None


def _is_rejected_ip(ip):
    if ip is None:
        return False
    # IPv4-mapped / 6to4 / Teredo wrappers must not smuggle a private v4.
    mapped = getattr(ip, "ipv4_mapped", None)
    if mapped is not None and _is_rejected_ip(mapped):
        return True
    sixtofour = getattr(ip, "sixtofour", None)
    if sixtofour is not None and _is_rejected_ip(sixtofour):
        return True
    teredo = getattr(ip, "teredo", None)
    if teredo is not None and _is_rejected_ip(teredo[0]):
        return True
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
    )


@functools.lru_cache(maxsize=256)
def _hostname_resolves_to_rejected_ip(hostname, port):
    """True if ANY getaddrinfo result for hostname is non-public.

    Residual limit (mitigated, not eliminated): this runs at validation
    time, but yt-dlp/gallery-dl/gopeed re-resolve themselves per
    request/redirect, so a DNS-rebinding/host that flips between the
    check and the tool's own lookup (or a redirect to a private host)
    is not caught here. No tool layer exposes redirect targets to
    re-check. Closing that needs per-request resolution pinning in
    each tool, which they do not offer.
    Unresolvable/timeout hosts are allowed (the tool will fail itself);
    rejecting on transient DNS errors would break legitimate URLs.
    """
    result = []

    def _resolve():
        try:
            result.append(socket.getaddrinfo(hostname, port, proto=socket.IPPROTO_TCP))
        except (OSError, UnicodeError):
            result.append(None)

    worker = threading.Thread(target=_resolve, daemon=True)
    worker.start()
    worker.join(timeout=2.0)
    if not result:
        return False
    infos = result[0]
    if not infos:
        return False
    for info in infos:
        sockaddr = info[4] if info else None
        if not sockaddr:
            continue
        ip = _parsed_ip(str(sockaddr[0]))
        if ip is not None and _is_rejected_ip(ip):
            return True
    return False


def _reject_private_dns(hostname, port=None):
    try:
        rejected = _hostname_resolves_to_rejected_ip(hostname.lower(), int(port) if port else 443)
    except Exception:
        return
    if rejected:
        raise ValueError("Invalid URL")


_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$")


def _validate_domain_hostname(hostname):
    host = hostname.rstrip(".").lower()
    if not host or len(host) > 253:
        raise ValueError("Invalid URL")
    if host == "localhost" or host.endswith(".localhost") or host.endswith(".local"):
        raise ValueError("Invalid URL")
    if not is_site_hostname(host):
        raise ValueError("Invalid URL")
    # IDNA-encode unicode labels, then enforce plain DNS label syntax.
    try:
        ascii_host = host.encode("idna").decode("ascii")
    except (UnicodeError, ValueError):
        raise ValueError("Invalid URL") from None
    labels = hostname_labels(ascii_host)
    if len(labels) < 2:
        raise ValueError("Invalid URL")
    for label in labels:
        if not (1 <= len(label) <= 63) or not _LABEL_RE.fullmatch(label):
            raise ValueError("Invalid URL")
    # A numeric TLD means this was meant to be an IP literal (and it did not
    # parse as a valid public IP above).
    if labels[-1].isdigit():
        raise ValueError("Invalid URL")
    return host


def validate_url(url):
    if not url or not isinstance(url, str):
        raise ValueError("URL must be a non-empty string")
    if _has_forbidden_chars(url):
        raise ValueError("Invalid URL")
    try:
        parsed = urllib.parse.urlparse(url)
    except ValueError:
        raise ValueError("Invalid URL") from None
    if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
        raise ValueError("Invalid URL")
    # Embedded credentials must never reach download tools, logs or state.
    try:
        username = parsed.username
        password = parsed.password
        _port = parsed.port
    except ValueError:
        raise ValueError("Invalid URL") from None
    if username is not None or password is not None or "@" in (parsed.netloc or ""):
        raise ValueError("Invalid URL")
    hostname = parsed.hostname
    if hostname == "localhost" or hostname.endswith(".localhost") or hostname.endswith(".local"):
        raise ValueError("Invalid URL")
    ip = _parsed_ip(hostname)
    if ip is not None:
        if _is_rejected_ip(ip):
            raise ValueError("Invalid URL")
        return url
    _validate_domain_hostname(hostname)
    # Literal checks alone miss names resolving to 127.0.0.1 /
    # 169.254.169.254 / RFC1918; those tools are then handed the URL
    # WITH cookies. Resolve and reject if any address is non-public.
    _reject_private_dns(hostname, _port)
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
    if not url or not isinstance(url, str):
        return ""
    try:
        return validate_url(url)
    except (ValueError, TypeError):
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


def is_magnet_url(url):
    if not url or not isinstance(url, str):
        return False
    if any(ord(char) < 32 or 127 <= ord(char) < 160 for char in url):
        return False
    return bool(re.match(r"^magnet:\?(?:.*&)?xt=urn:(?:btih|btmh):[A-Za-z0-9]+", url, re.IGNORECASE))


def validate_gopeed_source(source):
    if is_magnet_url(source):
        return source
    return validate_url(source)

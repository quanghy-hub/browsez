// Pure, DOM-free smart engine router shared by the popup and unit tests.
// Uses exact registrable/subdomain matching (never broad substring checks)
// plus optional HTTP header and tab media-stream hints.

const MAGNET_RE = /^magnet:\?(?:.*&)?xt=urn:(?:btih|btmh):[A-Za-z0-9]+/i;
const STREAM_PATH_RE = /\.(m3u8|mpd)(?:$|[?#])/i;
const STREAM_HINT_RE = /(?:videoplayback|[?&]mime=video|[?&]mime_type=video)/i;
const DIRECT_FILE_EXT_RE =
  /\.(zip|rar|7z|tar|gz|bz2|xz|tgz|iso|dmg|pkg|exe|msi|bin|apk|deb|rpm|pdf|epub|torrent)(?:$|[?#])/i;
const DIRECT_MEDIA_EXT_RE =
  /\.(mp4|mkv|mov|m4v|webm|avi|mp3|m4a|flac|wav|opus|ogg|aac)(?:$|[?#])/i;
const DIRECT_CONTENT_TYPE_RE =
  /^(?:application\/(?:octet-stream|zip|x-zip-compressed|x-rar-compressed|x-7z-compressed|x-tar|gzip|x-iso9660-image|pdf|x-apple-diskimage|x-bittorrent)|video\/|audio\/)/i;
const HTML_CONTENT_TYPE_RE = /^text\/html/i;

const CYBERDROP_DOMAINS = [
  "gofile.io",
  "cyberdrop.me",
  "cyberdrop.cr",
  "cyberdrop.to",
  "cyberfile.me",
  "mediafire.com",
  "mega.nz",
  "mega.co.nz",
  "1fichier.com",
  "buzzheavier.com",
  "coomer.su",
  "coomer.st",
  "kemono.su",
  "kemono.cr",
  "kemono.party",
  "simpcity.su",
  "simpcity.cr",
  "erome.com",
  "filester.me",
  "saint2.su",
  "saint2.pk",
];

const GALLERY_DOMAINS = [
  "pixiv.net",
  "deviantart.com",
  "danbooru.donmai.us",
  "gelbooru.com",
  "safebooru.org",
  "yande.re",
  "konachan.com",
  "konachan.net",
  "mangadex.org",
  "artstation.com",
  "flickr.com",
  "nhentai.net",
  "e-hentai.org",
  "exhentai.org",
  "imgur.com",
  "rule34.xxx",
  "sankakucomplex.com",
];

const VIDEO_DOMAINS = [
  "youtube.com",
  "youtu.be",
  "music.youtube.com",
  "tiktok.com",
  "vimeo.com",
  "twitch.tv",
  "bilibili.com",
  "dailymotion.com",
  "soundcloud.com",
  "bandcamp.com",
  "kick.com",
  "fb.watch",
];

const AMBIGUOUS_SOCIAL_DOMAINS = [
  "instagram.com",
  "x.com",
  "twitter.com",
  "reddit.com",
  "redd.it",
  "tumblr.com",
  "facebook.com",
];

function normalizeHostname(hostname) {
  return String(hostname || "").toLowerCase().replace(/\.+$/, "");
}

function matchesDomain(hostname, domain) {
  const host = normalizeHostname(hostname);
  const wanted = normalizeHostname(domain);
  return host === wanted || host.endsWith(`.${wanted}`);
}

function matchesAnyDomain(hostname, domains) {
  return domains.some((domain) => matchesDomain(hostname, domain));
}

function isBunkrHost(hostname) {
  return /(?:^|\.)bunkrr?\.[a-z]{2,}$/i.test(normalizeHostname(hostname));
}

export function isMagnetUrl(value) {
  const raw = String(value || "");
  if (!raw) return false;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 32 || (code >= 127 && code < 160)) return false;
  }
  return MAGNET_RE.test(raw.trim());
}

function parseWebUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    // Align with the native host (url_tools): reject single-label hosts
    // so LAN names like "nas" fail early here instead of at the host.
    // "localhost" is the one exception kept for local dev URLs.
    const host = normalizeHostname(parsed.hostname);
    if (!host) return null;
    if (host.split(".").filter(Boolean).length < 2 && host !== "localhost") return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isAmbiguousSocialUrl(value) {
  const parsed = parseWebUrl(value);
  if (!parsed) return false;
  const host = normalizeHostname(parsed.hostname);
  const path = parsed.pathname.toLowerCase();
  if (matchesDomain(host, "instagram.com") && /^\/(?:reels?|stories)\b/.test(path)) {
    return false;
  }
  if (matchesDomain(host, "facebook.com") && /(?:^\/reel\/|^\/watch\/?|\/videos\/)/.test(path)) {
    return false;
  }
  return matchesAnyDomain(host, AMBIGUOUS_SOCIAL_DOMAINS);
}

function pickStreamEngine(availableTools) {
  const hasNm3u8 = availableTools?.["n-m3u8dl-re"]?.available === true;
  if (hasNm3u8) {
    return {
      engine: "n-m3u8dl-re",
      reason: "HLS/DASH stream (.m3u8/.mpd)",
      confidence: "high",
    };
  }
  return {
    engine: "ytdlp",
    reason: availableTools
      ? "HLS/DASH stream (N_m3u8DL-RE chưa cài → yt-dlp)"
      : "HLS/DASH stream",
    confidence: "high",
  };
}

/**
 * Recommends the best download engine for a URL and optional page/HTTP hints.
 * @param {{
 *   url: string,
 *   contentType?: string,
 *   contentDisposition?: string,
 *   hasVideoStream?: boolean | null,
 *   availableTools?: Record<string, { available?: boolean }> | null
 * }} input
 * @returns {{ engine: string, reason: string, confidence: "high" | "medium" | "low" }}
 */
export function recommendEngine(input) {
  const url = String(input?.url || "").trim();
  const contentType = String(input?.contentType || "").trim();
  const contentDisposition = String(input?.contentDisposition || "").trim();
  const hasVideoStream = input?.hasVideoStream;
  const availableTools = input?.availableTools || null;

  // Layer 1: unambiguous syntax (magnet / raw stream)
  if (isMagnetUrl(url)) {
    return { engine: "gopeed", reason: "Torrent / magnet link", confidence: "high" };
  }

  const parsed = parseWebUrl(url);
  if (!parsed) {
    return { engine: "ytdlp", reason: "Default fallback", confidence: "low" };
  }

  const host = normalizeHostname(parsed.hostname);
  const path = parsed.pathname.toLowerCase();
  const pathAndQuery = `${parsed.pathname}${parsed.search}`.toLowerCase();

  // Stream/file extensions match on the pathname only: a .m3u8/.mp4 in a
  // query string (e.g. ?file=clip.mp4) must not reroute the engine.
  if (STREAM_PATH_RE.test(path)) {
    return pickStreamEngine(availableTools);
  }
  if (STREAM_HINT_RE.test(pathAndQuery)) {
    return { engine: "ytdlp", reason: "Detected video stream URL", confidence: "high" };
  }

  // Layer 2: HTTP header hints and direct binary/file extensions
  if (/attachment/i.test(contentDisposition)) {
    return { engine: "gopeed", reason: "Direct attachment download", confidence: "high" };
  }
  if (contentType && !HTML_CONTENT_TYPE_RE.test(contentType) && DIRECT_CONTENT_TYPE_RE.test(contentType)) {
    return { engine: "gopeed", reason: `Direct file (${contentType.split(";")[0]})`, confidence: "high" };
  }
  if (DIRECT_FILE_EXT_RE.test(path)) {
    return { engine: "gopeed", reason: "Direct file/archive URL", confidence: "high" };
  }
  if (DIRECT_MEDIA_EXT_RE.test(path) && !matchesAnyDomain(host, VIDEO_DOMAINS)) {
    return { engine: "gopeed", reason: "Direct media file URL", confidence: "medium" };
  }

  // Layer 3: exact domain + media context
  if (matchesDomain(host, "pixeldrain.com") && path.startsWith("/api/file/")) {
    return { engine: "gopeed", reason: "Pixeldrain direct file API", confidence: "high" };
  }
  if (isBunkrHost(host) || matchesDomain(host, "pixeldrain.com") || matchesAnyDomain(host, CYBERDROP_DOMAINS)) {
    return { engine: "cyberdrop-dl", reason: `Bulk/file-host (${host})`, confidence: "high" };
  }
  if (matchesAnyDomain(host, GALLERY_DOMAINS)) {
    return { engine: "gallery-dl", reason: `Gallery/image site (${host})`, confidence: "high" };
  }
  if (
    matchesAnyDomain(host, VIDEO_DOMAINS) ||
    (matchesDomain(host, "instagram.com") && /^\/(?:reels?|stories)\b/.test(path)) ||
    (matchesDomain(host, "facebook.com") && /(?:^\/reel\/|^\/watch\/?|\/videos\/)/.test(path))
  ) {
    return { engine: "ytdlp", reason: `Video platform (${host})`, confidence: "high" };
  }
  if (matchesAnyDomain(host, AMBIGUOUS_SOCIAL_DOMAINS)) {
    if (hasVideoStream === true) {
      return { engine: "ytdlp", reason: `Video stream detected on ${host}`, confidence: "medium" };
    }
    if (hasVideoStream === false) {
      return { engine: "gallery-dl", reason: `Image/post without video stream (${host})`, confidence: "medium" };
    }
    return { engine: "ytdlp", reason: `Social post (${host})`, confidence: "low" };
  }

  return { engine: "ytdlp", reason: "Default fallback", confidence: "low" };
}

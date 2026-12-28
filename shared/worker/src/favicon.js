import { CORS_HEADERS, errorResponse } from './utils.js';

export const FAVICON_RESOLVER_VERSION = 5;
export const FAVICON_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const FAVICON_MISS_TTL_MS = 6 * 60 * 60 * 1000;
// A stale-but-good entry may be served past its TTL only for this grace
// period beyond TTL expiry (i.e. until servedAt + TTL + this bound;
// revalidation only happens after TTL, so a bound from servedAt alone
// could never apply), and a failed re-resolve backs off
// for this long (via stored lastAttempt) instead of re-scraping upstream
// on every post-TTL request.
export const FAVICON_STALE_MAX_MS = 7 * 24 * 60 * 60 * 1000;
export const FAVICON_RETRY_BACKOFF_MS = FAVICON_MISS_TTL_MS;
export const FAVICON_RATE_LIMIT_MAX_REQUESTS = 120;
export const FAVICON_MAX_BYTES = 512 * 1024;
export const FAVICON_HTML_MAX_BYTES = 256 * 1024;
export const FAVICON_MANIFEST_MAX_BYTES = 64 * 1024;
export const FAVICON_FETCH_TIMEOUT_MS = 4000;

const BLOCKED_HOST_SUFFIXES = ['.local', '.localhost', '.internal', '.arpa', '.home'];
const DOMAIN_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const SVG_UNSAFE_RE = /<script\b|<foreignObject\b|javascript\s*:|on[a-z]+\s*=|<!ENTITY/i;

// Residual SSRF limit: Cloudflare Workers expose no DNS-resolution API in
// this resolver, so a *public hostname* that resolves to a private/loopback
// address (or rebinds between fetches) cannot be detected before fetch.
// Mitigation is maximal literal-hostname screening (below) plus revalidation
// of every redirect hop in safeFetch; the resolved-IP check itself is not
// available on this platform.

const GOOGLE_PLACEHOLDER_GLOBE_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsSAAALEgHS3X78AAACiElEQVQ4EaVTzU8TURCf2tJuS7tQtlRb6UKBIkQwkRRSEzkQgyEc6lkOKgcOph78Y+CgjXjDs2i44FXY9AMTlQRUELZapVlouy3d7kKtb0Zr0MSLTvL2zb75eL838xtTvV6H/xELBptMJojeXLCXyobnyog4YhzXYvmCFi6qVSfaeRdXdrfaU1areV5KykmX06rcvzumjY/1ggkR3Jh+bNf1mr8v1D5bLuvR3qDgFbvbBJYIrE1mCIoCrKxsHuzK+Rzvsi29+6DEbTZz9unijEYI8ObBgXOzlcrx9OAlXyDYKUCzwwrDQx1wVDGg089Dt+gR3mxmhcUnaWeoxwMbm/vzDFzmDEKMMNhquRqduT1KwXiGt0vre6iSeAUHNDE0d26NBtAXY9BACQyjFusKuL2Ry+IPb/Y9ZglwuVscdHaknUChqLF/O4jn3V5dP4mhgRJgwSYm+gV0Oi3XrvYB30yvhGa7BS70eGFHPoTJyQHhMK+F0ZesRVVznvXw5Ixv7/C10moEo6OZXbWvlFAF9FVZDOqEABUMRIkMd8GnLwVWg9/RkJF9sA4oDfYQAuzzjqzwvnaRUFxn/X2ZlmGLXAE7AL52B4xHgqAUqrC1nSNuoJkQtLkdqReszz/9aRvq90NOKdOS1nch8TpL555WDp49f3uAMXhACRjD5j4ykuCtf5PP7Fm1b0DIsl/VHGezzP1KwOiZQobFF9YyjSRYQETRENSlVzI8iK9mWlzckpSSCQHVALmN9Az1euDho9Xo8vKGd2rqooA8yBcrwHgCqYR0kMkWci08t/R+W4ljDCanWTg9TJGwGNaNk3vYZ7VUdeKsYJGFNkfSzjXNrSX20s4/h6kB81/271ghG17l+rPTAAAAAElFTkSuQmCC';

// Curated vector SVGs for login-walled apps (Google Workspace redirects scrapers
// to accounts.google.com, returning a 20x20 icon or generic "G") and dark-mode
// invisible brands (GitHub). Uses the 2026 Google Workspace gradient refresh
// from @thesvg/static (verified safe SVG) plus dashboard-icons fallbacks.
// Mutable CDN refs (@latest/default branch): fetched bytes are validated
// by parseImageDimensions and SVG is served under a CSP sandbox below.
const THESVG_BASE = 'https://cdn.jsdelivr.net/npm/@thesvg/static@latest/dist/svg';
const DASHBOARD_ICONS_BASE = 'https://cdn.jsdelivr.net/gh/homarr-labs/dashboard-icons/svg';
export const CURATED_ICON_URLS = Object.freeze({
  'drive.google.com': `${THESVG_BASE}/google-drive-2026/default.svg`,
  'keep.google.com': `${THESVG_BASE}/google-keep-2026/default.svg`,
  'docs.google.com': `${THESVG_BASE}/google-docs-2026/default.svg`,
  'sheets.google.com': `${THESVG_BASE}/google-sheets-2026/default.svg`,
  'slides.google.com': `${THESVG_BASE}/google-slides-2026/default.svg`,
  'calendar.google.com': `${THESVG_BASE}/google-calendar-2026/default.svg`,
  'meet.google.com': `${THESVG_BASE}/google-meet-2026/default.svg`,
  'mail.google.com': `${THESVG_BASE}/gmail-2026/default.svg`,
  'translate.google.com': `${THESVG_BASE}/google-translate-2026/default.svg`,
  'forms.google.com': `${THESVG_BASE}/google-forms-2026/default.svg`,
  'contacts.google.com': `${THESVG_BASE}/google-contacts-2026/default.svg`,
  'photos.google.com': `${DASHBOARD_ICONS_BASE}/google-photos.svg`,
  'maps.google.com': `${DASHBOARD_ICONS_BASE}/google-maps.svg`,
  'colab.research.google.com': `${DASHBOARD_ICONS_BASE}/google-colab.svg`,
  'github.com': `${DASHBOARD_ICONS_BASE}/github-light.svg`,
  'www.github.com': `${DASHBOARD_ICONS_BASE}/github-light.svg`,
});

const IMAGE_ACCEPT = 'image/svg+xml,image/avif,image/webp,image/png,image/jpeg,image/x-icon,image/*,*/*;q=0.8';
const ALLOWED_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
  'image/x-icon',
  'image/vnd.microsoft.icon',
  'image/avif',
]);

function isPrivateOrReservedIpv4(parts) {
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  return false;
}

/** Validates and normalizes a public hostname (rejects private/loopback IPs and junk). */
export function normalizeFaviconDomain(raw) {
  if (typeof raw !== 'string') return null;
  let host = raw.trim().toLowerCase();
  if (!host || host.length > 253) return null;
  if (host.endsWith('.')) host = host.slice(0, -1);
  if (!host || /[\s\\/@:?#[\]\u0000-\u001f\u007f]/.test(host)) return null;
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    return null;
  }

  const ipv4 = host.match(IPV4_RE);
  if (ipv4) {
    const octets = ipv4.slice(1).map(Number);
    if (octets.some((n) => n < 0 || n > 255)) return null;
    if (isPrivateOrReservedIpv4(octets)) return null;
    return octets.join('.');
  }

  const labels = host.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((label) => DOMAIN_LABEL_RE.test(label))) return null;
  // Numeric/hex host forms that some resolvers interpret as IPv4 literals
  // (127.1, 2130706433-style dotted variants, 0x7f.0.0.1, 0177.0.0.1) and
  // all-numeric TLDs are never legitimate favicon hostnames.
  if (labels.some((label) => /^0x[0-9a-f]+$/i.test(label))) return null;
  if (labels.every((label) => /^\d+$/.test(label))) return null;
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return host;
}

export function isSafePublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '80' && parsed.port !== '443') return false;
    return normalizeFaviconDomain(parsed.hostname) !== null;
  } catch {
    return false;
  }
}

export function getFaviconKey(domain) {
  // v5 (was v4): orphaning v4 entries discards any pre-fix poisoned bytes
  // (e.g. SVG mislabelled as PNG) stored under the old key.
  return `favicons/v5/${domain}`;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function readUint16BE(b, i) {
  return (b[i] << 8) | b[i + 1];
}

function readUint16LE(b, i) {
  return b[i] | (b[i + 1] << 8);
}

function readUint32BE(b, i) {
  return ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
}

function readUint32LE(b, i) {
  return (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes, start, end) {
  let crc = 0xffffffff;
  for (let i = start; i < end; i += 1) crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Decodes numeric/HTML entities an attacker could hide script payloads behind. */
function decodeSvgEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);?/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&(colon|tab|newline);/gi, (_m, name) =>
      ({ colon: ':', tab: '\t', newline: '\n' }[name.toLowerCase()] || '')
    );
}

function isGooglePlaceholderGlobe(bytes, contentType) {
  if (contentType !== 'image/png' || bytes.length > 2048) return false;
  return bytesToBase64(bytes) === GOOGLE_PLACEHOLDER_GLOBE_BASE64;
}

/**
 * Inspects real image bytes (never trusting Content-Type or size query hints).
 * Returns null for invalid/unsafe content (HTML error pages, scripted SVG).
 */
export function parseImageDimensions(bytes, rawContentType = '') {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return null;
  const ct = String(rawContentType || '').toLowerCase().split(';')[0].trim();

  // PNG: signature + IHDR chunk.
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    const ihdrLength = readUint32BE(bytes, 8);
    const isIhdr =
      bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
    if (!isIhdr || ihdrLength < 13) return null;
    const width = readUint32BE(bytes, 16);
    const height = readUint32BE(bytes, 20);
    if (!(width > 0 && height > 0 && width <= 8192 && height <= 8192)) return null;
    // Require the FULL IHDR chunk incl. CRC: a truncated header (e.g. a
    // 24-byte prefix) is rejected, and the CRC is verified at the real
    // chunk end (type+data end = 16 + ihdrLength), not a hard-coded
    // offset that only works for ihdrLength=13.
    const chunkEnd = 16 + ihdrLength;
    if (ihdrLength < 13 || chunkEnd + 4 > bytes.length) return null;
    if (crc32(bytes, 12, chunkEnd) !== readUint32BE(bytes, chunkEnd)) return null;
    return { width, height, contentType: 'image/png', isSvg: false };
  }

  // GIF: GIF87a / GIF89a.
  if (
    bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61
  ) {
    const width = readUint16LE(bytes, 6);
    const height = readUint16LE(bytes, 8);
    return width > 0 && height > 0 ? { width, height, contentType: 'image/gif', isSvg: false } : null;
  }

  // ICO: pick the largest image entry in the directory (0 means 256).
  // The directory must fit the file. ALL entries (entry count capped at a
  // sane 256, no early stop at #32) have their data offset/size validated,
  // and only sized, in-bounds entries are scored: size-0 entries carry no
  // image bytes, so their declared dimensions must not earn a score.
  if (bytes.length >= 6 && bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) {
    const rawCount = readUint16LE(bytes, 4);
    if (rawCount < 1 || rawCount > 256 || 6 + rawCount * 16 > bytes.length) return null;
    const dirEnd = 6 + rawCount * 16;
    let best = 0;
    let bestW = 0;
    let bestH = 0;
    let sawSizedEntry = false;
    for (let i = 0; i < rawCount; i += 1) {
      const offset = 6 + i * 16;
      const w = bytes[offset] || 256;
      const h = bytes[offset + 1] || 256;
      const size = readUint32LE(bytes, offset + 8);
      const imageOffset = readUint32LE(bytes, offset + 12);
      if (size === 0) continue;
      sawSizedEntry = true;
      if (imageOffset < dirEnd || imageOffset + size > bytes.length) continue;
      const m = Math.min(w, h);
      if (m > best) {
        best = m;
        bestW = w;
        bestH = h;
      }
    }
    if (!sawSizedEntry || best <= 0) return null;
    return { width: bestW, height: bestH, contentType: 'image/x-icon', isSvg: false };
  }

  // WebP: RIFF....WEBP (VP8X / VP8L / VP8 ).
  if (
    bytes.length >= 25 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height, contentType: 'image/webp', isSvg: false };
    }
    if (chunk === 'VP8L' && bytes.length >= 25 && bytes[20] === 0x2f) {
      const b1 = bytes[21];
      const b2 = bytes[22];
      const b3 = bytes[23];
      const b4 = bytes[24];
      const width = 1 + (((b2 & 0x3f) << 8) | b1);
      const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
      return { width, height, contentType: 'image/webp', isSvg: false };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const width = readUint16LE(bytes, 26) & 0x3fff;
      const height = readUint16LE(bytes, 28) & 0x3fff;
      return width > 0 && height > 0 ? { width, height, contentType: 'image/webp', isSvg: false } : null;
    }
  }

  // JPEG: walk markers until SOF.
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) break;
      const marker = bytes[i + 1];
      i += 2;
      if (marker === 0xd9 || marker === 0xda) break;
      const len = readUint16BE(bytes, i);
      if (len < 2 || i + len > bytes.length) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        const height = readUint16BE(bytes, i + 3);
        const width = readUint16BE(bytes, i + 5);
        return width > 0 && height > 0 ? { width, height, contentType: 'image/jpeg', isSvg: false } : null;
      }
      i += len;
    }
  }

  // SVG: verify root tag and reject script/event payloads.
  if (ct === 'image/svg+xml' || bytes[0] === 0x3c) {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, Math.min(bytes.length, 65536)));
    const head = text.trimStart();
    if (/^(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(head)) {
      const fullText =
        bytes.length <= 65536 ? text : new TextDecoder('utf-8', { fatal: false }).decode(bytes);
      // Regex alone misses entity-encoded payloads, so screen decoded text
      // too; responses additionally carry a CSP sandbox (see below).
      if (SVG_UNSAFE_RE.test(fullText) || SVG_UNSAFE_RE.test(decodeSvgEntities(fullText))) return null;
      return { width: 0, height: 0, contentType: 'image/svg+xml', isSvg: true };
    }
  }

  // AVIF: require ftyp plus a real ispe box with dimensions. A bare ftyp
  // header is truncated; never fabricate 128x128 for it (which scored at
  // the >=328 provider short-circuit and cached broken icons for 30d).
  // Walk boxes with bounds (top-level and known containers such as
  // meta>iprp>ipco where ispe lives) instead of scanning the whole payload
  // for the first "ispe" bytes, which could be payload data.
  if (
    ct === 'image/avif' &&
    bytes.length >= 12 &&
    bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70
  ) {
    const CONTAINERS = new Set(['meta', 'iprp', 'ipco', 'moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf']);
    let boxesSeen = 0;
    const findIspe = (start, end, depth) => {
      let off = start;
      while (off + 8 <= end && depth <= 8 && boxesSeen < 512) {
        boxesSeen += 1;
        const size32 = readUint32BE(bytes, off);
        const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
        let header = 8;
        let size = size32;
        if (size32 === 1) {
          if (off + 16 > end) return null;
          const hi = readUint32BE(bytes, off + 8);
          const lo = readUint32BE(bytes, off + 12);
          if (hi !== 0) return null; // absurd >4GiB box in a <=512KiB favicon
          size = lo;
          header = 16;
        } else if (size32 === 0) {
          size = end - off;
        }
        if (size < header || off + size > end) return null;
        const boxEnd = off + size;
        if (type === 'ispe') {
          // size(4) type(4) version/flags(4) width(4) height(4)
          if (size < header + 12) return null;
          const width = readUint32BE(bytes, off + header + 4);
          const height = readUint32BE(bytes, off + header + 8);
          return width > 0 && height > 0 && width <= 16384 && height <= 16384
            ? { width, height }
            : null;
        }
        if (CONTAINERS.has(type)) {
          // `meta` carries 4 version/flags bytes before its children.
          const childStart = off + header + (type === 'meta' ? 4 : 0);
          if (childStart <= boxEnd) {
            const found = findIspe(childStart, boxEnd, depth + 1);
            if (found) return found;
          }
        }
        off = boxEnd;
      }
      return null;
    };
    const dims = findIspe(0, bytes.length, 0);
    return dims ? { ...dims, contentType: 'image/avif', isSvg: false } : null;
  }

  return null;
}

/**
 * Ranks icons by true resolution and provenance:
 * SVG beats raster; direct site / provider icons >= 48px beat Google S2 so
 * an upscaled blurry Google thumbnail never displaces a crisp real icon.
 */
export function scoreFaviconCandidate({ isSvg, width, height, originKind }) {
  if (isSvg) return originKind === 'direct' ? 1000 : 950;
  const minSize = Math.min(512, Math.min(Number(width) || 0, Number(height) || 0));
  if (minSize <= 0) return 0;
  if (minSize < 48) return minSize;
  if (originKind === 'direct') return minSize + 200;
  if (originKind === 'provider') return minSize + 100;
  return minSize;
}

function parseAttributes(tag) {
  const attrs = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let match;
  while ((match = attrRe.exec(tag))) {
    attrs[match[1].toLowerCase()] = (match[2] ?? match[3] ?? match[4] ?? '').trim();
  }
  return attrs;
}

function parseDeclaredSize(sizes, type, href) {
  if (/svg/i.test(type || '') || /\.svg(?:[?#]|$)/i.test(href || '')) return 1000;
  if (!sizes) return 0;
  if (/\bany\b/i.test(sizes)) return 1000;
  let best = 0;
  for (const part of String(sizes).split(/\s+/)) {
    const m = part.match(/^(\d{1,4})x(\d{1,4})$/i);
    if (m) best = Math.max(best, Math.min(Number(m[1]), Number(m[2])));
  }
  return best;
}

function resolvePublicCandidate(rawHref, baseUrl) {
  if (!rawHref || typeof rawHref !== 'string') return null;
  try {
    const resolved = new URL(rawHref.trim(), baseUrl).href;
    return isSafePublicUrl(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

export function extractIconLinksFromHtml(html, baseUrl) {
  const ranked = [];
  let manifestUrl = null;
  const linkRe = /<link\b[^>]*>/gi;
  let match;
  while ((match = linkRe.exec(String(html || '')))) {
    const attrs = parseAttributes(match[0]);
    const rel = String(attrs.rel || '').toLowerCase();
    const href = resolvePublicCandidate(attrs.href, baseUrl);
    if (!href) continue;

    const tokens = rel.split(/\s+/);
    if (tokens.includes('manifest') && !manifestUrl) {
      manifestUrl = href;
      continue;
    }
    const isApple = tokens.includes('apple-touch-icon') || tokens.includes('apple-touch-icon-precomposed');
    const isIcon = tokens.includes('icon');
    if (!isApple && !isIcon) continue;

    let priority = parseDeclaredSize(attrs.sizes, attrs.type, href);
    if (isApple && priority === 0) priority = 180;
    if (isIcon && priority === 0) priority = 32;
    ranked.push({ url: href, priority });
  }

  ranked.sort((a, b) => b.priority - a.priority);
  const seen = new Set();
  const iconCandidates = [];
  for (const item of ranked) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    iconCandidates.push(item.url);
  }
  return { iconCandidates, manifestUrl };
}

export function extractIconLinksFromManifest(manifest, manifestUrl) {
  if (!manifest || typeof manifest !== 'object' || !Array.isArray(manifest.icons)) return [];
  const ranked = [];
  for (const icon of manifest.icons) {
    if (!icon || typeof icon !== 'object') continue;
    const purpose = String(icon.purpose || '').toLowerCase();
    if (purpose === 'monochrome') continue;
    const url = resolvePublicCandidate(icon.src, manifestUrl);
    if (!url) continue;
    ranked.push({ url, priority: parseDeclaredSize(icon.sizes, icon.type, url) || 64 });
  }
  ranked.sort((a, b) => b.priority - a.priority);
  return ranked.map((item) => item.url);
}

async function readBytesWithLimit(res, maxBytes) {
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new Error('Response too large');
  }
  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) throw new Error('Response too large');
    return buf;
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
    total += chunk.byteLength;
    if (total > maxBytes) {
      await reader.cancel?.().catch(() => {});
      throw new Error('Response too large');
    }
    chunks.push(chunk);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function safeFetch(rawUrl, { timeoutMs = FAVICON_FETCH_TIMEOUT_MS, maxBytes, accept, fetchImpl = fetch, maxRedirects = 3 } = {}) {
  let current = rawUrl;
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (!isSafePublicUrl(current)) throw new Error('Blocked URL');
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetchImpl(current, {
        redirect: 'manual',
        signal: controller?.signal,
        headers: {
          'User-Agent': 'BrowsezFaviconResolver/1.0',
          ...(accept ? { Accept: accept } : {}),
        },
      });
      if (res.status >= 300 && res.status < 400) {
        const location = res.headers?.get?.('location');
        if (!location || hop === maxRedirects) throw new Error('Too many redirects');
        current = new URL(location, current).href;
        continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bytes = await readBytesWithLimit(res, maxBytes);
      return { res, bytes, finalUrl: current };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  throw new Error('Too many redirects');
}

async function fetchImageCandidate(url, { source, originKind, fetchImpl, timeoutMs = 3500 }) {
  const { res, bytes } = await safeFetch(url, {
    timeoutMs,
    maxBytes: FAVICON_MAX_BYTES,
    accept: IMAGE_ACCEPT,
    fetchImpl,
  });
  if (source === 'icon.horse' && res.headers?.get?.('x-icon-fallback') === 'true') {
    return null;
  }
  const ct = String(res.headers?.get?.('content-type') || '').toLowerCase().split(';')[0].trim();
  if (ct && !ct.startsWith('image/') && ct !== 'application/octet-stream') {
    return null;
  }
  const parsed = parseImageDimensions(bytes, ct);
  if (!parsed || !ALLOWED_IMAGE_TYPES.has(parsed.contentType)) return null;
  if (source === 'google' && isGooglePlaceholderGlobe(bytes, parsed.contentType)) {
    return null;
  }
  const score = scoreFaviconCandidate({
    isSvg: parsed.isSvg,
    width: parsed.width,
    height: parsed.height,
    originKind,
  });
  if (score <= 0) return null;
  return {
    bytes,
    contentType: parsed.contentType,
    width: parsed.width,
    height: parsed.height,
    source,
    score,
  };
}

function pickBest(results) {
  let best = null;
  for (const res of results) {
    if (res.status !== 'fulfilled' || !res.value) continue;
    if (!best || res.value.score > best.score) best = res.value;
  }
  return best;
}

export async function resolveBestFavicon(domain, { fetchImpl = fetch } = {}) {
  const safeDomain = normalizeFaviconDomain(domain);
  if (!safeDomain) return null;

  const curatedUrl = Object.prototype.hasOwnProperty.call(CURATED_ICON_URLS, safeDomain)
    ? CURATED_ICON_URLS[safeDomain]
    : '';
  if (curatedUrl) {
    try {
      const curated = await fetchImageCandidate(curatedUrl, {
        source: 'curated',
        originKind: 'direct',
        fetchImpl,
        timeoutMs: 3500,
      });
      if (curated) return { ...curated, score: 1200 };
    } catch {
      // Fall through to normal scraping/providers if CDN is unreachable.
    }
  }

  const baseUrl = `https://${safeDomain}/`;
  const rankedDirect = [];
  const addDirect = (u, rank) => {
    if (!rankedDirect.some((item) => item.url === u)) rankedDirect.push({ url: u, rank });
  };
  try {
    const htmlRes = await safeFetch(baseUrl, {
      timeoutMs: 3500,
      maxBytes: FAVICON_HTML_MAX_BYTES,
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
      fetchImpl,
    });
    const html = new TextDecoder('utf-8', { fatal: false }).decode(htmlRes.bytes);
    const { iconCandidates, manifestUrl } = extractIconLinksFromHtml(html, htmlRes.finalUrl || baseUrl);
    iconCandidates.forEach((u, idx) => addDirect(u, (/\.svg(?:[?#]|$)/i.test(u) ? 1000 : 500 - idx)));
    if (manifestUrl) {
      try {
        const manRes = await safeFetch(manifestUrl, {
          timeoutMs: 2000,
          maxBytes: FAVICON_MANIFEST_MAX_BYTES,
          accept: 'application/manifest+json,application/json;q=0.9,*/*;q=0.1',
          fetchImpl,
        });
        const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(manRes.bytes));
        extractIconLinksFromManifest(manifest, manRes.finalUrl || manifestUrl).forEach((u, idx) =>
          addDirect(u, (/\.svg(?:[?#]|$)/i.test(u) ? 990 : 480 - idx))
        );
      } catch {
        // Optional manifest; continue with HTML icons.
      }
    }
  } catch {
    // Site may block bots or time out; fall back to well-known paths + providers.
  }

  addDirect(`${baseUrl}apple-touch-icon.png`, 100);
  addDirect(`${baseUrl}favicon.ico`, 10);
  rankedDirect.sort((a, b) => b.rank - a.rank);
  const uniqueDirect = rankedDirect.slice(0, 3).map((item) => item.url);
  const directResults = await Promise.allSettled(
    uniqueDirect.map((u) => fetchImageCandidate(u, { source: 'direct', originKind: 'direct', fetchImpl, timeoutMs: 3000 }))
  );
  let best = pickBest(directResults);

  // Skip third-party lookups when direct site scraping already found an SVG or >=128px icon.
  if (best && best.score >= 328) return best;

  const providerSpecs = [
    { url: `https://icon.horse/icon/${encodeURIComponent(safeDomain)}?fallback=404`, source: 'icon.horse', originKind: 'provider' },
    { url: `https://a.favicon.im/${encodeURIComponent(safeDomain)}?larger=true`, source: 'favicon.im', originKind: 'provider' },
    { url: `https://www.google.com/s2/favicons?domain=${encodeURIComponent(safeDomain)}&sz=256`, source: 'google', originKind: 'google' },
  ];
  const providerResults = await Promise.allSettled(
    providerSpecs.map((spec) => fetchImageCandidate(spec.url, { ...spec, fetchImpl, timeoutMs: 3500 }))
  );
  const providerBest = pickBest(providerResults);
  if (providerBest && (!best || providerBest.score > best.score)) best = providerBest;
  return best;
}

function faviconImageResponse(bytes, { contentType, source, score, cacheStatus }) {
  // Derive the served type (and thus the SVG CSP below) from the SNIFFED
  // bytes, never from a stored/declared contentType alone: a legacy entry
  // mislabelled image/png whose bytes are SVG must still get the CSP.
  const sniffed = parseImageDimensions(bytes, contentType);
  const servedType = sniffed?.contentType || contentType;
  const isSvg = servedType === 'image/svg+xml';
  return new Response(bytes, {
    status: 200,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': servedType,
      // Attacker-controlled SVG must never execute as a document on this
      // origin: sandbox it with scripts/networks off, regardless of what
      // the regex screening above missed (e.g. entity-encoded payloads).
      ...(isSvg
        ? {
            'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; sandbox",
            'Content-Disposition': 'inline; filename="favicon.svg"'
          }
        : {}),
      // STALE bytes are past their TTL: never hand downstream caches a
      // fresh 24h lifetime for them.
      'Cache-Control': cacheStatus === 'STALE' ? 'private, max-age=0' : 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'X-Favicon-Source': String(source || ''),
      'X-Favicon-Score': String(score || 0),
      'X-Favicon-Cache': cacheStatus,
      'X-Favicon-Version': String(FAVICON_RESOLVER_VERSION),
    },
  });
}

function faviconMissResponse(cacheStatus) {
  return new Response(JSON.stringify({ ok: false, error: 'Favicon not found', missed: true }), {
    status: 404,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Favicon-Cache': cacheStatus,
    },
  });
}

export async function handleFaviconRequest(request, env, url, { fetchImpl = fetch, now = Date.now() } = {}) {
  if (request.method !== 'GET') {
    return errorResponse('Method not allowed', 405);
  }
  const domain = normalizeFaviconDomain(url.searchParams.get('domain'));
  if (!domain) {
    return errorResponse('Invalid domain', 400);
  }

  const refresh = url.searchParams.get('refresh') === '1';
  const bucket = env?.EXTENSION_BUCKET;
  const key = getFaviconKey(domain);

  // Always peek at the cache first: even on refresh=1 (and on natural
  // expiry) a previous good entry is kept in hand so a failed re-resolve
  // can serve it stale instead of overwriting it with a zero-byte miss.
  // Stale entries are NOT immortal: they are re-sniffed before serving,
  // served only within FAVICON_STALE_MAX_MS of their stored servedAt, and
  // a recent failed re-resolve (stored lastAttempt) backs off re-scraping.
  let staleGood = null;
  if (bucket && typeof bucket.get === 'function') {
    try {
      const cached = await bucket.get(key);
      if (cached) {
        const meta = cached.customMetadata || {};
        const updatedAt = Number(meta.updatedAt) || 0;
        const servedAt = Number(meta.servedAt) || updatedAt;
        const lastAttempt = Number(meta.lastAttempt) || 0;
        const age = updatedAt ? now - updatedAt : Infinity;
        const inBackoff = lastAttempt > 0 && now - lastAttempt < FAVICON_RETRY_BACKOFF_MS && now >= lastAttempt;
        if (meta.status === 'ok') {
          const buf = new Uint8Array(await cached.arrayBuffer());
          if (buf.byteLength > 0) {
            const sniffed = parseImageDimensions(buf, cached.httpMetadata?.contentType || '');
            if (sniffed && ALLOWED_IMAGE_TYPES.has(sniffed.contentType)) {
              staleGood = {
                bytes: buf,
                contentType: sniffed.contentType,
                source: meta.source || 'cache',
                score: meta.score || 0,
                width: sniffed.width,
                height: sniffed.height,
                updatedAt,
                servedAt,
              };
              if (!refresh && age < FAVICON_CACHE_TTL_MS) {
                return faviconImageResponse(staleGood.bytes, {
                  contentType: staleGood.contentType,
                  source: staleGood.source,
                  score: staleGood.score,
                  cacheStatus: 'HIT',
                });
              }
              const withinStaleBound = servedAt > 0 && now - servedAt <= FAVICON_CACHE_TTL_MS + FAVICON_STALE_MAX_MS;
              if (!refresh && inBackoff) {
                if (withinStaleBound) {
                  return faviconImageResponse(staleGood.bytes, {
                    contentType: staleGood.contentType,
                    source: staleGood.source,
                    score: staleGood.score,
                    cacheStatus: 'STALE',
                  });
                }
                return faviconMissResponse('HIT');
              }
            } else if (!refresh && inBackoff) {
              // Cached bytes no longer validate: back off instead of
              // re-scraping upstream on every post-TTL request.
              return faviconMissResponse('HIT');
            }
          }
        } else if (!refresh && meta.status === 'miss' && age < FAVICON_MISS_TTL_MS) {
          return faviconMissResponse('HIT');
        }
      }
    } catch (err) {
      console.error('Favicon cache read failed', err);
    }
  }

  const resolved = await resolveBestFavicon(domain, { fetchImpl });
  if (!resolved) {
    // Serve a sniff-valid stale icon only within its bounded age, and
    // record this attempt (bytes/servedAt untouched) so post-TTL requests
    // back off for FAVICON_RETRY_BACKOFF_MS instead of re-scraping.
    if (staleGood && staleGood.servedAt > 0 && now - staleGood.servedAt <= FAVICON_CACHE_TTL_MS + FAVICON_STALE_MAX_MS) {
      if (bucket && typeof bucket.put === 'function') {
        try {
          await bucket.put(key, staleGood.bytes, {
            httpMetadata: {
              contentType: staleGood.contentType,
              cacheControl: 'private, max-age=86400',
            },
            customMetadata: {
              status: 'ok',
              source: staleGood.source,
              score: String(staleGood.score || 0),
              width: String(staleGood.width || 0),
              height: String(staleGood.height || 0),
              updatedAt: String(staleGood.updatedAt || staleGood.servedAt),
              servedAt: String(staleGood.servedAt),
              lastAttempt: String(now),
            },
          });
        } catch (err) {
          console.error('Favicon stale-attempt cache write failed', err);
        }
      }
      return faviconImageResponse(staleGood.bytes, {
        contentType: staleGood.contentType,
        source: staleGood.source,
        score: staleGood.score,
        cacheStatus: 'STALE',
      });
    }
    if (bucket && typeof bucket.put === 'function') {
      try {
        await bucket.put(key, new Uint8Array(0), {
          httpMetadata: { contentType: 'application/octet-stream' },
          customMetadata: { status: 'miss', updatedAt: String(now), lastAttempt: String(now) },
        });
      } catch (err) {
        console.error('Favicon miss cache write failed', err);
      }
    }
    return faviconMissResponse('MISS');
  }

  if (bucket && typeof bucket.put === 'function') {
    try {
      await bucket.put(key, resolved.bytes, {
        httpMetadata: {
          contentType: resolved.contentType,
          cacheControl: 'private, max-age=86400',
        },
        customMetadata: {
          status: 'ok',
          source: resolved.source,
          score: String(resolved.score),
          width: String(resolved.width),
          height: String(resolved.height),
          updatedAt: String(now),
          servedAt: String(now),
          lastAttempt: String(now),
        },
      });
    } catch (err) {
      console.error('Favicon cache write failed', err);
    }
  }

  return faviconImageResponse(resolved.bytes, {
    contentType: resolved.contentType,
    source: resolved.source,
    score: resolved.score,
    cacheStatus: 'MISS',
  });
}

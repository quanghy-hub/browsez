import { getSyncHeaders, getValidWorkerBase } from './sync-api-endpoints.js';

/**
 * Fetches favicon bytes directly from the extension page and converts them to
 * a data: URL. This replaces the background service worker message handler so
 * the extension works without a background worker (which Chromium browsers on
 * Android cannot always register reliably).
 */
export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read image blob'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Detects Google's generic 16x16 placeholder globe icon returned when a domain
 * does not have a favicon. Matches the full known data URL on Google S2
 * responses only (never a generic 16x16 PNG IHDR header prefix).
 */
const GOOGLE_PLACEHOLDER_GLOBES = new Set([
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAsSAAALEgHS3X78AAACiElEQVQ4EaVTzU8TURCf2tJuS7tQtlRb6UKBIkQwkRRSEzkQgyEc6lkOKgcOph78Y+CgjXjDs2i44FXY9AMTlQRUELZapVlouy3d7kKtb0Zr0MSLTvL2zb75eL838xtTvV6H/xELBptMJojeXLCXyobnyog4YhzXYvmCFi6qVSfaeRdXdrfaU1areV5KykmX06rcvzumjY/1ggkR3Jh+bNf1mr8v1D5bLuvR3qDgFbvbBJYIrE1mCIoCrKxsHuzK+Rzvsi29+6DEbTZz9unijEYI8ObBgXOzlcrx9OAlXyDYKUCzwwrDQx1wVDGg089Dt+gR3mxmhcUnaWeoxwMbm/vzDFzmDEKMMNhquRqduT1KwXiGt0vre6iSeAUHNDE0d26NBtAXY9BACQyjFusKuL2Ry+IPb/Y9ZglwuVscdHaknUChqLF/O4jn3V5dP4mhgRJgwSYm+gV0Oi3XrvYB30yvhGa7BS70eGFHPoTJyQHhMK+F0ZesRVVznvXw5Ixv7/C10moEo6OZXbWvlFAF9FVZDOqEABUMRIkMd8GnLwVWg9/RkJF9sA4oDfYQAuzzjqzwvnaRUFxn/X2ZlmGLXAE7AL52B4xHgqAUqrC1nSNuoJkQtLkdqReszz/9aRvq90NOKdOS1nch8TpL555WDp49f3uAMXhACRjD5j4ykuCtf5PP7Fm1b0DIsl/VHGezzP1KwOiZQobFF9YyjSRYQETRENSlVzI8iK9mWlzckpSSCQHVALmN9Az1euDho9Xo8vKGd2rqooA8yBcrwHgCqYR0kMkWci08t/R+W4ljDCanWTg9TJGwGNaNk3vYZ7VUdeKsYJGFNkfSzjXNrSX20s4/h6kB81/271ghG17l+rPTAAAAAElFTkSuQmCC'
]);

function isGoogleFaviconUrl(url) {
  try {
    const parsed = new URL(url);
    return parsed.hostname === 'www.google.com' && parsed.pathname.startsWith('/s2/favicons');
  } catch {
    return false;
  }
}

function isPlaceholderGlobe(dataUrl, sourceUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return false;
  return isGoogleFaviconUrl(sourceUrl) && GOOGLE_PLACEHOLDER_GLOBES.has(dataUrl);
}

function logFaviconFetchIssue(message, err) {
  try {
    const detail = err?.message || err?.name || '';
    if (typeof console !== 'undefined' && typeof console.debug === 'function') {
      console.debug(`[favicon-fetch] ${message}${detail ? `: ${detail}` : ''}`);
    }
  } catch {
    // Logging must never break a favicon lookup.
  }
}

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

/**
 * Same public-URL screening the Worker applies, client-side: direct fetches
 * must never reach LAN/loopback/link-local hosts (the extension page could
 * otherwise be used to probe the local network). Redirects are checked via
 * the final response URL in the fetch paths below.
 * Residual limit: a public hostname *resolving* to a private IP cannot be
 * detected client-side either — that check needs the Worker resolver.
 */
export function isPublicHttpUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    return isAllowedFaviconUrl(url);
  } catch {
    return false;
  }
}

function isAllowedFaviconUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  if (url.startsWith('data:image/')) return true;
  if (url.startsWith('chrome-extension://') && url.includes('/_favicon/')) return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || host === 'localhost') return false;
    if (/\.(local|localhost|internal|arpa|home)$/.test(host)) return false;
    if (host.includes(':')) {
      // IPv6 literal (URL strips the brackets): block loopback/ULA/link-local.
      if (/^(::1|::|fe[89ab]|fc|fd)/i.test(host)) return false;
      // NAT64 well-known/local-use prefixes (64:ff9b::/96, 64:ff9b:1::/48)
      // embed an IPv4 target in the low 32 bits — a literal screener cannot
      // prove that target public, so block the translation prefixes outright.
      if (/^64:ff9b:/i.test(host)) return false;
      const mapped = host.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
      if (mapped && isPrivateOrReservedIpv4(mapped[1].split('.').map(Number))) return false;
      // Hex-mapped/translated forms (URL canonicalizes ::ffff:a.b.c.d to
      // ::ffff:xxxx:xxxx, and ::ffff:0:xxxx:xxxx is the translated range):
      // expand to 8 groups and screen the embedded IPv4 like the dotted form.
      const embedded = ipv4FromHexMappedIpv6(host);
      if (embedded && isPrivateOrReservedIpv4(embedded)) return false;
      return true;
    }
    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) return !isPrivateOrReservedIpv4(ipv4.slice(1).map(Number));
    return true;
  } catch {
    return false;
  }
}

function ipv4FromHexMappedIpv6(host) {
  // Expand a compressed IPv6 literal to its 8 16-bit groups, or null when
  // it is not a well-formed literal. Dotted-quad tails count as 2 groups.
  let text = host.toLowerCase();
  const dotted = text.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const parts = dotted[1].split('.').map(Number);
    if (parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null;
    const hi = ((parts[0] << 8) | parts[1]).toString(16);
    const lo = ((parts[2] << 8) | parts[3]).toString(16);
    text = `${text.slice(0, dotted.index)}${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':').filter(Boolean) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (head.length + tail.length > 8) return null;
  const groups = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail].map(
    (g) => parseInt(g, 16)
  );
  if (groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  const isMapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff; // ::ffff:0:0/96
  const isTranslated =
    groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0; // ::ffff:0:0:0/96
  if (!isMapped && !isTranslated) return null;
  return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff];
}

const SVG_UNSAFE_RE = /<script\b|<foreignObject\b|javascript\s*:|on[a-z]+\s*=|<!ENTITY/i;

function decodeSvgEntities(text) {
  // Numeric character references an attacker could hide a script payload behind.
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

function decodeDataUrlText(dataUrl) {
  const comma = String(dataUrl).indexOf(',');
  if (comma < 0) return null;
  const meta = String(dataUrl).slice(0, comma);
  const payload = String(dataUrl).slice(comma + 1);
  try {
    if (/;base64$/i.test(meta) || meta.includes(';base64')) {
      if (typeof atob !== 'function') return null;
      const binary = atob(payload);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      return new TextDecoder().decode(bytes);
    }
    return decodeURIComponent(payload);
  } catch {
    return null;
  }
}

function definitiveError(message) {
  const error = new Error(message);
  error.definitive = true;
  return error;
}

function isTransientFetchError(err) {
  if (!err || err.definitive) return false;
  const name = String(err.name || '');
  const message = String(err.message || err || '');
  if (name === 'AbortError') return true;
  if (/abort|timed?\s?out|network|failed to fetch|load failed|fetch failed/i.test(message)) return true;
  // Any other rejection while reading the response body (reader.read(),
  // res.blob(), FileReader) is a body/network error, not a definitive miss.
  if (err instanceof TypeError) return true;
  return true;
}

async function readBlobWithLimit(res, maxBytes) {
  // Check the declared size upfront: without a streaming reader, res.blob()
  // would otherwise load an arbitrarily large body into memory first.
  const declaredSize = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
    throw definitiveError('Favicon response too large');
  }
  const reader = res.body?.getReader?.();
  if (!reader) {
    const blob = await res.blob();
    if (typeof blob?.size === 'number' && blob.size > maxBytes) {
      throw definitiveError('Favicon response too large');
    }
    return blob;
  }
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel?.().catch((err) => logFaviconFetchIssue('cancel failed', err));
      throw definitiveError('Favicon response too large');
    }
    chunks.push(value);
  }
  const contentType = String(res.headers?.get?.('content-type') || '')
    .split(';')[0]
    .trim();
  return new Blob(chunks, contentType ? { type: contentType } : undefined);
}

/**
 * Tries each candidate favicon URL in order and resolves with the first
 * successful image data URL along with its source URL.
 *
 * @param {string[]} urls Candidate favicon URLs (http/https).
 * @param {{ timeoutMs?: number, maxBytes?: number, force?: boolean }} [options]
 * @returns {Promise<{ dataUrl: string, sourceUrl: string }>}
 */
export const FAVICON_FETCH_TIMEOUT_MS = 8000;
// Icons are displayed at ~64px; anything larger is a page asset, an error
// page, or a misconfigured route — never worth caching as a data URL.
export const FAVICON_MAX_BYTES = 512 * 1024;

export async function fetchFaviconDataUrl(
  urls,
  { timeoutMs = FAVICON_FETCH_TIMEOUT_MS, maxBytes = FAVICON_MAX_BYTES, force = false } = {}
) {
  let sawResponse = false;
  let sawTransientError = false;
  for (const url of (urls || []).filter(Boolean)) {
    if (!isAllowedFaviconUrl(url)) {
      logFaviconFetchIssue(`skipping unsupported favicon URL scheme: ${url}`);
      continue;
    }
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        cache: force ? 'reload' : 'default',
        referrerPolicy: 'no-referrer',
        signal: controller?.signal,
        headers: {
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
        }
      });
      sawResponse = true;
      // Redirects are followed transparently by fetch; reject when the
      // final URL is a non-public target (per-hop URLs are not observable).
      if (typeof res.url === 'string' && res.url && !isAllowedFaviconUrl(res.url)) {
        throw definitiveError(`Blocked redirect to non-public favicon URL: ${res.url}`);
      }
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) sawTransientError = true;
        throw definitiveError(`HTTP ${res.status}`);
      }
      // icon.horse answers 200 with a generated letter tile when the site has
      // no icon (`X-Icon-Fallback: true`); that is a miss, not the site icon.
      if (res.headers?.get?.('x-icon-fallback') === 'true') {
        throw definitiveError('Icon service returned a generated fallback');
      }
      const contentType = String(res.headers?.get?.('content-type') || '')
        .toLowerCase()
        .split(';')[0]
        .trim();
      if (contentType && !contentType.startsWith('image/')) {
        throw definitiveError(`Unexpected favicon content-type: ${contentType}`);
      }
      if (!contentType) {
        // Unknown type: inconclusive, not a definitive miss. If this
        // candidate ultimately fails, callers must use the short retry TTL.
        sawTransientError = true;
      }
      const declaredSize = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw definitiveError('Favicon response too large');
      }
      const blob = await readBlobWithLimit(res, maxBytes);
      if (typeof blob?.size === 'number' && blob.size === 0) {
        throw definitiveError('Empty favicon response');
      }
      const dataUrl = await blobToDataUrl(blob);
      if (dataUrl?.startsWith('data:image/') && isPlaceholderGlobe(dataUrl, url)) {
        // Google's generic globe: a temporary miss, not proof the site can
        // never have an icon — do not let callers cache it for 14 days.
        sawTransientError = true;
        logFaviconFetchIssue('placeholder globe from icon service', url);
        continue;
      }
      if (dataUrl?.startsWith('data:image/')) {
        // Curated icons come from mutable CDN URLs (@latest/branch): inspect
        // SVG payloads (curated .svg candidates and any svg+xml data URL)
        // with the Worker's rule — decode the bytes and reject an HTML/root
        // payload or any script/event-handler content, instead of trusting
        // the declared image type. (The previous check sat inside this
        // data:image/ branch yet required !startsWith('data:image/'), so
        // it could never fire.) Residual: a benign-looking non-SVG text
        // payload is not root-tag-rejected here; as an <img> it cannot
        // execute, and the cache validator still gates what is stored.
        const isSvgCandidate =
          /\.svg(?:[?#]|$)/i.test(url) || /^data:image\/svg\+xml/i.test(dataUrl);
        if (isSvgCandidate) {
          const text = decodeDataUrlText(dataUrl);
          if (text === null) {
            throw definitiveError('Curated SVG candidate payload could not be inspected');
          }
          const trimmed = text.replace(/^\uFEFF/, '').trimStart();
          const looksLikeHtml = /^<!doctype\s+html|^<html[\s>]|^<head[\s>]|^<body[\s>]|^<script[\s>]/i.test(
            trimmed
          );
          if (looksLikeHtml || SVG_UNSAFE_RE.test(text) || SVG_UNSAFE_RE.test(decodeSvgEntities(text))) {
            throw definitiveError('Curated SVG candidate did not return a safe SVG image');
          }
        }
        return { dataUrl, sourceUrl: url };
      }
    } catch (err) {
      // Try the next candidate, but remember transient failures accurately:
      // a timeout/network/body error after an earlier 404 is still transient.
      if (isTransientFetchError(err)) {
        sawTransientError = true;
        if (!sawResponse) {
          // sawResponse stays false only when no candidate ever answered.
        }
        logFaviconFetchIssue('transient favicon fetch failure', err);
      } else {
        logFaviconFetchIssue('favicon candidate missed', err);
      }
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  const error = new Error('No favicon candidates resolved');
  // No candidate answered at all (offline, DNS, blocked): callers must not
  // remember "this site has no icon" for long.
  error.networkError = !sawResponse;
  error.transientError = !sawResponse || sawTransientError;
  throw error;
}

/**
 * Queries the user's authenticated Cloudflare Worker `/favicon` edge resolver.
 * The Authorization header is sent strictly to the validated Worker origin and
 * never to third-party icon hosts or target websites.
 *
 * @returns {Promise<{ dataUrl: string, sourceUrl: string, edgeSource: string }>}
 */
export async function fetchWorkerFaviconDataUrl(
  workerUrl,
  apiCode,
  pageUrl,
  { timeoutMs = FAVICON_FETCH_TIMEOUT_MS, maxBytes = FAVICON_MAX_BYTES, force = false } = {}
) {
  const base = getValidWorkerBase(workerUrl);
  const headers = getSyncHeaders(apiCode);
  if (!base || !headers) {
    throw definitiveError('Worker favicon resolver not configured');
  }
  let domain;
  try {
    const parsed = new URL(pageUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw definitiveError('Unsupported URL scheme');
    }
    domain = parsed.hostname;
  } catch (err) {
    throw err?.definitive ? err : definitiveError('Invalid page URL');
  }
  const cacheUrl = `${base}/favicon?domain=${encodeURIComponent(domain)}`;
  const endpoint = force ? `${cacheUrl}&refresh=1` : cacheUrl;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(endpoint, {
      cache: force ? 'reload' : 'default',
      referrerPolicy: 'no-referrer',
      signal: controller?.signal,
      headers: {
        Authorization: headers.Authorization,
        Accept: 'image/svg+xml,image/avif,image/webp,image/png,image/*,*/*;q=0.8'
      }
    });
    if (!res.ok) {
      const err = new Error(`Worker favicon HTTP ${res.status}`);
      err.status = res.status;
      err.definitive = res.status >= 400 && res.status < 500 && res.status !== 429;
      throw err;
    }
    const contentType = String(res.headers?.get?.('content-type') || '')
      .toLowerCase()
      .split(';')[0]
      .trim();
    if (contentType && !contentType.startsWith('image/')) {
      throw definitiveError(`Unexpected worker favicon content-type: ${contentType}`);
    }
    const blob = await readBlobWithLimit(res, maxBytes);
    if (typeof blob?.size === 'number' && blob.size === 0) {
      throw definitiveError('Empty worker favicon response');
    }
    const dataUrl = await blobToDataUrl(blob);
    if (!dataUrl?.startsWith('data:image/')) {
      // Empty Content-Type makes the payload inconclusive (transient),
      // not a definitive 14d miss.
      if (!contentType) throw new Error('Worker favicon response had no content type');
      throw definitiveError('Invalid worker favicon data URL');
    }
    return {
      dataUrl,
      sourceUrl: cacheUrl,
      edgeSource: res.headers?.get?.('x-favicon-source') || 'worker',
      edgeVersion: Number(res.headers?.get?.('x-favicon-version')) || 0
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

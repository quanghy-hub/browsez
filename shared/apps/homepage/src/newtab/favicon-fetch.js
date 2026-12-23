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

async function readBlobWithLimit(res, maxBytes) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const blob = await res.blob();
    if (typeof blob?.size === 'number' && blob.size > maxBytes) {
      throw new Error('Favicon response too large');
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
      await reader.cancel?.().catch(() => {});
      throw new Error('Favicon response too large');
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
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        cache: force ? 'reload' : 'default',
        signal: controller?.signal,
        headers: {
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
        }
      });
      sawResponse = true;
      if (!res.ok) {
        if (res.status >= 500 || res.status === 429) sawTransientError = true;
        throw new Error(`HTTP ${res.status}`);
      }
      // icon.horse answers 200 with a generated letter tile when the site has
      // no icon (`X-Icon-Fallback: true`); that is a miss, not the site icon.
      if (res.headers?.get?.('x-icon-fallback') === 'true') {
        throw new Error('Icon service returned a generated fallback');
      }
      const contentType = String(res.headers?.get?.('content-type') || '')
        .toLowerCase()
        .split(';')[0]
        .trim();
      if (contentType && !contentType.startsWith('image/')) {
        throw new Error(`Unexpected favicon content-type: ${contentType}`);
      }
      const declaredSize = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw new Error('Favicon response too large');
      }
      const blob = await readBlobWithLimit(res, maxBytes);
      if (typeof blob?.size === 'number' && blob.size === 0) {
        throw new Error('Empty favicon response');
      }
      const dataUrl = await blobToDataUrl(blob);
      if (dataUrl?.startsWith('data:image/') && !isPlaceholderGlobe(dataUrl, url)) {
        return { dataUrl, sourceUrl: url };
      }
    } catch {
      // Try the next candidate.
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

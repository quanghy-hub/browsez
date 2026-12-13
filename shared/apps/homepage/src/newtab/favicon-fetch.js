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
 * does not have a favicon.
 */
function isPlaceholderGlobe(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return false;
  return dataUrl.length < 1200 && dataUrl.includes('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9h');
}

/**
 * Tries each candidate favicon URL in order and resolves with the first
 * successful image data URL along with its source URL.
 *
 * @param {string[]} urls Candidate favicon URLs (http/https).
 * @param {{ timeoutMs?: number, maxBytes?: number }} [options]
 * @returns {Promise<{ dataUrl: string, sourceUrl: string }>}
 */
export const FAVICON_FETCH_TIMEOUT_MS = 8000;
// Icons are displayed at ~64px; anything larger is a page asset, an error
// page, or a misconfigured route — never worth caching as a data URL.
export const FAVICON_MAX_BYTES = 512 * 1024;

export async function fetchFaviconDataUrl(
  urls,
  { timeoutMs = FAVICON_FETCH_TIMEOUT_MS, maxBytes = FAVICON_MAX_BYTES } = {}
) {
  let sawResponse = false;
  for (const url of (urls || []).filter(Boolean)) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer =
      controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, {
        cache: 'force-cache',
        signal: controller?.signal,
        headers: {
          Accept: 'image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
        }
      });
      sawResponse = true;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // icon.horse answers 200 with a generated letter tile when the site has
      // no icon (`X-Icon-Fallback: true`); that is a miss, not the site icon.
      if (res.headers?.get?.('x-icon-fallback') === 'true') {
        throw new Error('Icon service returned a generated fallback');
      }
      const declaredSize = Number(res.headers?.get?.('content-length'));
      if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
        throw new Error('Favicon response too large');
      }
      const blob = await res.blob();
      if (blob?.size > maxBytes) throw new Error('Favicon response too large');
      const dataUrl = await blobToDataUrl(blob);
      if (dataUrl?.startsWith('data:image/') && !isPlaceholderGlobe(dataUrl)) {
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
  throw error;
}

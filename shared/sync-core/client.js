/**
 * Cloudflare Worker Sync API Client
 * Shared between Chrome extensions in chromez
 */

/**
 * Strips zero-width chars and ensures safe ASCII / ISO-8859-1 encoding for HTTP headers.
 * Prevents TypeError: Failed to execute 'fetch' on 'Window': Invalid character in header field.
 *
 * @param {string|unknown} value
 * @returns {string}
 */
export function sanitizeHeaderValue(value) {
  if (!value) return '';
  let cleaned = String(value)
    .replace(/[\u200B-\u200D\uFEFF\u2060\u200E\u200F\u0000-\u001F\u007F-\u009F]/g, '')
    .trim();

  if (/[^\x00-\xFF]/.test(cleaned)) {
    try {
      cleaned = encodeURIComponent(cleaned);
    } catch (_) {
      cleaned = cleaned.replace(/[^\x00-\xFF]/g, '');
    }
  }
  return cleaned;
}

const LOCAL_WORKER_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Normalizes a Cloudflare Worker URL, stripping trailing slashes and enforcing
 * https:// (http:// is allowed only for loopback development hosts).
 * Rejects credentials, query strings, fragments, and non-http(s) schemes.
 *
 * @param {string} workerUrl
 * @returns {string}
 */
export function normalizeWorkerUrl(workerUrl) {
  if (!workerUrl) return '';
  const trimmed = String(workerUrl).trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const hasScheme = /^[a-z][a-z\d+.-]*:/i.test(trimmed);
  if (hasScheme && !/^https?:\/\//i.test(trimmed)) return '';
  const candidate = hasScheme ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return '';
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return '';
  const host = parsed.hostname.toLowerCase();
  if (!host || host.endsWith('.')) return '';
  const isLocal = parsed.protocol === 'http:' && (LOCAL_WORKER_HOSTS.has(host) || host.endsWith('.localhost'));
  if (parsed.protocol !== 'https:' && !isLocal) return '';
  const pathname = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${pathname}`;
}

const SEGMENT_RE = /^[a-z0-9][a-z0-9-]{0,62}$/i;

/**
 * Returns standard REST endpoints for an extension sync app.
 *
 * @param {string} workerUrl
 * @param {string} appId
 * @returns {{ state: string, backup: (slot: string) => string }}
 */
export function getEndpoints(workerUrl, appId) {
  const base = normalizeWorkerUrl(workerUrl);
  const safeAppId = typeof appId === 'string' && SEGMENT_RE.test(appId) ? encodeURIComponent(appId) : '';
  return {
    state: base && safeAppId ? `${base}/sync/${safeAppId}/state` : '',
    backup: (slot) =>
      base && safeAppId && typeof slot === 'string' && SEGMENT_RE.test(slot)
        ? `${base}/sync/${safeAppId}/backup/${encodeURIComponent(slot)}`
        : '',
  };
}

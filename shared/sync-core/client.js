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
    .replace(/[\u200B-\u200D\uFEFF\u2060\u200E\u200F\u0000-\u001F\u007F]/g, '')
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

/**
 * Normalizes a Cloudflare Worker URL, stripping trailing slashes and ensuring protocol.
 *
 * @param {string} workerUrl
 * @returns {string}
 */
export function normalizeWorkerUrl(workerUrl) {
  if (!workerUrl) return '';
  const trimmed = String(workerUrl).trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

/**
 * Returns standard REST endpoints for an extension sync app.
 *
 * @param {string} workerUrl
 * @param {string} appId
 * @returns {{ state: string, backup: (slot: string) => string }}
 */
export function getEndpoints(workerUrl, appId) {
  const base = normalizeWorkerUrl(workerUrl);
  return {
    state: base ? `${base}/sync/${appId}/state` : '',
    backup: (slot) => (base ? `${base}/sync/${appId}/backup/${slot}` : ''),
  };
}

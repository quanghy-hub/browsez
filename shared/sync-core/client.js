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
    .replace(/[\u200B-\u200D\uFEFF\u2060\u200E\u200F]/g, '')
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

/**
 * Fetches the remote state from Cloudflare Worker.
 *
 * @param {object} options
 * @param {string} options.workerUrl
 * @param {string} options.appId
 * @param {string} options.apiCode
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<any>}
 */
export async function fetchRemoteState({ workerUrl, appId, apiCode, fetchImpl = globalThis.fetch }) {
  const token = sanitizeHeaderValue(apiCode);
  const endpoints = getEndpoints(workerUrl, appId);
  if (!endpoints.state) {
    throw new Error('Invalid worker URL');
  }

  const res = await fetchImpl(endpoints.state, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });

  if (res.status === 404) {
    return null;
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${res.statusText || 'Fetch failed'} ${errText}`);
  }

  return res.json();
}

/**
 * Pushes updated state to Cloudflare Worker with optimistic revisioning.
 *
 * @param {object} options
 * @param {string} options.workerUrl
 * @param {string} options.appId
 * @param {string} options.apiCode
 * @param {any} options.payload
 * @param {number} [options.revision]
 * @param {typeof fetch} [options.fetchImpl]
 * @returns {Promise<any>}
 */
export async function pushRemoteState({
  workerUrl,
  appId,
  apiCode,
  payload,
  revision,
  fetchImpl = globalThis.fetch,
}) {
  const token = sanitizeHeaderValue(apiCode);
  const endpoints = getEndpoints(workerUrl, appId);
  if (!endpoints.state) {
    throw new Error('Invalid worker URL');
  }

  const body = {
    payload,
    revision,
    updated_at: Date.now(),
  };

  const res = await fetchImpl(endpoints.state, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const err = new Error(`HTTP ${res.status}: ${res.statusText || 'Push failed'} ${errText}`);
    err.status = res.status;
    throw err;
  }

  return res.json();
}

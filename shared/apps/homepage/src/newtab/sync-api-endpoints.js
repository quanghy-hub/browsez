import { sanitizeHeaderValue, normalizeWorkerUrl } from '../shared/sync-core/client.js';

export const SYNC_APP_ID = 'homepage';
export const BACKUP_SLOTS = ['a', 'b'];

/**
 * Strict Worker URL validation (mirrors isValidWorkerUrl in cloudflare-sync.js):
 * https only (http allowed solely for localhost / 127.0.0.1 wrangler dev),
 * a real dotted host, and no credentials, query string, or fragment — so an
 * API code is never sent to a downgraded or look-alike endpoint.
 * Returns the normalized base (origin + path, no trailing slash) or ''.
 */
export function getValidWorkerBase(workerUrl) {
  if (typeof workerUrl !== 'string' || !workerUrl.trim()) return '';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F\s]/.test(workerUrl.trim())) return '';
  const normalized = normalizeWorkerUrl(workerUrl);
  if (!normalized) return '';
  try {
    const url = new URL(normalized);
    if (url.username || url.password || url.search || url.hash) return '';
    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol === 'http:') {
      if (!isLocal) return '';
    } else if (url.protocol !== 'https:') {
      return '';
    }
    const validHost =
      isLocal || /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(url.hostname);
    if (!validHost) return '';
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return '';
  }
}

export function isValidWorkerUrlValue(workerUrl) {
  return Boolean(getValidWorkerBase(workerUrl));
}

export function getStateEndpoint(workerUrl) {
  const base = getValidWorkerBase(workerUrl);
  return base ? `${base}/sync/${SYNC_APP_ID}/state` : '';
}

export function getBackupEndpoint(workerUrl, slot) {
  const base = getValidWorkerBase(workerUrl);
  return base ? `${base}/sync/${SYNC_APP_ID}/backup/${slot}` : '';
}

export function getSyncHeaders(apiCode) {
  const token = sanitizeHeaderValue(apiCode);
  if (!token) return null;
  return {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json'
  };
}

export function buildConfiguredSync(workerUrl, apiCode) {
  if (!workerUrl) throw new Error('Please enter Worker URL first');
  const base = getValidWorkerBase(workerUrl);
  if (!base) throw new Error('Invalid Worker URL');
  const headers = getSyncHeaders(apiCode);
  if (!headers) throw new Error('Please enter API code first');
  const endpoint = `${base}/sync/${SYNC_APP_ID}/state`;

  return { endpoint, headers };
}

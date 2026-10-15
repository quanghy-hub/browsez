/**
 * Cloudflare Worker Sync API Client (Global / Classic Script version)
 * Designed for Service Workers using importScripts() or classic script tags.
 */
(function (root) {
  function sanitizeHeaderValue(value) {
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

  function normalizeWorkerUrl(workerUrl) {
    if (!workerUrl) return '';
    const trimmed = String(workerUrl).trim().replace(/\/+$/, '');
    if (!trimmed) return '';
    if (/^https?:\/\//i.test(trimmed)) {
      return trimmed;
    }
    return 'https://' + trimmed;
  }

  function getEndpoints(workerUrl, appId) {
    const base = normalizeWorkerUrl(workerUrl);
    return {
      state: base ? base + '/sync/' + appId + '/state' : '',
      backup: function (slot) {
        return base ? base + '/sync/' + appId + '/backup/' + slot : '';
      }
    };
  }

  const SyncCore = {
    sanitizeHeaderValue: sanitizeHeaderValue,
    normalizeWorkerUrl: normalizeWorkerUrl,
    getEndpoints: getEndpoints
  };

  root.BrowsezSyncCore = SyncCore;
  // Also expose helpers globally for seamless backward compatibility
  if (typeof root.sanitizeHeaderValue === 'undefined') {
    root.sanitizeHeaderValue = sanitizeHeaderValue;
  }
  if (typeof root.normalizeWorkerUrl === 'undefined') {
    root.normalizeWorkerUrl = normalizeWorkerUrl;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);

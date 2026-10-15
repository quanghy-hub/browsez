/**
 * @browsez/url-kit (Global IIFE build)
 * Exposes globalThis.BrowsezUrl
 */
(() => {
  function normalizeUrl(value) {
    if (!value || typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (!trimmed) return '';
    try {
      return new URL(trimmed).href;
    } catch {
      return '';
    }
  }

  function normalizeHost(value) {
    if (typeof value !== 'string') return '';
    let host = value.trim().toLowerCase();
    if (!host) return '';
    host = host
      .replace(/^https?:\/\//, '')
      .replace(/^(\*\.)+/, '')
      .replace(/[/?#].*$/, '')
      .replace(/:\d+$/, '');
    host = host.replace(/^\.+|\.+$/g, '').replace(/\.+/g, '.');
    if (host.startsWith('www.') && host.split('.').length > 2) {
      host = host.slice(4);
    }
    if (!host || !host.includes('.') || !/^[a-z0-9.-]+$/.test(host)) {
      return '';
    }
    return host;
  }

  function normalizeExcludedHosts(value) {
    const list = Array.isArray(value) ? value : [];
    return [...new Set(list.map(normalizeHost).filter(Boolean))];
  }

  function isHttpUrl(url) {
    if (!url || typeof url !== 'string') return false;
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  function isUsableTabUrl(url) {
    if (!url || typeof url !== 'string') return false;
    try {
      const parsed = new URL(url);
      return ['http:', 'https:', 'file:'].includes(parsed.protocol);
    } catch {
      return false;
    }
  }

  function permissionOriginsForHost(host) {
    if (!host || typeof host !== 'string') return [];
    const cleanHost = host.trim().replace(/^(\*\.)+/, '');
    if (!cleanHost) return [];
    return [`http://${cleanHost}/*`, `https://${cleanHost}/*`];
  }

  function autoTitle(url) {
    try {
      const parsed = new URL(url);
      const parts = parsed.hostname.replace(/^(www\.|m\.)/, '').split('.');
      const name = parts.length > 1 ? parts[parts.length - 2] : parts[0];
      return name ? name.charAt(0).toUpperCase() + name.slice(1) : 'Link';
    } catch {
      return 'Link';
    }
  }

  globalThis.BrowsezUrl = {
    normalizeUrl,
    normalizeHost,
    normalizeExcludedHosts,
    isHttpUrl,
    isUsableTabUrl,
    permissionOriginsForHost,
    autoTitle
  };
})();

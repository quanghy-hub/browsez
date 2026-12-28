/**
 * @browsez/url-kit
 * URL normalization, validation, and host utilities shared across extensions.
 */

/**
 * Normalizes a URL string by trimming and parsing with new URL.
 * Returns empty string if invalid.
 *
 * @param {string|unknown} value
 * @returns {string}
 */
export function normalizeUrl(value) {
  if (!value || typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed) return '';
  try {
    return new URL(trimmed).href;
  } catch {
    return '';
  }
}

/**
 * Normalizes a hostname string (strips protocol, port, wildcards, paths, and www. if > 2 segments).
 * Returns empty string if invalid or has no dot.
 *
 * @param {string|unknown} value
 * @returns {string}
 */
export function normalizeHost(value) {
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

/**
 * Normalizes and deduplicates a list of excluded hostnames.
 *
 * @param {string[]|unknown} value
 * @returns {string[]}
 */
export function normalizeExcludedHosts(value) {
  const list = Array.isArray(value) ? value : [];
  return [...new Set(list.map(normalizeHost).filter(Boolean))];
}

/**
 * Validates whether a URL uses http: or https: protocol.
 *
 * @param {string|unknown} url
 * @returns {boolean}
 */
export function isHttpUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Validates whether a URL is usable for tab operations (http:, https:, file:).
 *
 * @param {string|unknown} url
 * @returns {boolean}
 */
export function isUsableTabUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return ['http:', 'https:', 'file:'].includes(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Generates permission origin match patterns for a given hostname.
 *
 * @param {string|unknown} host
 * @returns {string[]}
 */
export function permissionOriginsForHost(host) {
  if (!host || typeof host !== 'string') return [];
  const cleanHost = host.trim().toLowerCase().replace(/^(\*\.)+/, '').replace(/\.+$/, '');
  if (
    !cleanHost ||
    !cleanHost.includes('.') ||
    cleanHost.includes('*') ||
    !/^[a-z0-9.-]+$/.test(cleanHost)
  ) {
    return [];
  }
  return [`http://${cleanHost}/*`, `https://${cleanHost}/*`];
}

/**
 * Generates a human-friendly title from a URL hostname.
 *
 * @param {string|unknown} url
 * @returns {string}
 */
export function autoTitle(url) {
  try {
    const parsed = new URL(url);
    const parts = parsed.hostname.replace(/^(www\.|m\.)/, '').split('.');
    const name = parts.length > 1 ? parts[parts.length - 2] : parts[0];
    return name ? name.charAt(0).toUpperCase() + name.slice(1) : 'Link';
  } catch {
    return 'Link';
  }
}

/**
 * @browsez/foundation-kit
 * Essential foundation utilities shared across Chrome and Firefox extensions.
 */

/**
 * Creates a deep copy of a serializable object.
 * Uses structuredClone when available with JSON fallback.
 *
 * @template T
 * @param {T} value
 * @returns {T}
 */
export function deepClone(value) {
  if (value === undefined || value === null) return value;
  if (typeof structuredClone === 'function') {
    try {
      return structuredClone(value);
    } catch (_) {
      // Fallback for non-cloneable objects
    }
  }
  return JSON.parse(JSON.stringify(value));
}

/**
 * Clamps a numeric value between min and max with fallback.
 *
 * @param {number|string|unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clampNumber(value, fallback, min, max) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/**
 * Creates a debounced function that delays invoking fn until delay ms have elapsed.
 *
 * @template {(...args: any[]) => any} T
 * @param {T} fn
 * @param {number} [delay=300]
 * @returns {T & { cancel: () => void }}
 */
export function debounce(fn, delay = 300) {
  let timer = null;
  const debounced = function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn.apply(this, args);
    }, delay);
  };
  debounced.cancel = () => {
    clearTimeout(timer);
    timer = null;
  };
  return /** @type {any} */ (debounced);
}

/**
 * Creates a throttled function that only invokes fn at most once per limit ms.
 *
 * @template {(...args: any[]) => any} T
 * @param {T} fn
 * @param {number} [limit=300]
 * @returns {T}
 */
export function throttle(fn, limit = 300) {
  let inThrottle = false;
  let lastFn = null;
  return /** @type {any} */ (function (...args) {
    if (!inThrottle) {
      fn.apply(this, args);
      inThrottle = true;
      setTimeout(() => {
        inThrottle = false;
        if (lastFn) {
          lastFn();
          lastFn = null;
        }
      }, limit);
    } else {
      lastFn = () => fn.apply(this, args);
    }
  });
}

/**
 * Sends a message via chrome.runtime.sendMessage with normalized Promise return.
 *
 * @param {string|object} typeOrMessage
 * @param {object} [payload={}]
 * @param {object} [options={}]
 * @param {boolean} [options.alwaysResolve=false]
 * @param {boolean} [options.unwrapResult=false]
 * @param {object} [options.extApi] Defaults to globalThis.browser || globalThis.chrome
 * @returns {Promise<any>}
 */
export function sendRuntimeMessage(typeOrMessage, payload = {}, options = {}) {
  const extApi = options.extApi || globalThis.browser || globalThis.chrome;
  const { alwaysResolve = false, unwrapResult = false } = options;

  let message = {};
  if (typeof typeOrMessage === 'string') {
    const extra = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    message = { ...extra, type: typeOrMessage, payload };
  } else if (typeof typeOrMessage === 'object' && typeOrMessage !== null) {
    const extra = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
    message = { ...extra, ...typeOrMessage };
  }

  return new Promise((resolve, reject) => {
    if (!extApi?.runtime?.sendMessage) {
      const err = new Error('WebExtension runtime.sendMessage is unavailable');
      return alwaysResolve ? resolve({ ok: false, error: err.message }) : reject(err);
    }

    try {
      extApi.runtime.sendMessage(message, (response) => {
        const lastError = extApi.runtime.lastError;
        if (lastError) {
          return alwaysResolve
            ? resolve({ ok: false, error: lastError.message })
            : reject(new Error(lastError.message));
        }

        if (response?.ok === false && !alwaysResolve) {
          return reject(new Error(response.error || 'Runtime messaging error'));
        }

        if (unwrapResult && response?.ok !== false) {
          resolve(response?.result ?? response?.data ?? response);
        } else {
          resolve(response || (alwaysResolve ? { ok: false, error: 'No response' } : null));
        }
      });
    } catch (err) {
      if (alwaysResolve) {
        resolve({ ok: false, error: err?.message || String(err) });
      } else {
        reject(err);
      }
    }
  });
}

/**
 * Copies a string to clipboard with fallback to document.execCommand.
 *
 * @param {string} text
 * @returns {Promise<boolean>}
 */
export async function copyText(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return true;
    } catch (_) {}
  }

  if (typeof document !== 'undefined' && document.body) {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      textarea.style.pointerEvents = 'none';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      const success = document.execCommand('copy');
      textarea.remove();
      return Boolean(success);
    } catch (_) {}
  }
  return false;
}

/**
 * Sanitizes a string for safe filesystem usage.
 *
 * @param {string|unknown} input
 * @returns {string}
 */
export function sanitizeFilename(input) {
  if (typeof input !== 'string') return '';
  let name = input
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F\u202A-\u202E\u2066-\u2069]/g, '')
    .replace(/[<>:"/\\|?*]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!name || name === '.' || name === '..') return '';
  const stem = name.replace(/\.[^.]*$/, '');
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(stem)) {
    name = `_${name}`;
  }
  return name.slice(0, 200).replace(/[. ]+$/g, '');
}

/**
 * Normalizes and cleans a media or webpage title.
 *
 * @param {string|unknown} input
 * @param {number} [maxLength=160]
 * @returns {string}
 */
export function cleanTitle(input, maxLength = 160) {
  if (typeof input !== 'string') return '';
  const cleaned = input
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return maxLength > 0 ? cleaned.slice(0, maxLength) : cleaned;
}

/**
 * Recursively queries DOM nodes matching a selector, traversing open ShadowRoots.
 *
 * @param {string} selector
 * @param {any} [root]
 * @param {number} [maxDepth=10]
 * @returns {Element[]}
 */
export function queryAllDeep(selector, root = (typeof document !== 'undefined' ? document : null), maxDepth = 10) {
  if (!root || typeof selector !== 'string' || typeof root.querySelectorAll !== 'function') return [];
  // One native querySelectorAll per tree scope (document + each shadow root), plus one '*' scan
  // per scope to find shadow hosts. Walking every element made this scale with DOM size.
  // maxDepth bounds shadow-root nesting.
  const results = [];
  const visit = (scope, depth) => {
    try {
      const matches = scope.querySelectorAll(selector);
      for (let i = 0; i < matches.length; i++) results.push(matches[i]);
    } catch (_) {
      return;
    }
    if (depth >= maxDepth) return;
    const all = scope.querySelectorAll('*');
    for (let i = 0; i < all.length; i++) {
      if (all[i].shadowRoot) visit(all[i].shadowRoot, depth + 1);
    }
  };
  visit(root, 0);
  return results;
}

/**
 * Returns the first element matching selector across shadow boundaries.
 *
 * @param {string} selector
 * @param {any} [root]
 * @returns {Element|null}
 */
export function queryDeep(selector, root) {
  return queryAllDeep(selector, root)[0] || null;
}

/**
 * Checks if a DOM element has non-zero visible dimensions and is not hidden.
 *
 * @param {any} node
 * @param {number} [minWidth=0]
 * @param {number} [minHeight=0]
 * @returns {boolean}
 */
export function hasVisibleSize(node, minWidth = 0, minHeight = 0) {
  if (!node || typeof node !== 'object') return false;
  const rect = typeof node.getBoundingClientRect === 'function'
    ? node.getBoundingClientRect()
    : { width: 0, height: 0 };
  const width = Math.max(node.offsetWidth || 0, node.clientWidth || 0, rect.width || 0);
  const height = Math.max(node.offsetHeight || 0, node.clientHeight || 0, rect.height || 0);
  if (width <= minWidth || height <= minHeight) return false;

  if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
    try {
      const style = window.getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
        return false;
      }
    } catch (_) {}
  }
  return true;
}


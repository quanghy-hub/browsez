/**
 * @browsez/foundation-kit (Global IIFE build)
 * Exposes globalThis.BrowsezFoundation
 */
(() => {
  function deepClone(value) {
    if (value === undefined || value === null) return value;
    if (typeof structuredClone === 'function') {
      try {
        return structuredClone(value);
      } catch (_) {}
    }
    return JSON.parse(JSON.stringify(value));
  }

  function clampNumber(value, fallback, min, max) {
    if (value === null || value === undefined || value === '') return fallback;
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  }

  function debounce(fn, delay = 300) {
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
    return debounced;
  }

  function throttle(fn, limit = 300) {
    let inThrottle = false;
    let lastFn = null;
    return function (...args) {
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
    };
  }

  function sendRuntimeMessage(typeOrMessage, payload = {}, options = {}) {
    const extApi = options.extApi || globalThis.browser || globalThis.chrome;
    const { alwaysResolve = false, unwrapResult = false } = options;

    let message = {};
    if (typeof typeOrMessage === 'string') {
      message = { type: typeOrMessage, payload, ...payload };
    } else if (typeof typeOrMessage === 'object' && typeOrMessage !== null) {
      message = { ...typeOrMessage, ...payload };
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

  async function copyText(text) {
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

  function sanitizeFilename(input) {
    if (typeof input !== 'string') return '';
    return input
      .replace(/[<>:"/\\|?*]+/g, '_')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function cleanTitle(input, maxLength = 160) {
    if (typeof input !== 'string') return '';
    const cleaned = input
      .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    return maxLength > 0 ? cleaned.slice(0, maxLength) : cleaned;
  }

  function queryAllDeep(selector, root = (typeof document !== 'undefined' ? document : null), maxDepth = 10) {
    if (!root || typeof selector !== 'string') return [];
    const resultSet = new Set();
    const visited = new Set();

    function visit(node, depth) {
      if (!node || depth > maxDepth || visited.has(node)) return;
      visited.add(node);

      if (typeof node.querySelectorAll === 'function') {
        try {
          const matches = node.querySelectorAll(selector);
          for (let i = 0; i < matches.length; i++) {
            resultSet.add(matches[i]);
          }
        } catch (_) {}
      }

      const isDoc = typeof Document !== 'undefined' && node instanceof Document;
      const isShadow = typeof ShadowRoot !== 'undefined' && node instanceof ShadowRoot;

      const children = isDoc
        ? (node.documentElement ? [node.documentElement] : [])
        : isShadow
          ? Array.from(node.children || [])
          : Array.from(node.children || []);

      for (const child of children) {
        if (!child) continue;
        if (child.shadowRoot) {
          visit(child.shadowRoot, depth + 1);
        }
        visit(child, depth + 1);
      }
    }

    visit(root, 0);
    return Array.from(resultSet);
  }

  function queryDeep(selector, root) {
    return queryAllDeep(selector, root)[0] || null;
  }

  function hasVisibleSize(node, minWidth = 0, minHeight = 0) {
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

  globalThis.BrowsezFoundation = {
    deepClone,
    clampNumber,
    debounce,
    throttle,
    sendRuntimeMessage,
    copyText,
    sanitizeFilename,
    cleanTitle,
    queryAllDeep,
    queryDeep,
    hasVisibleSize
  };
})();

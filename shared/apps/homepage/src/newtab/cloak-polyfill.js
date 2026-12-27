/**
 * Polyfill for mobile Chromium forks that inject CloakJavaScriptBridge
 * (Cốc Cốc, Quetta, Kiwi và các fork khác).
 *
 * Quetta/Cốc Cốc trên Android inject `window.CloakJavaScriptBridge` vào mọi
 * trang. Ở một số bản object tồn tại nhưng `setMediaContentSettingsAllowed`
 * bị thiếu. Script của browser tự gọi:
 *   window?.CloakJavaScriptBridge?.setMediaContentSettingsAllowed()
 * optional chain trả về `undefined` rồi gọi `undefined()` nên throw
 * "is not a function". Chrome gom lỗi uncaught trên `chrome://newtab/`
 * và hiển thị ở `Tiện ích -> Lỗi` như screenshot `src/newtab/index.html:1`.
 *
 * File này phải load TRƯỚC mọi script khác (và trước content script
 * mà browser inject nếu có thể). Nó:
 *  1. Ensures `window.CloakJavaScriptBridge` always exposes
 *     `setMediaContentSettingsAllowed` as a no-op function.
 *  2. Wraps the bridge in a Proxy so any future missing method also
 *     degrades to a no-op instead of throwing.
 *  3. Intercepts future assignments to `window.CloakJavaScriptBridge` via
 *     a getter/setter, so a late injection by the browser is patched too.
 *  4. Suppresses `error` / `unhandledrejection` events that contain the
 *     bridge name, so the `chrome://extensions` error badge does not appear.
 */
(() => {
  'use strict';

  // Only mobile Chromium forks (Quetta, Cốc Cốc, Kiwi...) inject CloakJavaScriptBridge;
  // skip patching window and attaching global error listeners on desktop and Firefox.
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (!/Android/i.test(ua) && !('CloakJavaScriptBridge' in window)) return;

  const stub = () => {};
  const patchedSet = new WeakSet();
  const proxyByTarget = new WeakMap();
  // Only bridge methods we actually know the browser script calls get a
  // stub. Everything else (including `then`, so the bridge never looks
  // thenable) resolves to its real value / undefined.
  const KNOWN_BRIDGE_METHODS = new Set(['setMediaContentSettingsAllowed']);
  const emptyBridge = new Proxy(
    {},
    {
      get(_target, prop) {
        return KNOWN_BRIDGE_METHODS.has(prop) ? stub : undefined;
      }
    }
  );

  function canAssign(target, prop) {
    const descriptor = Object.getOwnPropertyDescriptor(target, prop);
    if (!descriptor) return true;
    if ('value' in descriptor && !descriptor.writable && !descriptor.configurable) return false;
    return true;
  }

  function ensureBridge(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    // Proxy lookup first: the raw target is also in patchedSet, so checking
    // patchedSet first would return the unbridged object on the second call.
    if (proxyByTarget.has(obj)) return proxyByTarget.get(obj);
    if (patchedSet.has(obj)) return obj;
    try {
      if (typeof obj.setMediaContentSettingsAllowed !== 'function' && canAssign(obj, 'setMediaContentSettingsAllowed')) {
        obj.setMediaContentSettingsAllowed = stub;
      }
    } catch {
      // read-only object, will be handled by Proxy below
    }
    try {
      const proxied = new Proxy(obj, {
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver);
          if (typeof val === 'function') return val.bind(target);
          if (prop in target) return val;
          if (KNOWN_BRIDGE_METHODS.has(prop)) return stub;
          return undefined;
        }
      });
      patchedSet.add(proxied);
      patchedSet.add(obj);
      proxyByTarget.set(obj, proxied);
      return proxied;
    } catch {
      patchedSet.add(obj);
      return obj;
    }
  }

  const CLOAK_BRIDGE_ERROR =
    /CloakJavaScriptBridge[\s\S]*?setMediaContentSettingsAllowed\s*(?:\(\))?\s*is not a function/;

  function isKnownCloakBridgeError(msg) {
    const text = String(msg || '');
    if (CLOAK_BRIDGE_ERROR.test(text)) return true;
    // Other engines phrase the same missing-method failure differently:
    // "undefined is not an object (evaluating '...CloakJavaScriptBridge.
    // setMediaContentSettingsAllowed')", "Cannot read properties of
    // undefined (reading 'setMediaContentSettingsAllowed')", etc.
    const mentionsBridge = text.includes('CloakJavaScriptBridge');
    const mentionsMethod = text.includes('setMediaContentSettingsAllowed');
    const looksLikeMissingAccess =
      /is not a function|not an object|reading\s+['"]|evaluating\s+['"]|cannot read propert/i.test(text);
    return mentionsBridge && mentionsMethod && looksLikeMissingAccess;
  }

  let stored = window.CloakJavaScriptBridge ? ensureBridge(window.CloakJavaScriptBridge) : emptyBridge;

  try {
    Object.defineProperty(window, 'CloakJavaScriptBridge', {
      configurable: true,
      enumerable: true,
      get() {
        return stored;
      },
      set(val) {
        stored = val ? ensureBridge(val) || val : emptyBridge;
      }
    });
  } catch {
    window.CloakJavaScriptBridge = stored;
  }

  window.addEventListener(
    'error',
    (e) => {
      const msg = `${e.message || ''} ${e.error && e.error.message ? e.error.message : ''}`;
      if (isKnownCloakBridgeError(msg)) {
        e.preventDefault();
      }
    },
    true
  );

  window.addEventListener('unhandledrejection', (e) => {
    let msg;
    try {
      msg = String((e.reason && e.reason.message) || e.reason || '');
    } catch {
      msg = '';
    }
    if (isKnownCloakBridgeError(msg)) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
    }
  });

  const patchLater = () => {
    try {
      const bridge = window.CloakJavaScriptBridge;
      if (bridge && typeof bridge.setMediaContentSettingsAllowed !== 'function') {
        bridge.setMediaContentSettingsAllowed = stub;
      }
    } catch {
      // ignore
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', patchLater);
  }
  setTimeout(patchLater, 0);
  setTimeout(patchLater, 100);
})();

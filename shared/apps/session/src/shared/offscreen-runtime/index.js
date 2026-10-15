/**
 * @browsez/offscreen-runtime
 * Lifecycle management for Chrome/Firefox MV3 offscreen documents.
 */

const pendingCreations = new Map();

/**
 * Checks if an offscreen document matching the criteria is currently active.
 *
 * @param {object} [options={}]
 * @param {string} [options.url]
 * @param {object} [options.chromeApi]
 * @returns {Promise<boolean>}
 */
export async function hasOffscreenDocument(options = {}) {
  const { url, chromeApi = globalThis.chrome || globalThis.browser } = options;

  if (chromeApi?.runtime?.getContexts) {
    try {
      const filter = { contextTypes: ['OFFSCREEN_DOCUMENT'] };
      if (url) {
        const fullUrl = chromeApi.runtime.getURL ? chromeApi.runtime.getURL(url) : url;
        filter.documentUrls = [fullUrl];
      }
      const contexts = await chromeApi.runtime.getContexts(filter);
      return Array.isArray(contexts) && contexts.length > 0;
    } catch (_) {
      // Fallback
    }
  }

  if (typeof globalThis.clients?.matchAll === 'function') {
    try {
      const clients = await globalThis.clients.matchAll({ includeUncontrolled: true });
      return clients.some((client) => (url ? client.url.includes(url) : client.url.includes('offscreen')));
    } catch (_) {}
  }

  return false;
}

/**
 * Ensures an offscreen document exists, preventing duplicate creation races.
 *
 * @param {object} options
 * @param {string} options.url
 * @param {string[]} [options.reasons=['WORKERS']]
 * @param {string} [options.justification='Background worker task']
 * @param {object} [options.chromeApi]
 * @returns {Promise<void>}
 */
export async function ensureOffscreenDocument(options) {
  if (!options?.url) throw new Error('ensureOffscreenDocument requires a "url" option');
  const {
    url,
    reasons = ['WORKERS'],
    justification = 'Background offscreen document task',
    chromeApi = globalThis.chrome || globalThis.browser
  } = options;

  if (!chromeApi?.offscreen?.createDocument) {
    // Offscreen API unavailable (e.g. mobile Kiwi or Firefox without offscreen support)
    return;
  }

  if (await hasOffscreenDocument({ url, chromeApi })) {
    return;
  }

  if (!pendingCreations.has(url)) {
    const creationPromise = chromeApi.offscreen
      .createDocument({
        url,
        reasons,
        justification
      })
      .catch((error) => {
        if (!String(error?.message || '').includes('already exists')) {
          throw error;
        }
      })
      .finally(() => {
        pendingCreations.delete(url);
      });

    pendingCreations.set(url, creationPromise);
  }

  await pendingCreations.get(url);
}

/**
 * Safely closes any active offscreen document.
 *
 * @param {object} [options={}]
 * @param {object} [options.chromeApi]
 * @returns {Promise<boolean>}
 */
export async function closeOffscreenDocument(options = {}) {
  const { chromeApi = globalThis.chrome || globalThis.browser } = options;
  if (!chromeApi?.offscreen?.closeDocument) return false;

  try {
    await chromeApi.offscreen.closeDocument();
    return true;
  } catch {
    // Already closed or closing; nothing to do.
    return false;
  }
}

/**
 * Creates an idle closer manager for self-terminating offscreen documents.
 *
 * @param {object} config
 * @param {() => Promise<void>|void} config.onIdleClose
 * @param {number} [config.timeoutMs=60000]
 * @param {() => boolean} [config.hasActiveWork]
 * @returns {{ schedule: () => void, cancel: () => void, reset: () => void, isScheduled: () => boolean }}
 */
export function createIdleCloser(config) {
  const { onIdleClose, timeoutMs = 60000, hasActiveWork = () => false } = config;
  let timer = null;

  function schedule() {
    if (hasActiveWork()) return;
    if (typeof setTimeout !== 'function') return;

    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      if (hasActiveWork()) return;
      try {
        await onIdleClose();
      } catch (_) {}
    }, timeoutMs);
  }

  function cancel() {
    if (timer && typeof clearTimeout === 'function') {
      clearTimeout(timer);
    }
    timer = null;
  }

  function reset() {
    cancel();
    schedule();
  }

  function isScheduled() {
    return timer !== null;
  }

  return {
    schedule,
    cancel,
    reset,
    isScheduled
  };
}

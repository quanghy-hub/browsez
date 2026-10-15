/**
 * @browsez/offscreen-runtime (Global IIFE build)
 * Exposes globalThis.BrowsezOffscreen
 */
(() => {
  const pendingCreations = new Map();

  async function hasOffscreenDocument(options = {}) {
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
      } catch (_) {}
    }

    if (typeof globalThis.clients?.matchAll === 'function') {
      try {
        const clients = await globalThis.clients.matchAll({ includeUncontrolled: true });
        return clients.some((client) => (url ? client.url.includes(url) : client.url.includes('offscreen')));
      } catch (_) {}
    }

    return false;
  }

  async function ensureOffscreenDocument(options) {
    if (!options?.url) throw new Error('ensureOffscreenDocument requires a "url" option');
    const {
      url,
      reasons = ['WORKERS'],
      justification = 'Background offscreen document task',
      chromeApi = globalThis.chrome || globalThis.browser
    } = options;

    if (!chromeApi?.offscreen?.createDocument) {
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

  async function closeOffscreenDocument(options = {}) {
    const { chromeApi = globalThis.chrome || globalThis.browser } = options;
    if (!chromeApi?.offscreen?.closeDocument) return false;

    try {
      await chromeApi.offscreen.closeDocument();
      return true;
    } catch {
      return false;
    }
  }

  function createIdleCloser(config) {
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

  globalThis.BrowsezOffscreen = {
    hasOffscreenDocument,
    ensureOffscreenDocument,
    closeOffscreenDocument,
    createIdleCloser
  };
})();

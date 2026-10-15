/**
 * Mock Chrome & Browser Extension API Environment
 * Full mock suite for testing extension service workers and content scripts.
 */

import { createMockStorage } from './mock-storage.js';

export function createMockChrome(options = {}) {
  const localStorage = createMockStorage(options.initialStorage?.local || {});
  const sessionStorage = createMockStorage(options.initialStorage?.session || {});
  const messageListeners = new Set();
  const tabsStore = new Map([
    [1, { id: 1, url: 'https://example.com/page', active: true, title: 'Example Page' }]
  ]);
  const cookiesStore = new Map();

  const mock = {
    runtime: {
      id: options.extensionId || 'mock-extension-id@browsez.dev',
      lastError: null,
      getURL: (filePath) => `chrome-extension://${options.extensionId || 'mock-id'}/${String(filePath).replace(/^\//, '')}`,
      sendMessage: (message, callback) => {
        let responseSent = false;
        let responseData = undefined;

        const sendResponse = (res) => {
          responseSent = true;
          responseData = res;
          if (typeof callback === 'function') callback(res);
        };

        for (const listener of messageListeners) {
          const syncRes = listener(message, { tab: { id: 1 } }, sendResponse);
          if (syncRes !== undefined && !responseSent) {
            sendResponse(syncRes);
          }
        }
        return Promise.resolve(responseData);
      },
      onMessage: {
        addListener: (fn) => messageListeners.add(fn),
        removeListener: (fn) => messageListeners.delete(fn),
        hasListener: (fn) => messageListeners.has(fn)
      }
    },
    storage: {
      local: localStorage,
      session: sessionStorage,
      onChanged: {
        addListener: (fn) => {
          localStorage.onChanged.addListener(fn);
          sessionStorage.onChanged.addListener(fn);
        },
        removeListener: (fn) => {
          localStorage.onChanged.removeListener(fn);
          sessionStorage.onChanged.removeListener(fn);
        }
      }
    },
    tabs: {
      query: async (queryInfo = {}) => {
        let tabs = Array.from(tabsStore.values());
        if (queryInfo.active !== undefined) {
          tabs = tabs.filter((t) => t.active === queryInfo.active);
        }
        if (queryInfo.url) {
          tabs = tabs.filter((t) => t.url.includes(queryInfo.url));
        }
        return structuredClone(tabs);
      },
      create: async (createProperties) => {
        const id = Math.max(0, ...tabsStore.keys()) + 1;
        const newTab = { id, ...createProperties, active: true };
        tabsStore.set(id, newTab);
        return structuredClone(newTab);
      },
      remove: async (tabIds) => {
        const list = Array.isArray(tabIds) ? tabIds : [tabIds];
        list.forEach((id) => tabsStore.delete(id));
      }
    },
    cookies: {
      get: async ({ url, name }) => {
        const key = `${url}::${name}`;
        return cookiesStore.get(key) || null;
      },
      set: async (details) => {
        const key = `${details.url}::${details.name}`;
        cookiesStore.set(key, details);
        return details;
      },
      remove: async ({ url, name }) => {
        const key = `${url}::${name}`;
        cookiesStore.delete(key);
        return { url, name };
      }
    },
    action: {
      setTitle: async () => {},
      setIcon: async () => {},
      setBadgeText: async () => {},
      setBadgeBackgroundColor: async () => {}
    }
  };

  return mock;
}

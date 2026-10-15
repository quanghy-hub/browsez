/**
 * @browsez/storage-kit
 * Promisified WebExtension storage with fallback in-memory store and reactive update helpers.
 */

/**
 * Creates an isolated storage controller.
 *
 * @param {object} [options={}]
 * @param {'local'|'sync'|'session'} [options.area='local']
 * @param {boolean} [options.fallbackStore=true]
 * @param {object} [options.extApi] Defaults to globalThis.browser || globalThis.chrome
 * @returns {object} Storage controller
 */
export function createStorage(options = {}) {
  const { area = 'local', fallbackStore = true } = options;
  const extApi = options.extApi || globalThis.browser || globalThis.chrome;
  let memoryMap = {};

  const hasStorageApi = () => Boolean(extApi?.storage?.[area]);

  const getLocal = (keys, fallbackDefaults = {}) =>
    new Promise((resolve, reject) => {
      if (!hasStorageApi()) {
        if (!fallbackStore) {
          return reject(new Error(`Storage area ${area} is unavailable and fallbackStore is false`));
        }
        const keyList = Array.isArray(keys) ? keys : (typeof keys === 'string' ? [keys] : Object.keys(fallbackDefaults));
        const out = {};
        for (const k of keyList) {
          out[k] = Object.prototype.hasOwnProperty.call(memoryMap, k)
            ? memoryMap[k]
            : fallbackDefaults[k];
        }
        return resolve(out);
      }

      try {
        extApi.storage[area].get(keys, (res) => {
          const lastError = extApi.runtime?.lastError;
          if (lastError) return reject(new Error(lastError.message));
          const result = res || {};
          if (fallbackDefaults && typeof fallbackDefaults === 'object') {
            for (const [k, v] of Object.entries(fallbackDefaults)) {
              if (result[k] === undefined) {
                result[k] = v;
              }
            }
          }
          resolve(result);
        });
      } catch (err) {
        if (fallbackStore) {
          resolve({ ...fallbackDefaults, ...memoryMap });
        } else {
          reject(err);
        }
      }
    });

  const setLocal = (payload) =>
    new Promise((resolve, reject) => {
      if (!payload || typeof payload !== 'object') {
        return resolve();
      }

      if (!hasStorageApi()) {
        if (!fallbackStore) {
          return reject(new Error(`Storage area ${area} is unavailable`));
        }
        memoryMap = { ...memoryMap, ...payload };
        return resolve();
      }

      try {
        extApi.storage[area].set(payload, () => {
          const lastError = extApi.runtime?.lastError;
          if (lastError) return reject(new Error(lastError.message));
          resolve();
        });
      } catch (err) {
        if (fallbackStore) {
          memoryMap = { ...memoryMap, ...payload };
          resolve();
        } else {
          reject(err);
        }
      }
    });

  const removeLocal = (keys) =>
    new Promise((resolve, reject) => {
      const keyList = Array.isArray(keys) ? keys : [keys];
      if (!hasStorageApi()) {
        if (!fallbackStore) {
          return reject(new Error(`Storage area ${area} is unavailable`));
        }
        for (const k of keyList) {
          delete memoryMap[k];
        }
        return resolve();
      }

      try {
        extApi.storage[area].remove(keyList, () => {
          const lastError = extApi.runtime?.lastError;
          if (lastError) return reject(new Error(lastError.message));
          resolve();
        });
      } catch (err) {
        if (fallbackStore) {
          for (const k of keyList) delete memoryMap[k];
          resolve();
        } else {
          reject(err);
        }
      }
    });

  const updateConfig = async (key, updater, defaultConfig = {}) => {
    const data = await getLocal([key], { [key]: defaultConfig });
    const current = data[key] ?? defaultConfig;
    const next = typeof updater === 'function' ? await updater(current) : updater;
    await setLocal({ [key]: next });
    return next;
  };

  const getMemoryState = () => ({ ...memoryMap });
  const resetMemory = () => { memoryMap = {}; };

  return {
    getLocal,
    setLocal,
    removeLocal,
    updateConfig,
    getMemoryState,
    resetMemory,
    hasStorageApi
  };
}

// Default singleton instance using 'local' storage area
const defaultStorage = createStorage({ area: 'local' });
export const { getLocal, setLocal, removeLocal, updateConfig } = defaultStorage;

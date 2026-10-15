/**
 * Universal Mock for chrome.storage.local & chrome.storage.session
 * Supports both modern Promise API and legacy Callback API.
 */

export function createMockStorage(initialData = {}) {
  const store = structuredClone(initialData);
  const listeners = new Set();

  function notifyChange(changes, areaName = 'local') {
    for (const listener of listeners) {
      try {
        listener(changes, areaName);
      } catch (err) {
        console.error('Error in storage.onChanged listener:', err);
      }
    }
  }

  function get(keys, callback) {
    let result = {};
    if (keys === null || keys === undefined) {
      result = structuredClone(store);
    } else if (typeof keys === 'string') {
      if (store[keys] !== undefined) {
        result[keys] = structuredClone(store[keys]);
      }
    } else if (Array.isArray(keys)) {
      for (const k of keys) {
        if (store[k] !== undefined) {
          result[k] = structuredClone(store[k]);
        }
      }
    } else if (typeof keys === 'object') {
      result = structuredClone(keys);
      for (const k of Object.keys(keys)) {
        if (store[k] !== undefined) {
          result[k] = structuredClone(store[k]);
        }
      }
    }

    if (typeof callback === 'function') {
      callback(result);
    }
    return Promise.resolve(result);
  }

  function set(items, callback) {
    if (!items || typeof items !== 'object') {
      if (typeof callback === 'function') callback();
      return Promise.resolve();
    }

    const changes = {};
    for (const [key, newValue] of Object.entries(items)) {
      const oldValue = store[key];
      store[key] = structuredClone(newValue);
      changes[key] = { oldValue, newValue: store[key] };
    }

    notifyChange(changes);

    if (typeof callback === 'function') {
      callback();
    }
    return Promise.resolve();
  }

  function remove(keys, callback) {
    const list = Array.isArray(keys) ? keys : [keys];
    const changes = {};
    for (const k of list) {
      if (store[k] !== undefined) {
        const oldValue = store[k];
        delete store[k];
        changes[k] = { oldValue, newValue: undefined };
      }
    }

    if (Object.keys(changes).length > 0) {
      notifyChange(changes);
    }

    if (typeof callback === 'function') {
      callback();
    }
    return Promise.resolve();
  }

  function clear(callback) {
    const changes = {};
    for (const k of Object.keys(store)) {
      changes[k] = { oldValue: store[k], newValue: undefined };
      delete store[k];
    }

    if (Object.keys(changes).length > 0) {
      notifyChange(changes);
    }

    if (typeof callback === 'function') {
      callback();
    }
    return Promise.resolve();
  }

  return {
    _raw: store,
    get,
    set,
    remove,
    clear,
    onChanged: {
      addListener: (fn) => listeners.add(fn),
      removeListener: (fn) => listeners.delete(fn),
      hasListener: (fn) => listeners.has(fn)
    }
  };
}

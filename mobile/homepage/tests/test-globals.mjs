/**
 * Replaces a global for the duration of one test and restores it in an
 * `after` hook, so a failing assertion can never leak a mock into the next test.
 */
export function mockGlobal(t, name, value) {
  const hadOwn = Object.prototype.hasOwnProperty.call(globalThis, name);
  const original = globalThis[name];
  globalThis[name] = value;
  t.after(() => {
    if (hadOwn) globalThis[name] = original;
    else delete globalThis[name];
  });
  return value;
}

/** In-memory chrome.storage.local with call recording. */
export function mockChromeStorage(t, initial = {}) {
  const backing = { ...initial };
  const setCalls = [];
  const removeCalls = [];
  const listeners = [];
  mockGlobal(t, 'chrome', {
    runtime: {},
    storage: {
      onChanged: { addListener: (fn) => listeners.push(fn) },
      local: {
        get(keys, cb) {
          const result = {};
          if (keys === null) Object.assign(result, backing);
          else {
            (Array.isArray(keys) ? keys : [keys]).forEach((key) => {
              if (key in backing) result[key] = backing[key];
            });
          }
          const promise = Promise.resolve(result);
          if (cb) setTimeout(() => cb(result), 0);
          return promise;
        },
        set(obj, cb) {
          setCalls.push(obj);
          Object.assign(backing, obj);
          if (cb) setTimeout(cb, 0);
        },
        remove(keys, cb) {
          const list = Array.isArray(keys) ? keys : [keys];
          removeCalls.push(list);
          list.forEach((key) => delete backing[key]);
          if (cb) setTimeout(cb, 0);
        }
      }
    }
  });
  return { backing, setCalls, removeCalls, listeners };
}

export const tick = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));

/** Snapshots the given globals now and restores them after the test, pass or fail. */
export function restoreGlobalsAfter(t, names) {
  names.forEach((name) => {
    const hadOwn = Object.prototype.hasOwnProperty.call(globalThis, name);
    const original = globalThis[name];
    t.after(() => {
      if (hadOwn) globalThis[name] = original;
      else delete globalThis[name];
    });
  });
}

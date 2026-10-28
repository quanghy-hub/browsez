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

/**
 * Imports a module of the shared sync Worker (`shared/worker/src`). Tests also run
 * from the built copy in `dist/<platform>/homepage`, so the repo root is found by
 * walking up instead of using a fixed relative path.
 */
export async function importWorker(file) {
  const { existsSync } = await import('node:fs');
  const { dirname, join } = await import('node:path');
  const { fileURLToPath, pathToFileURL } = await import('node:url');
  let dir = dirname(fileURLToPath(import.meta.url));
  while (dir !== dirname(dir)) {
    const candidate = join(dir, 'shared', 'worker', 'src', file);
    if (existsSync(candidate)) return import(pathToFileURL(candidate).href);
    dir = dirname(dir);
  }
  throw new Error(`shared/worker/src/${file} not found above ${fileURLToPath(import.meta.url)}`);
}

// Web storage is read and written from the isolated world: it sees the same
// localStorage and sessionStorage as the page, but page scripts cannot patch
// the Storage methods it calls.
async function getWebStorageSnapshot(tabId) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "ISOLATED",
    func: snapshotWebStorage,
  });
  return result?.result || { localStorage: {}, sessionStorage: {} };
}

async function restoreWebStorageSnapshot(tabId, snapshot) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    world: "ISOLATED",
    func: restoreWebStorage,
    args: [snapshot],
  });
  return result?.result || { localStorage: 0, sessionStorage: 0 };
}

function snapshotWebStorage() {
  const readStorage = (storage) => {
    const values = {};
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key !== null) {
        values[key] = storage.getItem(key);
      }
    }
    return values;
  };

  return {
    localStorage: readStorage(window.localStorage),
    sessionStorage: readStorage(window.sessionStorage),
  };
}

function restoreWebStorage(snapshot) {
  const writeStorage = (storage, values) => {
    storage.clear();
    Object.entries(values || {}).forEach(([key, value]) => {
      storage.setItem(key, value);
    });
    return Object.keys(values || {}).length;
  };

  return {
    localStorage: writeStorage(window.localStorage, snapshot?.localStorage),
    sessionStorage: writeStorage(
      window.sessionStorage,
      snapshot?.sessionStorage,
    ),
  };
}

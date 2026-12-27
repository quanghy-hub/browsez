// Opens the Homepage new tab page when the toolbar action is clicked.
// No background service worker is required.
(async () => {
  try {
    const ext =
      /** @type {any} */ (globalThis).browser || /** @type {any} */ (globalThis).chrome;

    function createTab(url) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const done = (tab) => {
          if (settled) return;
          settled = true;
          resolve(tab);
        };
        const fail = (err) => {
          if (settled) return;
          settled = true;
          reject(err);
        };
        let result;
        try {
          result = ext.tabs.create({ url }, (tab) => {
            const lastError = (() => {
              try {
                return ext.runtime?.lastError;
              } catch {
                return undefined;
              }
            })();
            if (lastError) {
              fail(
                lastError instanceof Error
                  ? lastError
                  : new Error(lastError.message || String(lastError))
              );
            } else {
              done(tab);
            }
          });
        } catch (err) {
          // Promise-only APIs may throw on a callback argument; retry once without it.
          try {
            const retry = ext.tabs.create({ url });
            if (retry && typeof retry.then === 'function') {
              retry.then(done, fail);
            } else {
              done(retry);
            }
          } catch {
            fail(err);
          }
          return;
        }
        if (result && typeof result.then === 'function') {
          result.then(done, fail);
        } else if (result !== undefined) {
          done(result);
        }
        // Callback-style APIs return undefined: wait for the callback above.
      });
    }

    await createTab(ext.runtime.getURL("src/newtab/index.html"));
    window.close();
  } catch (err) {
    console.error("Failed to open homepage:", err);
    document.body.textContent = "Could not open Homepage.";
  }
})();

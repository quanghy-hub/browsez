// Opens the Homepage new tab page when the toolbar action is clicked.
// No background service worker is required.
(async () => {
  try {
    const ext =
      /** @type {any} */ (globalThis).browser || /** @type {any} */ (globalThis).chrome;
    await ext.tabs.create({ url: ext.runtime.getURL("src/newtab/index.html") });
    window.close();
  } catch (err) {
    console.error("Failed to open homepage:", err);
    document.body.textContent = "Could not open Homepage.";
  }
})();

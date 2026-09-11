(function () {
  if (window.__sessionSwitcherPacsMainLoaded) {
    return;
  }
  window.__sessionSwitcherPacsMainLoaded = true;

  const CONFIG_EVENT_NAME = "session-switcher:pacs-config";
  const VIEWER_PATH = "/ris/vrViewer";
  const VIEWER_WINDOW_NAME_PREFIX = "session-switcher-pacs-viewer-";
  let viewerTabsEnabled = false;
  let viewerNameTimer = null;

  function isViewerPage() {
    try {
      return new URL(window.location.href).pathname === VIEWER_PATH;
    } catch {
      return false;
    }
  }

  window.addEventListener(CONFIG_EVENT_NAME, (event) => {
    viewerTabsEnabled = event.detail?.enabled === true;
    syncViewerWindowName();
  });

  function syncViewerWindowName() {
    if (!viewerTabsEnabled || !isViewerPage()) {
      stopViewerNameTimer();
      return;
    }

    neutralizeViewerWindowName();
    if (!viewerNameTimer) {
      viewerNameTimer = window.setInterval(neutralizeViewerWindowName, 500);
      window.setTimeout(stopViewerNameTimer, 10000);
    }
  }

  function neutralizeViewerWindowName() {
    if (!viewerTabsEnabled || !isViewerPage()) {
      stopViewerNameTimer();
      return;
    }
    if (!window.name || !window.name.startsWith(VIEWER_WINDOW_NAME_PREFIX)) {
      window.name = `${VIEWER_WINDOW_NAME_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
  }

  function stopViewerNameTimer() {
    if (viewerNameTimer) {
      window.clearInterval(viewerNameTimer);
      viewerNameTimer = null;
    }
  }
})();

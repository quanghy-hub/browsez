(function () {
  if (window.__sessionSwitcherPacsContentLoaded) {
    return;
  }
  window.__sessionSwitcherPacsContentLoaded = true;

  const CONFIG_EVENT_NAME = "session-switcher:pacs-config";

  loadViewerConfig();

  async function loadViewerConfig() {
    try {
      const response = await chrome.runtime.sendMessage({
        type: "getPacsViewerConfig",
        pageUrl: window.location.href,
      });
      setViewerTabsEnabled(response?.ok && response.data?.enabled === true);
    } catch {
      setViewerTabsEnabled(false);
    }
  }

  function setViewerTabsEnabled(enabled) {
    window.dispatchEvent(
      new CustomEvent(CONFIG_EVENT_NAME, {
        detail: { enabled: enabled === true },
      }),
    );
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "pacsViewerTabsConfigChanged") {
      setViewerTabsEnabled(message.enabled);
    }
  });
})();

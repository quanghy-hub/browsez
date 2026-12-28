(function () {
  if (window.__sessionSwitcherPacsContentLoaded) {
    return;
  }
  window.__sessionSwitcherPacsContentLoaded = true;

  const CONFIG_EVENT_NAME = "session-switcher:pacs-config";

  let viewerTabsEnabled = false;
  let touchScrollSpeed;

  loadViewerConfig();

  async function loadViewerConfig() {
    let enabled = false;
    let speed;
    try {
      // Do not send pageUrl: background derives origin from sender.url / sender.tab.url.
      const response = await chrome.runtime.sendMessage({
        type: "getPacsViewerConfig",
      });
      enabled = response?.ok && response.data?.enabled === true;
      speed = response?.data?.touchScrollSpeed;
    } catch {
      // Extension may be reloading; leave feature disabled until background responds.
    }
    setViewerTabsEnabled(enabled, speed);
  }

  function setViewerTabsEnabled(enabled, speed) {
    if (enabled !== undefined) {
      viewerTabsEnabled = enabled === true;
    }
    if (speed !== undefined) {
      touchScrollSpeed = speed;
    }
    window.dispatchEvent(
      new CustomEvent(CONFIG_EVENT_NAME, {
        detail: {
          enabled: viewerTabsEnabled,
          touchScrollSpeed,
        },
      }),
    );
  }

  chrome.runtime.onMessage.addListener((message, sender) => {
    const runtimeId = chrome.runtime?.id;
    if (runtimeId && (sender?.id !== runtimeId || sender?.tab)) {
      return false;
    }
    if (message?.type === "pacsViewerTabsConfigChanged") {
      setViewerTabsEnabled(message.enabled, message.touchScrollSpeed);
    }
    return false;
  });
})();

(function () {
  if (window.__sessionSwitcherPacsContentLoaded) {
    return;
  }
  window.__sessionSwitcherPacsContentLoaded = true;

  const CONFIG_EVENT_NAME = "session-switcher:pacs-config";
  const TOUCH_SCROLL_SPEED_KEY = "pacsTouchScrollSpeed";

  let viewerTabsEnabled = false;
  let touchScrollSpeed;

  loadViewerConfig();

  async function loadViewerConfig() {
    let enabled = false;
    let speed;
    try {
      const response = await chrome.runtime.sendMessage({
        type: "getPacsViewerConfig",
        pageUrl: window.location.href,
      });
      enabled = response?.ok && response.data?.enabled === true;
      speed = response?.data?.touchScrollSpeed;
    } catch {
      // Fall through: the storage read below can still deliver the speed.
    }
    // The speed is a plain local preference, so read it straight from
    // storage instead of depending on the background tab-notify round trip
    // (which silently misses tabs when its URL-pattern query finds nothing).
    const storedSpeed = await readStoredTouchScrollSpeed();
    setViewerTabsEnabled(enabled, storedSpeed ?? speed);
  }

  async function readStoredTouchScrollSpeed() {
    try {
      const stored = await chrome.storage?.local?.get(TOUCH_SCROLL_SPEED_KEY);
      return stored?.[TOUCH_SCROLL_SPEED_KEY];
    } catch {
      return undefined;
    }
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

  // A speed change in the popup writes this key directly; forward it to the
  // page world in every injected frame without waiting for the background.
  try {
    chrome.storage?.onChanged?.addListener((changes, areaName) => {
      if (areaName === "local" && changes[TOUCH_SCROLL_SPEED_KEY]) {
        setViewerTabsEnabled(undefined, changes[TOUCH_SCROLL_SPEED_KEY].newValue);
      }
    });
  } catch {
    // Storage listening is a progressive enhancement over the initial read.
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "pacsViewerTabsConfigChanged") {
      setViewerTabsEnabled(message.enabled, message.touchScrollSpeed);
    }
  });
})();

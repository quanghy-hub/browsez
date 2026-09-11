async function getActiveTab() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  } catch (_) {}
  if (!tabs || tabs.length === 0) {
    tabs = await chrome.tabs.query({ active: true });
  }
  const tab = tabs[0];
  if (!tab?.id) {
    throw new Error("No active tab found.");
  }
  return tab;
}

function waitForTabComplete(tabId) {
  return new Promise((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      chrome.tabs.onUpdated.removeListener(listener);
      reject(new Error("New tab did not finish loading in time."));
    }, 15000);

    function listener(updatedTabId, changeInfo) {
      if (updatedTabId === tabId && changeInfo.status === "complete") {
        clearTimeout(timeoutId);
        chrome.tabs.onUpdated.removeListener(listener);
        resolve();
      }
    }

    chrome.tabs.onUpdated.addListener(listener);
  });
}

async function ensureIncognitoAccess() {
  const allowed = await chrome.extension.isAllowedIncognitoAccess();
  if (!allowed) {
    throw new Error(
      "Enable Allow in incognito for this extension in chrome://extensions, then try again.",
    );
  }
}

async function createSessionTab(mode) {
  if (mode === "incognito") {
    if (typeof chrome.windows?.create === "function") {
      try {
        const window = await chrome.windows.create({
          focused: true,
          incognito: true,
        });
        const [tab] = window?.tabs || [];
        if (tab?.id) {
          return tab;
        }
      } catch (_) {
        // Fall back to tabs.create if window management is unsupported on mobile
      }
    }
    return chrome.tabs.create({
      active: true,
    });
  }

  return chrome.tabs.create({
    active: true,
  });
}

async function navigateTab(tabId, url) {
  const loadPromise = waitForTabComplete(tabId);
  await chrome.tabs.update(tabId, { url });
  await loadPromise;
}

async function reloadTab(tabId) {
  const loadPromise = waitForTabComplete(tabId);
  await chrome.tabs.reload(tabId);
  await loadPromise;
}

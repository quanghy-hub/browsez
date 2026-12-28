// Hosts with viewer tabs enabled. Every page load in every tab checks this
// short list instead of reading the whole session state.
const PACS_VIEWER_HOSTS_KEY = "pacsViewerHosts";
const PACS_TOUCH_SCROLL_SPEED_KEY = "pacsTouchScrollSpeed";
const PACS_TOUCH_SCROLL_SPEEDS = [1, 2, 3, 4, 5, 6];

// Content scripts are injected programmatically (the manifest no longer
// declares them), so re-inject whenever a page finishes loading on a site
// that has the viewer-tabs feature enabled.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab?.url) {
    return;
  }
  maybeInjectPacsScripts(tabId, tab.url).catch(() => {});
});

chrome.storage.onChanged?.addListener((changes, areaName) => {
  if (areaName === "local" && changes[STORAGE_KEY]) {
    rememberPacsViewerHosts(changes[STORAGE_KEY].newValue?.sites).catch(
      () => {},
    );
  }
});

async function rememberPacsViewerHosts(sites) {
  const hosts = (Array.isArray(sites) ? sites : [])
    .filter((site) => site?.pacsViewerTabsEnabled === true && site.host)
    .map((site) => site.host);
  await chrome.storage.local.set({ [PACS_VIEWER_HOSTS_KEY]: hosts });
  return hosts;
}

async function getPacsViewerHosts() {
  const stored = await chrome.storage.local.get(PACS_VIEWER_HOSTS_KEY);
  const hosts = stored[PACS_VIEWER_HOSTS_KEY];
  return Array.isArray(hosts)
    ? hosts
    : rememberPacsViewerHosts((await getState()).sites);
}

async function maybeInjectPacsScripts(tabId, pageUrl) {
  const host = normalizeSiteInput(pageUrl)?.host;
  if (!host) {
    return;
  }
  const hosts = await getPacsViewerHosts();
  if (!hosts.some((item) => host === item || host.endsWith(`.${item}`))) {
    return;
  }
  await injectPacsContentScripts(tabId);
}

async function getPacsViewerConfig(pageUrl) {
  const site = await findConfiguredPacsSite(pageUrl);
  return {
    supported: Boolean(site),
    configured: Boolean(site),
    enabled: site?.pacsViewerTabsEnabled === true,
    touchScrollSpeed: await getPacsTouchScrollSpeed(),
  };
}

function normalizePacsTouchScrollSpeed(value) {
  const speed = Number(value);
  return PACS_TOUCH_SCROLL_SPEEDS.includes(speed) ? speed : 1;
}

async function getPacsTouchScrollSpeed() {
  const stored = await chrome.storage.local.get(PACS_TOUCH_SCROLL_SPEED_KEY);
  return normalizePacsTouchScrollSpeed(stored[PACS_TOUCH_SCROLL_SPEED_KEY]);
}

// The speed is a device preference (kept out of synced session state), so it
// lives in its own local storage key. Push it to every PACS tab right away.
async function setPacsTouchScrollSpeed(speed) {
  const next = normalizePacsTouchScrollSpeed(speed);
  await chrome.storage.local.set({ [PACS_TOUCH_SCROLL_SPEED_KEY]: next });
  const state = await getState();
  await Promise.all(
    state.sites
      .filter((site) => site.pacsViewerTabsEnabled === true && site.host)
      .map((site) => notifyPacsContentScripts(site)),
  );
  return next;
}

async function setPacsViewerTabsEnabled(siteId, enabled) {
  const state = await getState();
  const site = state.sites.find((item) => item.id === siteId);
  if (!site) {
    throw new Error("Configured site was not found.");
  }

  site.pacsViewerTabsEnabled = enabled === true;
  const nextState = await setState(state);
  await notifyPacsContentScripts(site);
  return nextState;
}

async function findConfiguredPacsSite(pageUrl) {
  const normalized = normalizeSiteInput(pageUrl);
  if (!normalized) {
    return null;
  }
  const state = await getState();
  return findSiteByUrl(state, normalized.href);
}

async function notifyPacsContentScripts(site) {
  if (!chrome.tabs.query) {
    return;
  }

  const tabs = await chrome.tabs.query({
    url: permissionOriginsForHost(site.host),
  });
  const touchScrollSpeed = await getPacsTouchScrollSpeed();
  await Promise.all(
    tabs.map(async (tab) => {
      if (!tab.id) {
        return;
      }
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: "pacsViewerTabsConfigChanged",
          enabled: site.pacsViewerTabsEnabled === true,
          touchScrollSpeed,
        });
      } catch {
        if (site.pacsViewerTabsEnabled === true) {
          await injectPacsContentScripts(tab.id);
        }
      }
    }),
  );
}

async function injectPacsContentScripts(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["src/shared/pacs-core/content.pacs-main.js"],
      world: "MAIN",
    });
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["src/shared/pacs-core/content.pacs.js"],
    });
  } catch {
    // Non-web frames or pages without script access can be ignored.
  }
}

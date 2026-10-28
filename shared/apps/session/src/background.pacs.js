const PACS_VIEWER_PATH = "/ris/vrViewer";
// Hosts with viewer tabs enabled. Every page load in every tab checks this
// short list instead of reading the whole session state.
const PACS_VIEWER_HOSTS_KEY = "pacsViewerHosts";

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
  };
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
  await Promise.all(
    tabs.map(async (tab) => {
      if (!tab.id) {
        return;
      }
      try {
        await chrome.tabs.sendMessage(tab.id, {
          type: "pacsViewerTabsConfigChanged",
          enabled: site.pacsViewerTabsEnabled === true,
        });
      } catch {
        await injectPacsContentScripts(tab.id);
      }
    }),
  );
}

async function injectPacsContentScripts(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["src/content.pacs-main.js"],
      world: "MAIN",
    });
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      files: ["src/content.pacs.js"],
    });
  } catch {
    // Non-web frames or pages without script access can be ignored.
  }
}

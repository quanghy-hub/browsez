// Content scripts are injected programmatically (the manifest no longer
// declares them), so re-inject whenever a page finishes loading on a site
// that has the viewer-tabs feature enabled.
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab?.url) {
    return;
  }
  maybeInjectPacsScripts(tabId, tab.url).catch(() => {});
});

async function maybeInjectPacsScripts(tabId, pageUrl) {
  const site = await findConfiguredPacsSite(pageUrl);
  if (!site || site.pacsViewerTabsEnabled !== true) {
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

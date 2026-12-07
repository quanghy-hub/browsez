async function getActiveTabInfo() {
  const tab = await getActiveTab();
  const urlInfo = normalizeSiteInput(tab?.url);
  const state = await getState();
  const site = urlInfo ? findSiteByUrl(state, urlInfo.href) : null;
  return {
    tabId: tab?.id,
    url: tab?.url || "",
    normalized: urlInfo,
    site,
  };
}

async function addSite(input) {
  const normalized = normalizeSiteInput(input);
  if (!normalized) {
    throw new Error("Enter a valid http or https site.");
  }

  const permissions = permissionOriginsForHost(normalized.host);
  const hasPermission = await chrome.permissions.contains({
    origins: permissions,
  });
  if (!hasPermission) {
    throw new Error("Site permission has not been granted.");
  }

  const state = await getState();
  const existing = state.sites.find((site) => site.host === normalized.host);
  if (existing) {
    return { state, site: existing, added: false };
  }

  const site = {
    id: crypto.randomUUID(),
    origin: normalized.origin,
    host: normalized.host,
    pacsViewerTabsEnabled: false,
  };
  state.sites.push(site);
  const nextState = await setState(state);
  return { state: nextState, site, added: true };
}

async function removeSite(siteId) {
  const state = await getState();
  state.sites = state.sites.filter((site) => site.id !== siteId);
  return setState(state);
}

// Undo for removeSite: puts the removed site back where it was.
async function restoreSite(site, index) {
  const state = await getState();
  if (!site?.host || state.sites.some((item) => item.id === site.id || item.host === site.host)) {
    return state;
  }
  const insertAt = Number.isInteger(index)
    ? Math.min(Math.max(index, 0), state.sites.length)
    : state.sites.length;
  state.sites.splice(insertAt, 0, site);
  return setState(state);
}

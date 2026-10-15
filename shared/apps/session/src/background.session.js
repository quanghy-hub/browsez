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
    activeSlot: null,
    sessions: normalizeSessions([]),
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

async function addSession(siteId) {
  const state = await getState();
  const site = state.sites.find((item) => item.id === siteId);
  if (!site) {
    throw new Error("Configured site was not found.");
  }
  site.sessions.push(normalizeSession(null, site.sessions.length));
  return setState(state);
}

async function removeSession(siteId, slot) {
  const state = await getState();
  const { site, index } = getSiteAndSlot(state, siteId, slot);
  if (site.sessions.length <= 1) {
    throw new Error("At least one session slot is required.");
  }
  site.sessions.splice(index, 1);
  renumberDefaultSessionNames(site.sessions);
  if (site.activeSlot === index) {
    site.activeSlot = null;
  } else if (site.activeSlot > index) {
    site.activeSlot -= 1;
  }
  return setState(state);
}

async function restoreSession(siteId, slot, session, activeSlot) {
  const state = await getState();
  const site = state.sites.find((item) => item.id === siteId);
  if (!site) {
    throw new Error("Configured site was not found.");
  }
  const index = Number(slot);
  const insertAt = Number.isInteger(index)
    ? Math.min(Math.max(index, 0), site.sessions.length)
    : site.sessions.length;
  site.sessions.splice(insertAt, 0, normalizeSession(session, insertAt));
  renumberDefaultSessionNames(site.sessions);
  site.activeSlot =
    activeSlot === null || activeSlot === undefined
      ? null
      : normalizeActiveSlot(Number(activeSlot), site.sessions.length);
  return setState(state);
}

async function renameSession(siteId, slot, name) {
  const state = await getState();
  const { site, index } = getSiteAndSlot(state, siteId, slot);
  site.sessions[index].name =
    String(name || "").trim() || `Session ${index + 1}`;
  return setState(state);
}

async function saveSession(siteId, slot) {
  const tab = await getActiveTab();
  const state = await getState();
  const { site, index } = getSiteAndSlot(state, siteId, slot);
  ensureTabMatchesSite(tab, site);
  const storeId = await getCookieStoreIdForTab(tab.id);
  const cookies = await getSiteCookies(site, storeId);
  const webStorage = await getWebStorageSnapshot(tab.id);

  site.sessions[index].updatedAt = Date.now();
  site.sessions[index].cookies = cookies.map(snapshotCookie);
  site.sessions[index].localStorage = webStorage.localStorage;
  site.sessions[index].sessionStorage = webStorage.sessionStorage;
  site.activeSlot = index;
  const nextState = await setState(state);
  return {
    state: nextState,
    saved: {
      cookies: site.sessions[index].cookies.length,
      localStorage: Object.keys(site.sessions[index].localStorage).length,
      sessionStorage: Object.keys(site.sessions[index].sessionStorage).length,
    },
  };
}

async function applySession(siteId, slot, targetMode = "normal") {
  const tab = await getActiveTab();
  const state = await getState();
  const { site, index } = getSiteAndSlot(state, siteId, slot);
  ensureTabMatchesSite(tab, site);
  const mode = ["current", "incognito"].includes(targetMode)
    ? targetMode
    : "normal";
  if (mode === "incognito") {
    await ensureIncognitoAccess();
  }

  const session = site.sessions[index];
  const hasStorage =
    Object.keys(session.localStorage).length ||
    Object.keys(session.sessionStorage).length;
  if (!session.cookies.length && !hasStorage) {
    throw new Error("This session slot has no saved session data.");
  }

  const targetTab = mode === "current" ? tab : await createSessionTab(mode);
  const storeId = await getCookieStoreIdForTab(targetTab.id);
  const currentCookies = await getSiteCookies(site, storeId);
  let restored;
  try {
    await removeCookies(currentCookies, storeId);
    restored = await setCookies(session.cookies, storeId, site.host);
  } catch (error) {
    // Cookie writes are not atomic; put the previous session back so the
    // tab is not left stranded between two sessions.
    if (currentCookies.length) {
      await setCookies(
        currentCookies.map(snapshotCookie),
        storeId,
        site.host,
      ).catch(() => {});
    }
    throw error;
  }
  if (mode !== "current") {
    await navigateTab(targetTab.id, tab.url);
  }
  const restoredStorage = await restoreWebStorageSnapshot(targetTab.id, {
    localStorage: session.localStorage,
    sessionStorage: session.sessionStorage,
  });
  site.activeSlot = index;
  const nextState = await setState(state);
  const needsReload =
    mode === "current"
      ? restored ||
        restoredStorage.localStorage ||
        restoredStorage.sessionStorage
      : restoredStorage.localStorage || restoredStorage.sessionStorage;
  if (needsReload) {
    await reloadTab(targetTab.id);
  }

  return {
    state: nextState,
    tabId: targetTab.id,
    mode,
    restored,
    restoredStorage,
  };
}

function getSiteAndSlot(state, siteId, slot) {
  const site = state.sites.find((item) => item.id === siteId);
  if (!site) {
    throw new Error("Configured site was not found.");
  }
  const index = Number(slot);
  if (!Number.isInteger(index) || index < 0 || index >= site.sessions.length) {
    throw new Error("Invalid session slot.");
  }
  return { site, index };
}

function renumberDefaultSessionNames(sessions) {
  sessions.forEach((session, nextIndex) => {
    if (!session.name || /^Session \d+$/.test(session.name)) {
      session.name = `Session ${nextIndex + 1}`;
    }
  });
}

// The login a Switch replaced, per site, so one that was never saved to a
// slot can be put back. Kept in memory-only session storage: it holds live
// cookies and is gone when the browser restarts.
const SWITCH_BACKUPS_KEY = "sessionSwitchBackups";

// chrome.storage.session is absent on some Android forks; fall back to an
// in-memory store so backups keep working for this SW's lifetime instead of
// throwing (identical helpers live in the sibling background files).
function browsezSessionArea() {
  try {
    return globalThis.chrome?.storage?.session || null;
  } catch {
    return null;
  }
}
function browsezSessionFallbackStore() {
  return (globalThis.__browsezSessionFallback ??= {});
}
async function browsezSessionGet(key) {
  const area = browsezSessionArea();
  if (area) return area.get(key);
  const store = browsezSessionFallbackStore();
  return Object.prototype.hasOwnProperty.call(store, key) ? { [key]: store[key] } : {};
}
async function browsezSessionSet(items) {
  const area = browsezSessionArea();
  if (area) return area.set(items);
  Object.assign(browsezSessionFallbackStore(), items);
}
async function browsezSessionRemove(keys) {
  const area = browsezSessionArea();
  if (area) return area.remove(keys);
  const store = browsezSessionFallbackStore();
  (Array.isArray(keys) ? keys : [keys]).forEach((key) => delete store[key]);
}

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
    switchBackup: site ? await getSwitchBackupInfo(site.id) : null,
  };
}

async function getSwitchBackups() {
  const stored = await browsezSessionGet(SWITCH_BACKUPS_KEY);
  const value = stored?.[SWITCH_BACKUPS_KEY];
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

async function getSwitchBackupInfo(siteId) {
  const backup = (await getSwitchBackups())[siteId];
  return backup
    ? { savedAt: backup.updatedAt, cookies: backup.cookies.length }
    : null;
}

async function rememberSwitchBackup(siteId, cookies, webStorage, activeSlot) {
  const backup = normalizeSession(
    {
      name: "Before switch",
      updatedAt: Date.now(),
      cookies: cookies.map(snapshotCookie),
      localStorage: webStorage?.localStorage,
      sessionStorage: webStorage?.sessionStorage,
    },
    0,
  );
  if (!sessionHasData(backup)) {
    return;
  }
  const backups = await getSwitchBackups();
  backups[siteId] = { ...backup, activeSlot };
  await browsezSessionSet({ [SWITCH_BACKUPS_KEY]: backups });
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
  const nextState = await setState(state);
  const backups = await getSwitchBackups();
  if (Object.prototype.hasOwnProperty.call(backups, siteId)) {
    delete backups[siteId];
    await browsezSessionSet({ [SWITCH_BACKUPS_KEY]: backups });
  }
  return nextState;
}

// Undo for removeSite: puts the removed site back where it was.
async function restoreSite(site, index) {
  if (!site || typeof site !== "object" || Array.isArray(site)) {
    throw new Error("Invalid site.");
  }
  const normalizedOrigin = normalizeSiteInput(site.origin);
  const normalizedHost = normalizeSiteInput(site.host);
  if (!normalizedOrigin || !normalizedHost || normalizedOrigin.host !== normalizedHost.host) {
    throw new Error("Enter a valid http or https site.");
  }
  const permissions = permissionOriginsForHost(normalizedHost.host);
  const hasPermission = await chrome.permissions.contains({
    origins: permissions,
  });
  if (!hasPermission) {
    throw new Error("Site permission has not been granted.");
  }
  const state = await getState();
  const safeId = typeof site.id === "string" && site.id.trim() ? site.id.trim() : crypto.randomUUID();
  if (state.sites.some((item) => item.id === safeId || item.host === normalizedHost.host)) {
    return state;
  }
  const safeSite = normalizeSite({
    id: safeId,
    origin: normalizedOrigin.origin,
    host: normalizedHost.host,
    pacsViewerTabsEnabled: site.pacsViewerTabsEnabled === true,
    activeSlot: site.activeSlot,
    sessions: site.sessions,
  });
  const insertAt = Number.isInteger(index)
    ? Math.min(Math.max(index, 0), state.sites.length)
    : state.sites.length;
  state.sites.splice(insertAt, 0, safeSite);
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

// Undo for saveSession: puts the slot's previous contents back.
async function replaceSession(siteId, slot, session, activeSlot) {
  const state = await getState();
  const { site, index } = getSiteAndSlot(state, siteId, slot);
  site.sessions[index] = normalizeSession(session, index);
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
  // Re-verify tab origin after async cookie read before capturing web storage.
  if (typeof chrome.tabs?.get === "function") {
    const freshTab = await chrome.tabs.get(tab.id);
    ensureTabMatchesSite(freshTab, site);
  }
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
  if (targetMode !== "normal" && targetMode !== "current" && targetMode !== "incognito") {
    throw new Error("Invalid target mode.");
  }
  const mode = targetMode;
  if (mode === "incognito") {
    await ensureIncognitoAccess();
  }

  const session = site.sessions[index];
  if (!sessionHasData(session)) {
    throw new Error("This session slot has no saved session data.");
  }

  const result = await switchTabSession(site, session, tab, mode);
  if (
    result.restored > 0 ||
    result.restoredStorage?.localStorage > 0 ||
    result.restoredStorage?.sessionStorage > 0
  ) {
    site.activeSlot = index;
  }
  const nextState = await setState(state);
  return { state: nextState, ...result };
}

// Puts back the login the last Switch on this site replaced. Restoring
// backs up the login it replaces in turn, so it can be toggled back.
async function restoreSwitchBackup(siteId) {
  const backup = (await getSwitchBackups())[siteId];
  if (!backup) {
    throw new Error("There is no login from before a switch to restore.");
  }
  const tab = await getActiveTab();
  const state = await getState();
  const site = state.sites.find((item) => item.id === siteId);
  if (!site) {
    throw new Error("Configured site was not found.");
  }
  ensureTabMatchesSite(tab, site);
  const result = await switchTabSession(site, backup, tab, "current");
  site.activeSlot = normalizeActiveSlot(backup.activeSlot, site.sessions.length);
  const nextState = await setState(state);
  return { state: nextState, ...result };
}

async function switchTabSession(site, session, tab, mode) {
  const targetTab = mode === "current" ? tab : await createSessionTab(mode);
  if (mode === "incognito" && targetTab?.incognito !== true) {
    throw new Error("Could not open an incognito window; session was not applied.");
  }
  const storeId = await getCookieStoreIdForTab(targetTab.id);
  const currentCookies = await getSiteCookies(site, storeId);
  // Web storage is per origin, so the source tab holds what a normal tab
  // replaces too; a new incognito window starts empty.
  const currentStorage =
    mode === "incognito"
      ? null
      : await getWebStorageSnapshot(tab.id).catch(() => null);
  await rememberSwitchBackup(
    site.id,
    currentCookies,
    currentStorage,
    site.activeSlot,
  );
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
      ).catch((rollbackError) => {
        console.error("Failed to roll back cookies after switch error:", rollbackError);
      });
    }
    throw error;
  }
  if (mode !== "current") {
    await navigateTab(targetTab.id, tab.url);
  }
  // Re-check target tab origin before writing saved web storage (redirect/TOCTOU guard).
  if (typeof chrome.tabs?.get === "function") {
    const freshTarget = await chrome.tabs.get(targetTab.id);
    ensureTabMatchesSite(freshTarget, site);
  }
  const restoredStorage = await restoreWebStorageSnapshot(targetTab.id, {
    localStorage: session.localStorage,
    sessionStorage: session.sessionStorage,
  });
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
    tabId: targetTab.id,
    mode,
    restored,
    restoredStorage,
    switchBackup: await getSwitchBackupInfo(site.id),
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

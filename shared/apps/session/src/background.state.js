async function getState() {
  const stored = await chrome.storage.local.get(STORAGE_KEY);
  return normalizeState(stored[STORAGE_KEY]);
}

// State updates are read-modify-write sequences (getState → mutate →
// setState) with awaits in between. Serializing them through this queue
// stops concurrent messages (e.g. a save while auto-sync runs) from
// interleaving and silently dropping each other's changes.
let stateMutationQueue = Promise.resolve();

function queueStateMutation(operation) {
  const result = stateMutationQueue.then(operation, operation);
  stateMutationQueue = result.catch(() => {});
  return result;
}

async function setState(state) {
  const normalized = normalizeState(state);
  await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  scheduleAutoSync();
  return normalized;
}

async function getActiveProfileId() {
  const result = await chrome.storage.local.get(SYNC_PROFILE_KEY);
  const profileId = result[SYNC_PROFILE_KEY];
  return PROFILE_IDS.includes(profileId) ? profileId : DEFAULT_PROFILE_ID;
}

async function getProfiles() {
  const result = await chrome.storage.local.get(PROFILES_KEY);
  const raw = result[PROFILES_KEY] || {};
  const profiles = {};
  PROFILE_IDS.forEach((id) => {
    profiles[id] = {
      sites: Array.isArray(raw[id]?.sites)
        ? raw[id].sites.map(normalizeSite)
        : [],
    };
  });
  return profiles;
}

async function saveProfiles(profiles) {
  await chrome.storage.local.set({ [PROFILES_KEY]: profiles });
}

async function switchProfile(nextProfileId) {
  if (!PROFILE_IDS.includes(nextProfileId)) {
    throw new Error("Invalid profile ID");
  }

  const currentProfileId = await getActiveProfileId();
  if (currentProfileId === nextProfileId) {
    return getState();
  }

  const currentState = await getState();
  const profiles = await getProfiles();
  profiles[currentProfileId] = { sites: currentState.sites };
  await saveProfiles(profiles);

  const targetProfileState = profiles[nextProfileId] || { sites: [] };
  const targetSites = normalizeState(targetProfileState).sites;

  const readyResult = await chrome.storage.local.get([
    SYNC_READY_PROFILES_KEY,
    SYNC_READY_KEY,
  ]);
  const readyProfiles = normalizeReadyProfiles(
    readyResult[SYNC_READY_PROFILES_KEY],
    readyResult[SYNC_READY_KEY],
    currentProfileId,
  );
  await chrome.storage.local.set({
    [STORAGE_KEY]: { sites: targetSites },
    [SYNC_PROFILE_KEY]: nextProfileId,
    [SYNC_READY_KEY]: readyProfiles[nextProfileId] === true,
  });

  return { sites: targetSites };
}

function normalizeState(state) {
  const sites = Array.isArray(state?.sites) ? state.sites : [];
  return {
    sites: sites
      .filter((site) => site && typeof site === "object" && !Array.isArray(site))
      .map(normalizeSite)
      .filter((site) => site.origin && site.host),
  };
}

function normalizeSite(site) {
  const minimumCount = Array.isArray(site.sessions)
    ? Math.max(site.sessions.length, 1)
    : DEFAULT_SESSION_COUNT;
  const sessions = normalizeSessions(site.sessions, minimumCount);
  return {
    id: site.id || crypto.randomUUID(),
    origin: site.origin,
    host: site.host,
    pacsViewerTabsEnabled: site.pacsViewerTabsEnabled === true,
    activeSlot: normalizeActiveSlot(site.activeSlot, sessions.length),
    sessions,
  };
}

function normalizeSessions(sessions, minimumCount = DEFAULT_SESSION_COUNT) {
  const sessionCount = Math.max(
    Array.isArray(sessions) ? sessions.length : 0,
    minimumCount,
  );
  return Array.from({ length: sessionCount }, (_, index) => {
    const session = Array.isArray(sessions) ? sessions[index] : null;
    return normalizeSession(session, index);
  });
}

function normalizeSession(session, index) {
  return {
    name: session?.name || `Session ${index + 1}`,
    updatedAt: session?.updatedAt || null,
    cookies: Array.isArray(session?.cookies) ? session.cookies : [],
    localStorage: normalizeStorageSnapshot(session?.localStorage),
    sessionStorage: normalizeStorageSnapshot(session?.sessionStorage),
  };
}

// Takes a normalized session.
function sessionHasData(session) {
  return Boolean(
    session.cookies.length ||
      Object.keys(session.localStorage).length ||
      Object.keys(session.sessionStorage).length,
  );
}

function normalizeStorageSnapshot(snapshot) {
  return snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)
    ? snapshot
    : {};
}

function normalizeActiveSlot(slot, sessionCount) {
  return Number.isInteger(slot) && slot >= 0 && slot < sessionCount
    ? slot
    : null;
}

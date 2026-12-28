// Apply/decrypt/install seam, split from sync-orchestration.global.js.
// Loaded immediately after orchestration-bootstrap.global.js.
(function (root) {
  const ns = root.BrowsezSyncOrchestration || (root.BrowsezSyncOrchestration = {});

// Decrypts a cloud profile without throwing: { profile } or { error }.
async function inspectCloudProfile(cloudProfile, profileId, options = {}) {
  try {
    return { profile: await decryptCloudProfile(cloudProfile, profileId, options) };
  } catch (error) {
    return { error };
  }
}

function canonicalStringifySync(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalStringifySync).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${canonicalStringifySync(value[key])}`)
      .join(",")}}`;
  }
  const encoded = JSON.stringify(value);
  return encoded === undefined ? "null" : encoded;
}

function cloudSitesMatch(localState, profile, localVolumes) {
  const remoteSites = normalizeState({
    sites: Array.isArray(profile?.sites) ? profile.sites : [],
  }).sites;
  if (canonicalStringifySync(remoteSites) !== canonicalStringifySync(localState.sites)) {
    return false;
  }
  const settings = profile?.settings;
  if (
    localVolumes !== undefined &&
    settings &&
    Object.prototype.hasOwnProperty.call(settings, SYNC_SITE_VOLUMES_KEY)
  ) {
    return (
      canonicalStringifySync(settings[SYNC_SITE_VOLUMES_KEY] || {}) ===
      canonicalStringifySync(localVolumes || {})
    );
  }
  return true;
}

// A passphrase that does not open the cloud profile is reported as such:
// it is never "local data was kept", which would hide the real problem.
function isSyncPassphraseError(error) {
  return /passphrase/i.test(String(error?.message || error || ""));
}

async function applyCloudProfile(profileId, remoteProfile) {
  return applyDecodedCloudProfile(
    profileId,
    await decryptCloudProfile(remoteProfile, profileId),
  );
}

async function applyDecodedCloudProfile(profileId, profile) {
  const targetSites = normalizeState({
    sites: Array.isArray(profile?.sites) ? profile.sites : [],
  }).sites;
  const profiles = await getProfiles();
  profiles[profileId] = { sites: targetSites };
  // The profile list and the working state are written in a single set: two
  // sets leave a window where a killed worker keeps the old profile but the
  // new working state (or the other way round).
  const payload = { [PROFILES_KEY]: profiles };
  // The working state belongs to the active profile only; never write
  // another profile's sites into it.
  const isActive = (await getActiveProfileId()) === profileId;
  if (isActive) {
    payload[STORAGE_KEY] = { sites: targetSites };
  }
  await chrome.storage.local.set(payload);

  const settings = profile?.settings;
  if (
    isActive &&
    settings &&
    Object.prototype.hasOwnProperty.call(settings, SYNC_SITE_VOLUMES_KEY)
  ) {
    await replaceDomainVolumes(settings[SYNC_SITE_VOLUMES_KEY]);
  }
  return { sites: targetSites };
}

async function decryptCloudProfile(remoteProfile, profileId, options = {}) {
  if (
    !remoteProfile ||
    typeof remoteProfile.encrypted !== "string" ||
    !remoteProfile.encrypted
  ) {
    // Profiles pushed by very old versions were plaintext JSON. Once this
    // device holds sync keys (incl. pending/cached session passphrase),
    // plaintext can only come from someone other than our own devices.
    if (await hasSyncEncryptionKey()) {
      throw new Error(
        "The cloud profile is not end-to-end encrypted, so it was not applied. Push from a trusted device to replace it.",
      );
    }
    return remoteProfile || {};
  }
  const seenSeq =
    !options.allowOlderSeq &&
    typeof ns.baselineSeq === "function" &&
    typeof ns.getSyncBaselines === "function"
      ? ns.baselineSeq((await ns.getSyncBaselines())[profileId])
      : 0;
  const plaintext = await decryptSyncPayload(remoteProfile.encrypted, {
    profileId,
    ...(seenSeq > 0 ? { syncSeq: seenSeq } : {}),
  });
  let parsed;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new Error("Decrypted cloud session data is corrupted.");
  }
  return parsed && typeof parsed === "object" ? parsed : {};
}

// Counts what a destructive sync action would destroy: every saved site,
// every named session slot that holds data, and the cookies/storage entries
// inside them. Counting only cookies let a profile that holds sites and
// named slots (but no captured cookies yet) look empty and be overwritten
// without asking.
function stateSessionDataCount(state) {
  const counts = profileDataCounts(state);
  return counts.sites + counts.sessions + counts.entries;
}

// Same counting used for the site/session counts shown to the user before a
// force push or pull replaces one side.
function profileDataCounts(profile) {
  const sites = Array.isArray(profile?.sites) ? profile.sites : [];
  let sessions = 0;
  let entries = 0;
  sites.forEach((site) => {
    const slots = Array.isArray(site?.sessions) ? site.sessions : [];
    slots.forEach((session) => {
      const cookies = Array.isArray(session?.cookies)
        ? session.cookies.length
        : 0;
      const local = Object.keys(session?.localStorage || {}).length;
      const tab = Object.keys(session?.sessionStorage || {}).length;
      if (cookies + local + tab > 0) {
        sessions += 1;
      }
      entries += cookies + local + tab;
    });
  });
  return { sites: sites.length, sessions, entries };
}

function profileCountsLabel(counts) {
  return (
    counts.sites + " site(s), " + counts.sessions + " saved session(s)"
  );
}

  // install() builds its globalApi from the namespace at call time (see below).

// Called once by the app's src/background.sync.js, which supplies the parts
// that differ between apps:
// - getSyncApiCode: reads (and migrates) the stored API code.
// - apiCodeMissingMessage: what auto-sync says when no code is stored.
function install(config = {}) {
  if (typeof config.getSyncApiCode !== "function") {
    throw new Error("Sync orchestration needs an API code loader.");
  }
  const hooks = ns.appHooks || (ns.appHooks = { getSyncApiCode: null, apiCodeMissingMessage: "Auto sync paused: enter the API code in settings." });
  hooks.getSyncApiCode = config.getSyncApiCode;
  if (config.apiCodeMissingMessage) {
    hooks.apiCodeMissingMessage = config.apiCodeMissingMessage;
  }
  const globalApi = {
    getSyncApiCode: ns.getSyncApiCode,
    persistSyncStatus: ns.persistSyncStatus,
    scheduleAutoSync: ns.scheduleAutoSync,
    runSerializedSync: ns.runSerializedSync,
    syncOnPopupOpen: ns.syncOnPopupOpen,
    runAutoSync: ns.runAutoSync,
    syncActiveProfile: ns.syncActiveProfile,
    localProfileFingerprint: ns.localProfileFingerprint,
    localProfileChangedSinceLastSync: ns.localProfileChangedSinceLastSync,
    isAutoSyncInBackoff: ns.isAutoSyncInBackoff,
    markAutoSyncBackoff: ns.markAutoSyncBackoff,
    clearAutoSyncBackoff: ns.clearAutoSyncBackoff,
    normalizeReadyProfiles: ns.normalizeReadyProfiles,
    markSyncReady: ns.markSyncReady,
    getSyncBaselines: ns.getSyncBaselines,
    rememberSyncBaseline: ns.rememberSyncBaseline,
    baselineSeq: ns.baselineSeq,
    fingerprintCloudProfile: ns.fingerprintCloudProfile,
    cloudProfileUnchangedSinceLastSync: ns.cloudProfileUnchangedSinceLastSync,
    cloudProfileSeq: ns.cloudProfileSeq,
    isCloudProfileRollback: ns.isCloudProfileRollback,
    inspectCloudProfile: ns.inspectCloudProfile,
    cloudSitesMatch: ns.cloudSitesMatch,
    isSyncPassphraseError: ns.isSyncPassphraseError,
    cloudflareBootstrap: ns.cloudflareBootstrap,
    cloudflarePull: ns.cloudflarePull,
    cloudflarePush: ns.cloudflarePush,
    buildCloudProfile: ns.buildCloudProfile,
    applyCloudProfile: ns.applyCloudProfile,
    applyDecodedCloudProfile: ns.applyDecodedCloudProfile,
    decryptCloudProfile: ns.decryptCloudProfile,
    stateSessionDataCount: ns.stateSessionDataCount,
    profileDataCounts: ns.profileDataCounts,
    profileCountsLabel: ns.profileCountsLabel,
  };
  Object.keys(globalApi).forEach((name) => {
    if (globalApi[name]) {
      root[name] = globalApi[name];
    }
  });
}

  Object.assign(ns, { inspectCloudProfile, cloudSitesMatch, isSyncPassphraseError, applyCloudProfile, applyDecodedCloudProfile, decryptCloudProfile, stateSessionDataCount, profileDataCounts, profileCountsLabel, install });
})(typeof globalThis !== "undefined" ? globalThis : this);

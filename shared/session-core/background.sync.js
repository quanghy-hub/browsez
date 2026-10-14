let autoSyncTimer = null;

// Per-profile record of the last cloud copy this device pushed or pulled:
// { [profileId]: { fingerprint, seq } }. `fingerprint` (SHA-256 of the
// stored cloud profile) tells whether another device changed the profile
// since; `seq` is the highest syncSeq seen, used to refuse rollbacks.
const SYNC_BASELINES_KEY = "syncProfileBaselines";

async function persistSyncStatus(message, type = "") {
  await chrome.storage.local.set({
    [SYNC_STATUS_KEY]: message,
    [SYNC_STATUS_TYPE_KEY]: type,
  });
}

async function getSyncApiCode() {
  const sessionRes = await chrome.storage.session.get(SYNC_API_CODE_KEY);
  if (sessionRes && sessionRes[SYNC_API_CODE_KEY]) {
    return sessionRes[SYNC_API_CODE_KEY];
  }
  const localRes = await chrome.storage.local.get(SYNC_API_CODE_KEY);
  const legacyCode = localRes ? localRes[SYNC_API_CODE_KEY] : "";
  if (legacyCode) {
    await chrome.storage.session.set({ [SYNC_API_CODE_KEY]: legacyCode });
    await chrome.storage.local.remove(SYNC_API_CODE_KEY);
  }
  return legacyCode || "";
}

// Local edits trigger an auto-sync, but rapid edits (e.g. dragging the
// volume slider) should collapse into a single push after a short delay.
function scheduleAutoSync() {
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
  }
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    runSerializedSync(runAutoSync);
  }, AUTO_SYNC_DELAY_MS);
}

// Auto-sync reads and writes the same state as user commands, so it runs
// through the state mutation queue (background.state.js) like they do.
function runSerializedSync(operation) {
  return typeof queueStateMutation === "function"
    ? queueStateMutation(operation)
    : operation();
}

async function runAutoSync() {
  if (await isAutoSyncInBackoff()) {
    return;
  }

  try {
    const [res, apiCode] = await Promise.all([
      chrome.storage.local.get([
        SYNC_WORKER_URL_KEY,
        SYNC_READY_KEY,
        SYNC_READY_PROFILES_KEY,
        SYNC_PROFILE_KEY,
      ]),
      getSyncApiCode(),
    ]);
    const workerUrl = res[SYNC_WORKER_URL_KEY] || DEFAULT_WORKER_URL;
    const profileId = PROFILE_IDS.includes(res[SYNC_PROFILE_KEY])
      ? res[SYNC_PROFILE_KEY]
      : DEFAULT_PROFILE_ID;
    const readyProfiles = normalizeReadyProfiles(
      res[SYNC_READY_PROFILES_KEY],
      res[SYNC_READY_KEY],
      profileId,
    );

    if (!workerUrl) return;
    if (!apiCode) {
      // The API code lives in session storage only, so it is gone after a
      // browser restart. Say so instead of silently not syncing.
      if (Object.keys(readyProfiles).length) {
        await persistSyncStatus(
          "Auto sync paused: enter the API code again (it is cleared when the browser restarts).",
          "warn",
        );
      }
      return;
    }

    if (readyProfiles[profileId] !== true) {
      const boot = await cloudflareBootstrap(workerUrl, apiCode);
      if (boot.action === "pulled") {
        await persistSyncStatus(
          "Pulled cloud profile · " + syncStatusSuffix(boot.revision),
          "ok",
        );
        await clearAutoSyncBackoff();
        return;
      }
      if (boot.action === "skipped") {
        // Status already persisted by the bootstrap; local data was kept.
        return;
      }
    }
    const result = await cloudflarePush();
    await persistSyncStatus(
      "Auto sync succeeded · " + syncStatusSuffix(result.revision),
      "ok",
    );
    await clearAutoSyncBackoff();
    console.log("✓ Auto-synced successfully");
  } catch (err) {
    const message = String(err.message || "");
    if (message.startsWith("NEEDS_CONFIRMATION:")) {
      // The cloud profile moved ahead of this device; never auto-clobber.
      await persistSyncStatus(
        "Cloud profile is newer. Use Push to overwrite it or Pull to review.",
        "warn",
      );
    } else {
      await markAutoSyncBackoff();
      await persistSyncStatus(
        "Auto sync failed: " + (err.message || String(err)),
        "err",
      );
    }
    console.error("Auto sync error:", err);
  }
}

// Failed auto-syncs back off exponentially so a broken Worker URL or
// network does not hammer the endpoint on every local edit.
async function isAutoSyncInBackoff() {
  const res = await chrome.storage.local.get(SYNC_BACKOFF_KEY);
  const backoff = res[SYNC_BACKOFF_KEY];
  return (
    backoff &&
    Number.isFinite(backoff.until) &&
    backoff.until > Date.now()
  );
}

async function markAutoSyncBackoff() {
  const res = await chrome.storage.local.get(SYNC_BACKOFF_KEY);
  const previous = res[SYNC_BACKOFF_KEY];
  const attempt =
    (previous && Number.isInteger(previous.attempt) ? previous.attempt : 0) +
    1;
  const delay = Math.min(
    AUTO_SYNC_BACKOFF_BASE_MS * 2 ** (attempt - 1),
    AUTO_SYNC_BACKOFF_MAX_MS,
  );
  await chrome.storage.local.set({
    [SYNC_BACKOFF_KEY]: { attempt, until: Date.now() + delay },
  });
}

async function clearAutoSyncBackoff() {
  await chrome.storage.local.remove(SYNC_BACKOFF_KEY);
}

function normalizeReadyProfiles(
  value,
  legacyReady = false,
  activeProfileId = DEFAULT_PROFILE_ID,
) {
  const source =
    value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const readyProfiles = {};
  PROFILE_IDS.forEach((profileId) => {
    if (source[profileId] === true) {
      readyProfiles[profileId] = true;
    }
  });
  if (!Object.keys(readyProfiles).length && legacyReady === true) {
    readyProfiles[
      PROFILE_IDS.includes(activeProfileId)
        ? activeProfileId
        : DEFAULT_PROFILE_ID
    ] = true;
  }
  return readyProfiles;
}

async function markSyncReady(profileId, revision) {
  const activeProfileId = PROFILE_IDS.includes(profileId)
    ? profileId
    : await getActiveProfileId();
  const result = await chrome.storage.local.get([
    SYNC_READY_PROFILES_KEY,
    SYNC_READY_KEY,
    SYNC_PROFILE_KEY,
  ]);
  const currentProfileId = PROFILE_IDS.includes(result[SYNC_PROFILE_KEY])
    ? result[SYNC_PROFILE_KEY]
    : activeProfileId;
  const readyProfiles = {
    ...normalizeReadyProfiles(
      result[SYNC_READY_PROFILES_KEY],
      result[SYNC_READY_KEY],
      currentProfileId,
    ),
    [activeProfileId]: true,
  };
  const payload = {
    [SYNC_READY_PROFILES_KEY]: readyProfiles,
    [SYNC_READY_KEY]: readyProfiles[currentProfileId] === true,
  };
  if (Number.isSafeInteger(revision)) {
    payload[SYNC_REVISION_KEY] = revision;
  }
  await chrome.storage.local.set(payload);
}

async function getSyncBaselines() {
  const result = await chrome.storage.local.get(SYNC_BASELINES_KEY);
  const value = result[SYNC_BASELINES_KEY];
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

async function rememberSyncBaseline(profileId, cloudProfile, seq) {
  const baselines = await getSyncBaselines();
  baselines[profileId] = {
    fingerprint: await fingerprintCloudProfile(cloudProfile),
    seq: Number.isSafeInteger(seq) ? seq : 0,
  };
  await chrome.storage.local.set({ [SYNC_BASELINES_KEY]: baselines });
}

function baselineSeq(baseline) {
  return Number.isSafeInteger(baseline?.seq) ? baseline.seq : 0;
}

async function fingerprintCloudProfile(cloudProfile) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(cloudProfile ?? null)),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

// True when nobody changed the cloud copy of `profileId` since this device
// last pushed or pulled it. Devices upgraded from builds without baselines
// fall back to the last whole-state revision they saw.
async function cloudProfileUnchangedSinceLastSync(
  profileId,
  cloudProfile,
  remoteRevision,
) {
  const baseline = (await getSyncBaselines())[profileId];
  if (baseline?.fingerprint) {
    return baseline.fingerprint === (await fingerprintCloudProfile(cloudProfile));
  }
  const stored = await chrome.storage.local.get(SYNC_REVISION_KEY);
  return (
    Number.isSafeInteger(stored[SYNC_REVISION_KEY]) &&
    stored[SYNC_REVISION_KEY] === remoteRevision
  );
}

function cloudProfileSeq(profile) {
  return Number.isSafeInteger(profile?.syncSeq) ? profile.syncSeq : 0;
}

// A cloud profile older than one this device already synced means the
// server served stale (or replayed) data.
async function isCloudProfileRollback(profileId, profile) {
  const seenSeq = baselineSeq((await getSyncBaselines())[profileId]);
  return seenSeq > 0 && cloudProfileSeq(profile) < seenSeq;
}

// Decrypts a cloud profile without throwing: { profile } or { error }.
async function inspectCloudProfile(cloudProfile, profileId) {
  try {
    return { profile: await decryptCloudProfile(cloudProfile, profileId) };
  } catch (error) {
    return { error };
  }
}

function cloudSitesMatch(localState, profile) {
  const remoteSites = normalizeState({
    sites: Array.isArray(profile?.sites) ? profile.sites : [],
  }).sites;
  return JSON.stringify(remoteSites) === JSON.stringify(localState.sites);
}

async function cloudflareBootstrap(workerUrl, apiCode) {
  if (!workerUrl) throw new Error("Worker URL is required");
  if (!apiCode) throw new Error("API Code is required");

  const remote = await fetchCloudflareState(workerUrl, apiCode);
  const profileId = await getActiveProfileId();
  const remoteProfiles = remote.profiles || {};
  const nextRevision = Number.isSafeInteger(remote.revision)
    ? remote.revision
    : 0;

  if (Object.prototype.hasOwnProperty.call(remoteProfiles, profileId)) {
    const cloudProfile = remoteProfiles[profileId];
    const inspected = await inspectCloudProfile(cloudProfile, profileId);
    // Never silently clobber sessions that were saved locally before this
    // device first synced. Only auto-pull when local data is empty or
    // already matches the cloud profile.
    const localState = await getState();
    if (
      stateSessionDataCount(localState) > 0 &&
      !(inspected.profile && cloudSitesMatch(localState, inspected.profile))
    ) {
      await persistSyncStatus(
        "Cloud profile found; kept local data. Pull manually to overwrite.",
        "warn",
      );
      return {
        ok: true,
        action: "skipped",
        revision: nextRevision,
        state: localState,
      };
    }
    if (inspected.error) {
      throw inspected.error;
    }
    if (await isCloudProfileRollback(profileId, inspected.profile)) {
      await persistSyncStatus(
        "Cloud profile is older than data this device already synced; kept local data. Pull manually to accept it.",
        "warn",
      );
      return {
        ok: true,
        action: "skipped",
        revision: nextRevision,
        state: localState,
      };
    }

    const targetState = await applyDecodedCloudProfile(
      profileId,
      inspected.profile,
    );
    await markSyncReady(profileId, nextRevision);
    await rememberSyncBaseline(
      profileId,
      cloudProfile,
      cloudProfileSeq(inspected.profile),
    );
    return {
      ok: true,
      action: "pulled",
      revision: nextRevision,
      state: targetState,
    };
  }

  await markSyncReady(profileId, nextRevision);
  return {
    ok: true,
    action: "ready",
    revision: nextRevision,
    state: await getState(),
  };
}

async function cloudflarePull(workerUrl, apiCode, force = false) {
  if (!workerUrl) throw new Error("Worker URL is required");
  if (!apiCode) throw new Error("API Code is required");

  const remote = await fetchCloudflareState(workerUrl, apiCode);
  const remoteProfiles = remote.profiles || {};
  const profileId = await getActiveProfileId();
  if (!Object.prototype.hasOwnProperty.call(remoteProfiles, profileId)) {
    throw new Error(
      `Cloud does not have the ${profileId} profile yet. Push from the source device first.`,
    );
  }

  const cloudProfile = remoteProfiles[profileId];
  const inspected = await inspectCloudProfile(cloudProfile, profileId);
  if (inspected.error) {
    throw inspected.error;
  }

  if (force !== true) {
    // Guard against destructive overwrites: pulling replaces the whole
    // local profile state, so require an explicit confirmation when this
    // device has local session data that differs from the cloud.
    const localState = await getState();
    const localData = stateSessionDataCount(localState);
    if (localData > 0 && !cloudSitesMatch(localState, inspected.profile)) {
      throw new Error(
        "NEEDS_CONFIRMATION:Pull overwrites " +
          localData +
          " saved session item(s) on this device. Run pull again to confirm the overwrite.",
      );
    }
    if (await isCloudProfileRollback(profileId, inspected.profile)) {
      throw new Error(
        "NEEDS_CONFIRMATION:The cloud profile is older than data this device already synced (possible rollback). Run pull again to accept it anyway.",
      );
    }
  }

  const targetState = await applyDecodedCloudProfile(
    profileId,
    inspected.profile,
  );

  const nextRevision = Number.isSafeInteger(remote.revision)
    ? remote.revision
    : 0;
  await markSyncReady(profileId, nextRevision);
  await rememberSyncBaseline(
    profileId,
    cloudProfile,
    cloudProfileSeq(inspected.profile),
  );

  return { ok: true, revision: nextRevision, state: targetState };
}

async function cloudflarePush(workerUrl, apiCode, force = false) {
  if (!workerUrl || !apiCode) {
    const creds = await chrome.storage.local.get(SYNC_WORKER_URL_KEY);
    workerUrl = creds[SYNC_WORKER_URL_KEY] || DEFAULT_WORKER_URL;
    apiCode = await getSyncApiCode();
  }

  if (!workerUrl || !apiCode) {
    throw new Error("Worker URL and API Code must be configured first");
  }

  const profileId = await getActiveProfileId();
  const currentState = await getState();
  const profiles = await getProfiles();
  profiles[profileId] = { sites: currentState.sites };
  await saveProfiles(profiles);

  // Learn the cloud revision and detect divergence BEFORE writing so a
  // stale/unknown local revision can never silently clobber newer cloud
  // data. The actual overwrite requires force=true (user confirmation).
  const remote = await fetchCloudflareState(workerUrl, apiCode);
  const remoteRevision = Number.isSafeInteger(remote.revision)
    ? remote.revision
    : 0;
  const remoteProfiles = remote.profiles || {};

  let remoteSeq = 0;
  if (Object.prototype.hasOwnProperty.call(remoteProfiles, profileId)) {
    const cloudProfile = remoteProfiles[profileId];
    const inspected = await inspectCloudProfile(cloudProfile, profileId);
    remoteSeq = cloudProfileSeq(inspected.profile);
    // Only another device's push makes the cloud copy "newer"; the
    // revision is shared by every profile, so compare this profile's own
    // fingerprint with the copy this device last synced.
    if (
      force !== true &&
      !(await cloudProfileUnchangedSinceLastSync(
        profileId,
        cloudProfile,
        remoteRevision,
      )) &&
      !(inspected.profile && cloudSitesMatch(currentState, inspected.profile))
    ) {
      throw new Error(
        "NEEDS_CONFIRMATION:Push overwrites the newer cloud profile (revision " +
          remoteRevision +
          ") with this device's data. Run push again to confirm.",
      );
    }
  }

  const seq =
    Math.max(
      baselineSeq((await getSyncBaselines())[profileId]),
      remoteSeq,
    ) + 1;
  const transportProfile = {
    encrypted: await encryptSyncPayload(
      JSON.stringify(await buildCloudProfile(currentState.sites, seq)),
      { profileId, remoteProfiles },
    ),
  };

  const updated = await putCloudflareProfile(
    workerUrl,
    apiCode,
    profileId,
    transportProfile,
    remoteRevision,
  );
  const nextRevision = Number.isSafeInteger(updated.revision)
    ? updated.revision
    : remoteRevision + 1;

  await markSyncReady(profileId, nextRevision);
  await rememberSyncBaseline(profileId, transportProfile, seq);

  return { ok: true, revision: nextRevision };
}

async function buildCloudProfile(sites, seq) {
  const profile = {
    sites,
    settings: {
      [SYNC_SITE_VOLUMES_KEY]: await getDomainVolumes(),
    },
  };
  if (Number.isSafeInteger(seq)) {
    profile.syncSeq = seq;
  }
  return profile;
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
  await saveProfiles(profiles);
  // The working state belongs to the active profile only; never write
  // another profile's sites into it.
  if ((await getActiveProfileId()) === profileId) {
    await chrome.storage.local.set({ [STORAGE_KEY]: { sites: targetSites } });
  }

  const settings = profile?.settings;
  if (
    settings &&
    Object.prototype.hasOwnProperty.call(settings, SYNC_SITE_VOLUMES_KEY)
  ) {
    await replaceDomainVolumes(settings[SYNC_SITE_VOLUMES_KEY]);
  }
  return { sites: targetSites };
}

async function decryptCloudProfile(remoteProfile, profileId) {
  if (
    !remoteProfile ||
    typeof remoteProfile.encrypted !== "string" ||
    !remoteProfile.encrypted
  ) {
    // Profiles pushed by very old versions were plaintext JSON. Once this
    // device holds sync keys, plaintext can only come from someone other
    // than our own devices, so it is never applied.
    if (await hasSyncEncryptionKey()) {
      throw new Error(
        "The cloud profile is not end-to-end encrypted, so it was not applied. Push from a trusted device to replace it.",
      );
    }
    return remoteProfile || {};
  }
  const plaintext = await decryptSyncPayload(remoteProfile.encrypted, {
    profileId,
  });
  let parsed;
  try {
    parsed = JSON.parse(plaintext);
  } catch {
    throw new Error("Decrypted cloud session data is corrupted.");
  }
  return parsed && typeof parsed === "object" ? parsed : {};
}

// Counts saved cookies and web storage entries so destructive sync actions
// can warn the user before replacing local data.
function stateSessionDataCount(state) {
  const sites = Array.isArray(state?.sites) ? state.sites : [];
  let total = 0;
  sites.forEach((site) => {
    const sessions = Array.isArray(site?.sessions) ? site.sessions : [];
    sessions.forEach((session) => {
      total += Array.isArray(session?.cookies) ? session.cookies.length : 0;
      total += Object.keys(session?.localStorage || {}).length;
      total += Object.keys(session?.sessionStorage || {}).length;
    });
  });
  return total;
}
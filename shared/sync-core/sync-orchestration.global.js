// Cloud sync orchestration shared by the two sync apps (session and pacs).
//
// Both apps move the same Worker state with the same rules: bootstrap on the
// first sync, an auto-sync loop that collapses local edits into one push,
// pull-before-push with 409 retries, per-profile readiness, baselines that
// detect "another device changed this profile", combined storage writes and
// status updates. That logic lives here once; each app keeps only what really
// differs in its own src/background.sync.js, which hands those bits to
// install() and then publishes the rest as globals.
//
// Classic script (no ES modules): importScripts() in a service worker, the
// pacs manifest script list and the vm test harnesses evaluate it in the same
// global scope as the app code, so the functions below reach the app globals
// (chrome, SYNC_* constants, getState, getProfiles, fetchCloudflareState,
// Split note: this entry file is loaded first. It owns the namespace
// bootstrap (create-if-absent on BrowsezSyncOrchestration) and the
// auto-sync/backoff/baselines seam. Siblings orchestration-bootstrap
// (bootstrap/pull/push) and orchestration-apply (apply/decrypt/install)
// attach to the same namespace and load immediately after this file;
// cross-file calls go through it at call time.
(function (root) {
  const ns = root.BrowsezSyncOrchestration || (root.BrowsezSyncOrchestration = {});

// Per-profile record of the last cloud copy this device pushed or pulled:
// { [profileId]: { fingerprint, seq } }. `fingerprint` (SHA-256 of the
// stored cloud profile) tells whether another device changed the profile
// since; `seq` is the highest syncSeq seen, used to refuse rollbacks.
const SYNC_BASELINES_KEY = "syncProfileBaselines";

// Opening the popup checks the cloud for changes made on other devices, at
// most once per SYNC_ON_OPEN_MIN_MS.
const SYNC_ON_OPEN_MIN_MS = 30000;
const SYNC_ON_OPEN_KEY = "syncOnOpenAt";

let autoSyncTimer = null;

// The app-specific half, filled in by install(). `getSyncApiCode` reads the
// API code from whatever storage this app keeps it in; the message is what
// auto-sync says when no code is stored.
const appHooks = {
  getSyncApiCode: null,
  apiCodeMissingMessage: "Auto sync paused: enter the API code in settings.",
};

async function getSyncApiCode() {
  return appHooks.getSyncApiCode();
}

async function persistSyncStatus(message, type = "") {
  await chrome.storage.local.set({
    [SYNC_STATUS_KEY]: message,
    [SYNC_STATUS_TYPE_KEY]: type,
  });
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

// chrome.storage.session is absent on some Android forks; fall back to an
// in-memory store for the popup-open throttle instead of throwing.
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

async function syncOnPopupOpen() {
  return runSerializedSync(async () => {
    const stored = await browsezSessionGet(SYNC_ON_OPEN_KEY);
    const last = stored?.[SYNC_ON_OPEN_KEY];
    if (Number.isFinite(last) && Date.now() - last < SYNC_ON_OPEN_MIN_MS) {
      return { action: "skipped" };
    }
    await browsezSessionSet({ [SYNC_ON_OPEN_KEY]: Date.now() });
    return (await runAutoSync()) || { action: "none" };
  });
}

async function runAutoSync() {
  if (await isAutoSyncInBackoff()) {
    return null;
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

    if (!workerUrl) return null;
    if (!apiCode) {
      if (Object.keys(readyProfiles).length) {
        await persistSyncStatus(appHooks.apiCodeMissingMessage, "warn");
      }
      return null;
    }

    if (readyProfiles[profileId] !== true) {
      const boot = await ns.cloudflareBootstrap(workerUrl, apiCode);
      if (boot.action === "pulled") {
        await persistSyncStatus(
          "Pulled cloud profile · " + syncStatusSuffix(boot.revision),
          "ok",
        );
        await clearAutoSyncBackoff();
        return boot;
      }
      if (boot.action === "skipped") {
        // Status already persisted by the bootstrap; local data was kept.
        return boot;
      }
    }
    const result = await syncActiveProfile(workerUrl, apiCode);
    const message =
      result.action === "pulled"
        ? "Pulled changes from another device · "
        : result.action === "pushed"
          ? "Auto sync succeeded · "
          : "Up to date · ";
    await persistSyncStatus(
      message + syncStatusSuffix(result.revision),
      "ok",
    );
    await clearAutoSyncBackoff();
    return result;
  } catch (err) {
    const message = String(err.message || "");
    if (message.startsWith("NEEDS_CONFIRMATION:")) {
      // The cloud profile moved ahead of this device; never auto-clobber.
      // Back off so subsequent edits/popup opens do not hammer the Worker.
      await markAutoSyncBackoff();
      await persistSyncStatus(
        "Cloud profile is newer. Use Push to overwrite it or Pull to review.",
        "warn",
      );
    } else if (ns.isSyncPassphraseError(err)) {
      // A wrong passphrase is a user-fixable mistake, not a reason to keep
      // retrying the same failing pull.
      await markAutoSyncBackoff();
      await persistSyncStatus(
        "Incorrect sync passphrase: the cloud profile was not applied. Fix the passphrase in settings, then pull again.",
        "err",
      );
    } else {
      await markAutoSyncBackoff();
      await persistSyncStatus(
        "Auto sync failed: " + (err.message || String(err)),
        "err",
      );
    }
    console.error("Auto sync error:", err);
    return null;
  }
}

// One auto-sync step for the active profile: push local edits, pull edits
// made on another device, and stop at a real conflict (both sides changed
// since the last sync), which cloudflarePush reports as NEEDS_CONFIRMATION.
async function syncActiveProfile(workerUrl, apiCode) {
  const profileId = await getActiveProfileId();
  const remote = await fetchCloudflareState(workerUrl, apiCode);
  const revision = Number.isSafeInteger(remote.revision)
    ? remote.revision
    : 0;
  const remoteProfiles = remote.profiles || {};
  const localChanged = await localProfileChangedSinceLastSync(profileId);

  if (Object.prototype.hasOwnProperty.call(remoteProfiles, profileId)) {
    const cloudProfile = remoteProfiles[profileId];
    const cloudChanged = !(await cloudProfileUnchangedSinceLastSync(
      profileId,
      cloudProfile,
      revision,
    ));
    if (cloudChanged && !localChanged) {
      const inspected = await ns.inspectCloudProfile(cloudProfile, profileId);
      if (inspected.error) {
        throw inspected.error;
      }
      if (await isCloudProfileRollback(profileId, inspected.profile)) {
        throw new Error(
          "NEEDS_CONFIRMATION:The cloud profile is older than data this device already synced.",
        );
      }
      const state = await ns.applyDecodedCloudProfile(
        profileId,
        inspected.profile,
      );
      await markSyncReady(profileId, revision);
      await rememberSyncBaseline(
        profileId,
        cloudProfile,
        cloudProfileSeq(inspected.profile),
      );
      return { action: "pulled", revision, state };
    }
    if (!cloudChanged && !localChanged) {
      return { action: "none", revision };
    }
  }

  const pushed = await ns.cloudflarePush(workerUrl, apiCode, false, remote);
  return { action: "pushed", revision: pushed.revision };
}

// Fingerprint of what a device syncs for its active profile: the sites and
// the per-site volumes.
async function localProfileFingerprint(sites, volumes) {
  return fingerprintCloudProfile({
    sites: sites ?? (await getState()).sites,
    volumes: volumes ?? (await getDomainVolumes()),
  });
}

// True when this device changed the profile since its last push or pull.
// Baselines written before this check existed count as changed, which
// keeps the old push-first behaviour for them.
async function localProfileChangedSinceLastSync(profileId) {
  const baseline = (await getSyncBaselines())[profileId];
  if (!baseline?.local) {
    return true;
  }
  return baseline.local !== (await localProfileFingerprint());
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

// `local` is the fingerprint of the local profile that matches this cloud
// copy; it defaults to the profile as stored now (right after a pull).
async function rememberSyncBaseline(profileId, cloudProfile, seq, local) {
  const baselines = await getSyncBaselines();
  baselines[profileId] = {
    fingerprint: await fingerprintCloudProfile(cloudProfile),
    seq: Number.isSafeInteger(seq) ? seq : 0,
    local: local || (await localProfileFingerprint()),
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
    return (
      baseline.fingerprint === (await fingerprintCloudProfile(cloudProfile))
    );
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

  ns.appHooks = appHooks;
  Object.assign(ns, { getSyncApiCode, persistSyncStatus, scheduleAutoSync, runSerializedSync, syncOnPopupOpen, runAutoSync, syncActiveProfile, localProfileFingerprint, localProfileChangedSinceLastSync, isAutoSyncInBackoff, markAutoSyncBackoff, clearAutoSyncBackoff, normalizeReadyProfiles, markSyncReady, getSyncBaselines, rememberSyncBaseline, baselineSeq, fingerprintCloudProfile, cloudProfileUnchangedSinceLastSync, cloudProfileSeq, isCloudProfileRollback });
})(typeof globalThis !== "undefined" ? globalThis : this);

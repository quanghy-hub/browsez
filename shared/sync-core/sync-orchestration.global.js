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
// encryptSyncPayload, ...) at call time, exactly like crypto.global.js does.
(function (root) {
  // Per-profile record of the last cloud copy this device pushed or pulled:
  // { [profileId]: { fingerprint, seq } }. `fingerprint` (SHA-256 of the
  // stored cloud profile) tells whether another device changed the profile
  // since; `seq` is the highest syncSeq seen, used to refuse rollbacks.
  const SYNC_BASELINES_KEY = "syncProfileBaselines";

  // Opening the popup checks the cloud for changes made on other devices, at
  // most once per SYNC_ON_OPEN_MIN_MS.
  const SYNC_ON_OPEN_MIN_MS = 30000;
  const SYNC_ON_OPEN_KEY = "syncOnOpenAt";

  // Every profile shares one cloud revision, so another device saving its
  // own profile can make this write a 409. The push re-reads the cloud and
  // tries again; a change to this profile still needs a confirmation.
  const PUSH_CONFLICT_RETRIES = 2;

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

  async function syncOnPopupOpen() {
    const stored = await chrome.storage.session.get(SYNC_ON_OPEN_KEY);
    const last = stored?.[SYNC_ON_OPEN_KEY];
    if (Number.isFinite(last) && Date.now() - last < SYNC_ON_OPEN_MIN_MS) {
      return { action: "skipped" };
    }
    await chrome.storage.session.set({ [SYNC_ON_OPEN_KEY]: Date.now() });
    return (await runAutoSync()) || { action: "none" };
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
        const boot = await cloudflareBootstrap(workerUrl, apiCode);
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
        await persistSyncStatus(
          "Cloud profile is newer. Use Push to overwrite it or Pull to review.",
          "warn",
        );
      } else if (isSyncPassphraseError(err)) {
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
        const inspected = await inspectCloudProfile(cloudProfile, profileId);
        if (inspected.error) {
          throw inspected.error;
        }
        if (await isCloudProfileRollback(profileId, inspected.profile)) {
          throw new Error(
            "NEEDS_CONFIRMATION:The cloud profile is older than data this device already synced.",
          );
        }
        const state = await applyDecodedCloudProfile(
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

    const pushed = await cloudflarePush(workerUrl, apiCode, false, remote);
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

  // A passphrase that does not open the cloud profile is reported as such:
  // it is never "local data was kept", which would hide the real problem.
  function isSyncPassphraseError(error) {
    return /passphrase/i.test(String(error?.message || error || ""));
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
      // Check the decryption error first: an unreadable cloud profile (wrong
      // passphrase, tampered blob) must never be reported as "kept local
      // data", which sends the user looking for the wrong problem.
      if (inspected.error) {
        throw inspected.error;
      }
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
        // Back off instead of hammering the Worker on every local edit while
        // the user has not pulled yet; a manual pull clears this.
        await markAutoSyncBackoff();
        return {
          ok: true,
          action: "skipped",
          revision: nextRevision,
          state: localState,
        };
      }
      if (await isCloudProfileRollback(profileId, inspected.profile)) {
        await persistSyncStatus(
          "Cloud profile is older than data this device already synced; kept local data. Pull manually to accept it.",
          "warn",
        );
        await markAutoSyncBackoff();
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
      // local profile state. A cloud copy older than what this device already
      // synced is checked first, because it is the more specific hazard.
      const localState = await getState();
      if (await isCloudProfileRollback(profileId, inspected.profile)) {
        throw new Error(
          "NEEDS_CONFIRMATION:The cloud profile is older than data this device already synced (possible rollback). Pull replaces this device's profile: this device has " +
            profileCountsLabel(profileDataCounts(localState)) +
            ", the cloud copy has " +
            profileCountsLabel(profileDataCounts(inspected.profile)) +
            ". Run pull again to accept it anyway.",
        );
      }
      if (
        stateSessionDataCount(localState) > 0 &&
        !cloudSitesMatch(localState, inspected.profile)
      ) {
        throw new Error(
          "NEEDS_CONFIRMATION:Pull replaces this device's profile with the cloud copy, so anything that exists only here is deleted. This device: " +
            profileCountsLabel(profileDataCounts(localState)) +
            ". Cloud: " +
            profileCountsLabel(profileDataCounts(inspected.profile)) +
            ". Run pull again to confirm the overwrite.",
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
    // A manual pull is the user's answer to a paused auto-sync.
    await clearAutoSyncBackoff();

    return { ok: true, revision: nextRevision, state: targetState };
  }

  async function cloudflarePush(
    workerUrl,
    apiCode,
    force = false,
    prefetched = null,
  ) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await cloudflarePushOnce(
          workerUrl,
          apiCode,
          force,
          attempt === 0 ? prefetched : null,
        );
      } catch (error) {
        if (error?.status !== 409 || attempt >= PUSH_CONFLICT_RETRIES) {
          throw error;
        }
      }
    }
  }

  async function cloudflarePushOnce(workerUrl, apiCode, force, prefetched) {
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
    const remote =
      prefetched || (await fetchCloudflareState(workerUrl, apiCode));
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
        !(
          inspected.profile && cloudSitesMatch(currentState, inspected.profile)
        )
      ) {
        throw new Error(
          "NEEDS_CONFIRMATION:Push replaces the cloud profile (revision " +
            remoteRevision +
            ") with this device's data, so anything that exists only in the cloud is deleted. Cloud: " +
            profileCountsLabel(profileDataCounts(inspected.profile)) +
            ". This device: " +
            profileCountsLabel(profileDataCounts(currentState)) +
            ". Run push again to confirm.",
        );
      }
    }

    const seq =
      Math.max(
        baselineSeq((await getSyncBaselines())[profileId]),
        remoteSeq,
      ) + 1;
    const cloudProfile = await buildCloudProfile(currentState.sites, seq);
    const transportProfile = {
      encrypted: await encryptSyncPayload(JSON.stringify(cloudProfile), {
        profileId,
        remoteProfiles,
      }),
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
    await rememberSyncBaseline(
      profileId,
      transportProfile,
      seq,
      await localProfileFingerprint(
        currentState.sites,
        cloudProfile.settings[SYNC_SITE_VOLUMES_KEY],
      ),
    );
    // A manual push is the user's answer to a paused auto-sync.
    await clearAutoSyncBackoff();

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
    // The profile list and the working state are written in a single set: two
    // sets leave a window where a killed worker keeps the old profile but the
    // new working state (or the other way round).
    const payload = { [PROFILES_KEY]: profiles };
    // The working state belongs to the active profile only; never write
    // another profile's sites into it.
    if ((await getActiveProfileId()) === profileId) {
      payload[STORAGE_KEY] = { sites: targetSites };
    }
    await chrome.storage.local.set(payload);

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

  // The names the app code and the test harnesses call in the shared global
  // scope. They are published by install() so background.state.js,
  // background.js, popup commands and the sync tests keep working unchanged.
  const globalApi = {
    getSyncApiCode,
    persistSyncStatus,
    scheduleAutoSync,
    runSerializedSync,
    syncOnPopupOpen,
    runAutoSync,
    syncActiveProfile,
    localProfileFingerprint,
    localProfileChangedSinceLastSync,
    isAutoSyncInBackoff,
    markAutoSyncBackoff,
    clearAutoSyncBackoff,
    normalizeReadyProfiles,
    markSyncReady,
    getSyncBaselines,
    rememberSyncBaseline,
    baselineSeq,
    fingerprintCloudProfile,
    cloudProfileUnchangedSinceLastSync,
    cloudProfileSeq,
    isCloudProfileRollback,
    inspectCloudProfile,
    cloudSitesMatch,
    isSyncPassphraseError,
    cloudflareBootstrap,
    cloudflarePull,
    cloudflarePush,
    buildCloudProfile,
    applyCloudProfile,
    applyDecodedCloudProfile,
    decryptCloudProfile,
    stateSessionDataCount,
    profileDataCounts,
    profileCountsLabel,
  };

  // Called once by the app's src/background.sync.js, which supplies the parts
  // that differ between apps:
  // - getSyncApiCode: reads (and migrates) the stored API code.
  // - apiCodeMissingMessage: what auto-sync says when no code is stored.
  function install(config = {}) {
    if (typeof config.getSyncApiCode !== "function") {
      throw new Error("Sync orchestration needs an API code loader.");
    }
    appHooks.getSyncApiCode = config.getSyncApiCode;
    if (config.apiCodeMissingMessage) {
      appHooks.apiCodeMissingMessage = config.apiCodeMissingMessage;
    }
    Object.keys(globalApi).forEach((name) => {
      root[name] = globalApi[name];
    });
  }

  root.BrowsezSyncOrchestration = { install };
})(typeof globalThis !== "undefined" ? globalThis : this);

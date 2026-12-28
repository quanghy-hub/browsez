// Bootstrap/pull/push seam, split from sync-orchestration.global.js.
// Loaded immediately after sync-orchestration.global.js; cross-file calls
// go through BrowsezSyncOrchestration at call time.
(function (root) {
  const ns = root.BrowsezSyncOrchestration || (root.BrowsezSyncOrchestration = {});

  // Every profile shares one cloud revision, so another device saving its
  // own profile can make this write a 409. The push re-reads the cloud and
  // tries again; a change to this profile still needs a confirmation.
  const PUSH_CONFLICT_RETRIES = 2;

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
    const inspected = await ns.inspectCloudProfile(cloudProfile, profileId);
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
    const localVolumes = typeof getDomainVolumes === "function" ? await getDomainVolumes() : undefined;
    if (
      ns.stateSessionDataCount(localState) > 0 &&
      !(inspected.profile && ns.cloudSitesMatch(localState, inspected.profile, localVolumes))
    ) {
      await ns.persistSyncStatus(
        "Cloud profile found; kept local data. Pull manually to overwrite.",
        "warn",
      );
      // Back off instead of hammering the Worker on every local edit while
      // the user has not pulled yet; a manual pull clears this.
      await ns.markAutoSyncBackoff();
      return {
        ok: true,
        action: "skipped",
        revision: nextRevision,
        state: localState,
      };
    }
    if (await ns.isCloudProfileRollback(profileId, inspected.profile)) {
      await ns.persistSyncStatus(
        "Cloud profile is older than data this device already synced; kept local data. Pull manually to accept it.",
        "warn",
      );
      await ns.markAutoSyncBackoff();
      return {
        ok: true,
        action: "skipped",
        revision: nextRevision,
        state: localState,
      };
    }

    const targetState = await ns.applyDecodedCloudProfile(
      profileId,
      inspected.profile,
    );
    await ns.markSyncReady(profileId, nextRevision);
    await ns.rememberSyncBaseline(
      profileId,
      cloudProfile,
      ns.cloudProfileSeq(inspected.profile),
    );
    return {
      ok: true,
      action: "pulled",
      revision: nextRevision,
      state: targetState,
    };
  }

  await ns.markSyncReady(profileId, nextRevision);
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
  const inspected = await ns.inspectCloudProfile(cloudProfile, profileId, {
    allowOlderSeq: force === true,
  });
  if (inspected.error) {
    if (
      force !== true &&
      /older than this device's last sync \(replayed\)/i.test(String(inspected.error?.message || ""))
    ) {
      throw new Error(
        "NEEDS_CONFIRMATION:The cloud profile is older than data this device already synced (possible rollback). Run pull again to accept it anyway.",
      );
    }
    throw inspected.error;
  }

  if (force !== true) {
    // Guard against destructive overwrites: pulling replaces the whole
    // local profile state. A cloud copy older than what this device already
    // synced is checked first, because it is the more specific hazard.
    const localState = await getState();
    const localVolumes = typeof getDomainVolumes === "function" ? await getDomainVolumes() : undefined;
    if (await ns.isCloudProfileRollback(profileId, inspected.profile)) {
      throw new Error(
        "NEEDS_CONFIRMATION:The cloud profile is older than data this device already synced (possible rollback). Pull replaces this device's profile: this device has " +
          ns.profileCountsLabel(ns.profileDataCounts(localState)) +
          ", the cloud copy has " +
          ns.profileCountsLabel(ns.profileDataCounts(inspected.profile)) +
          ". Run pull again to accept it anyway.",
      );
    }
    if (
      ns.stateSessionDataCount(localState) > 0 &&
      !ns.cloudSitesMatch(localState, inspected.profile, localVolumes)
    ) {
      throw new Error(
        "NEEDS_CONFIRMATION:Pull replaces this device's profile with the cloud copy, so anything that exists only here is deleted. This device: " +
          ns.profileCountsLabel(ns.profileDataCounts(localState)) +
          ". Cloud: " +
          ns.profileCountsLabel(ns.profileDataCounts(inspected.profile)) +
          ". Run pull again to confirm the overwrite.",
      );
    }
  }

  const targetState = await ns.applyDecodedCloudProfile(
    profileId,
    inspected.profile,
  );

  const nextRevision = Number.isSafeInteger(remote.revision)
    ? remote.revision
    : 0;
  await ns.markSyncReady(profileId, nextRevision);
  await ns.rememberSyncBaseline(
    profileId,
    cloudProfile,
    ns.cloudProfileSeq(inspected.profile),
  );
  // A manual pull is the user's answer to a paused auto-sync.
  await ns.clearAutoSyncBackoff();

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
        // Never carry force=true across a 409 conflict: the cloud moved after
        // the user confirmed the prior revision, so re-confirm instead of
        // silently overwriting unseen changes.
        attempt === 0 ? force : false,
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
    apiCode = await ns.getSyncApiCode();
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
    const inspected = await ns.inspectCloudProfile(cloudProfile, profileId);
    if (inspected.error) {
      throw inspected.error;
    }
    remoteSeq = ns.cloudProfileSeq(inspected.profile);
    const localVolumes = typeof getDomainVolumes === "function" ? await getDomainVolumes() : undefined;
    // Only another device's push makes the cloud copy "newer"; the
    // revision is shared by every profile, so compare this profile's own
    // fingerprint with the copy this device last synced.
    if (
      force !== true &&
      !(await ns.cloudProfileUnchangedSinceLastSync(
        profileId,
        cloudProfile,
        remoteRevision,
      )) &&
      !(
        inspected.profile && ns.cloudSitesMatch(currentState, inspected.profile, localVolumes)
      )
    ) {
      throw new Error(
        "NEEDS_CONFIRMATION:Push replaces the cloud profile (revision " +
          remoteRevision +
          ") with this device's data, so anything that exists only in the cloud is deleted. Cloud: " +
          ns.profileCountsLabel(ns.profileDataCounts(inspected.profile)) +
          ". This device: " +
          ns.profileCountsLabel(ns.profileDataCounts(currentState)) +
          ". Run push again to confirm.",
      );
    }
  }

  const seq =
    Math.max(
      ns.baselineSeq((await ns.getSyncBaselines())[profileId]),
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

  await ns.markSyncReady(profileId, nextRevision);
  await ns.rememberSyncBaseline(
    profileId,
    transportProfile,
    seq,
    await ns.localProfileFingerprint(
      currentState.sites,
      cloudProfile.settings[SYNC_SITE_VOLUMES_KEY],
    ),
  );
  // A manual push is the user's answer to a paused auto-sync.
  await ns.clearAutoSyncBackoff();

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

  Object.assign(ns, { cloudflareBootstrap, cloudflarePull, cloudflarePush, cloudflarePushOnce, buildCloudProfile });
})(typeof globalThis !== "undefined" ? globalThis : this);

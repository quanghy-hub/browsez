if (typeof importScripts === "function") {
  importScripts(
    "shared/foundation-kit/index.global.js",
    "shared/url-kit/index.global.js",
    "shared/offscreen-runtime/index.global.js",
    "shared.js",
    "shared/sync-core/client.global.js",
    "background.constants.js",
    "background.state.js",
    "background.audio-state.js",
    "background.sync-api.js",
    "background.crypto.js",
    "background.sync.js",
    "background.tabs.js",
    "background.cookies.js",
    "background.storage.js",
    "background.browser.js",
    "background.session.js",
    "background.pacs.js",
    "background.audio.js",
  );
}

// Commands that mutate site/session state go through the serialization
// queue; read-only commands run immediately.
const MUTATING_COMMANDS = new Set([
  "addSite",
  "removeSite",
  "addSession",
  "removeSession",
  "restoreSession",
  "renameSession",
  "saveSession",
  "applySession",
  "setPacsViewerTabsEnabled",
  "switchProfile",
  "cloudflareVerify",
  "cloudflarePull",
  "cloudflarePush",
]);

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target === AUDIO_OFFSCREEN_TARGET) {
    return false;
  }
  const work = MUTATING_COMMANDS.has(message?.type)
    ? queueStateMutation(() => handleMessage(message, sender))
    : handleMessage(message, sender);
  work
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) =>
      sendResponse({ ok: false, error: error.message || String(error) }),
    );
  return true;
});

async function handleMessage(message, sender) {
  switch (message?.type) {
    case "getState":
      return getState();
    case "getActiveTabInfo":
      return getActiveTabInfo();
    case "getAudioVolumeState":
      return getAudioVolumeState();
    case "getPageAudioState":
      return getPageAudioState(sender);
    case "setTabVolume":
      return queueAudioMutation(() => setTabVolume(message.volume));
    case "setDomainVolume":
      return queueAudioMutation(() => setDomainVolume(message.volume));
    case "addSite":
      return addSite(message.input);
    case "removeSite":
      return removeSite(message.siteId);
    case "addSession":
      return addSession(message.siteId);
    case "removeSession":
      return removeSession(message.siteId, message.slot);
    case "restoreSession":
      return restoreSession(
        message.siteId,
        message.slot,
        message.session,
        message.activeSlot,
      );
    case "renameSession":
      return renameSession(message.siteId, message.slot, message.name);
    case "saveSession":
      return saveSession(message.siteId, message.slot);
    case "applySession":
      return applySession(message.siteId, message.slot, message.targetMode);
    case "getPacsViewerConfig":
      return getPacsViewerConfig(
        message.pageUrl || sender?.url || sender?.tab?.url || "",
      );
    case "setPacsViewerTabsEnabled":
      return setPacsViewerTabsEnabled(message.siteId, message.enabled);
    case "switchProfile":
      return switchProfile(message.profileId);
    case "cloudflareVerify":
      return cloudflareBootstrap(message.workerUrl, message.apiCode);
    case "cloudflarePull":
      return cloudflarePull(
        message.workerUrl,
        message.apiCode,
        message.force === true,
      );
    case "cloudflarePush":
      return cloudflarePush(
        message.workerUrl,
        message.apiCode,
        message.force === true,
      );
    case "getActiveProfileId":
      return getActiveProfileId();
    case "getSyncCryptoState":
      return getSyncCryptoState();
    case "setSyncPassphrase": {
      const result = await setSyncPassphrase(message.passphrase, message.mode);
      // A newly active (or rotated) record must reach the cloud quickly so
      // other devices can adopt it; the next auto-sync re-encrypts and
      // pushes the current profile.
      if (result.passphraseActive) {
        scheduleAutoSync();
      }
      return result;
    }
    case "clearSyncPassphrase":
      return clearSyncPassphrase();
    default:
      throw new Error("Unknown command.");
  }
}

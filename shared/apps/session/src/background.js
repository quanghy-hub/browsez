if (typeof importScripts === "function") {
  importScripts(
    "shared/foundation-kit/index.global.js",
    "shared/url-kit/index.global.js",
    "shared/offscreen-runtime/index.global.js",
    "shared.js",
    "shared/sync-core/client.global.js",
    "shared/sync-core/crypto.global.js",
    "shared/sync-core/crypto-keys.global.js",
    "shared/sync-core/crypto-envelope.global.js",
    "shared/sync-core/crypto-adopt.global.js",
    "pacs-core-config.js",
    "shared/pacs-core/background.constants.js",
    "background.state.js",
    "shared/pacs-core/background.audio-state.js",
    "background.sync-api.js",
    "shared/sync-core/sync-orchestration.global.js",
    "shared/sync-core/orchestration-bootstrap.global.js",
    "shared/sync-core/orchestration-apply.global.js",
    "background.sync.js",
    "shared/pacs-core/background.tabs.js",
    "background.cookies.js",
    "background.storage.js",
    "shared/pacs-core/background.browser.js",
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
  "restoreSite",
  "addSession",
  "removeSession",
  "restoreSession",
  "renameSession",
  "replaceSession",
  "saveSession",
  "applySession",
  "restoreSwitchBackup",
  "setPacsViewerTabsEnabled",
  "switchProfile",
  "cloudflareVerify",
  "cloudflarePull",
  "cloudflarePush",
  "cloudflareRestoreBackup",
  "syncOnOpen",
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

// With the API code kept across restarts, pick up changes made on other
// devices while this browser was closed.
chrome.runtime.onStartup?.addListener(() => scheduleAutoSync());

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
    case "restoreSite":
      return restoreSite(message.site, message.index);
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
    case "replaceSession":
      return replaceSession(
        message.siteId,
        message.slot,
        message.session,
        message.activeSlot,
      );
    case "saveSession":
      return saveSession(message.siteId, message.slot);
    case "applySession":
      return applySession(message.siteId, message.slot, message.targetMode);
    case "restoreSwitchBackup":
      return restoreSwitchBackup(message.siteId);
    case "getPacsViewerConfig":
      return getPacsViewerConfig(
        message.pageUrl || sender?.url || sender?.tab?.url || "",
      );
    case "setPacsViewerTabsEnabled":
      return setPacsViewerTabsEnabled(message.siteId, message.enabled);
    case "setPacsTouchScrollSpeed":
      return setPacsTouchScrollSpeed(message.speed);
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
    case "cloudflareRestoreBackup":
      return cloudflareRestoreBackup(
        message.workerUrl,
        message.apiCode,
        message.slot,
        message.confirm === true,
      );
    case "syncOnOpen":
      return syncOnPopupOpen();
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

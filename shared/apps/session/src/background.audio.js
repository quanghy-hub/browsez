const AUDIO_OFFSCREEN_PATH = "src/shared/pacs-core/audio.offscreen.html";
const AUDIO_CONTENT_SCRIPT_PATH = "src/shared/pacs-core/content.audio.js";

// chrome.storage.session is absent on some Android forks; fall back to an
// in-memory store so tab-volume overrides keep working for this SW's
// lifetime instead of throwing (identical helpers in sibling files).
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

let audioOffscreenCreation = null;
let audioMutationQueue = Promise.resolve();

// The audio content script is injected programmatically (the manifest no
// longer declares content scripts) so it only runs on sites where the user
// granted access or where activeTab applies. Safe to call repeatedly; the
// script itself is idempotent.
async function ensureAudioContentScript(tabId) {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [AUDIO_CONTENT_SCRIPT_PATH],
    });
  } catch {
    // Restricted pages or hosts without granted permission are skipped.
  }
}

function queueAudioMutation(operation) {
  const result = audioMutationQueue.then(operation, operation);
  audioMutationQueue = result.catch(() => {});
  return result;
}

async function getAudioVolumeState() {
  const tab = await getActiveTab();
  const normalized = normalizeSiteInput(tab.url);
  if (!normalized) {
    return unsupportedAudioState();
  }
  const state = await readAudioVolumeState(tab.id, normalized.host);
  if (state.effectiveVolume === AUDIO_DEFAULT_VOLUME && !state.hasTabOverride) {
    // Normal volume needs no audio content script (and its permanent
    // MutationObserver) just to open the popup — only a leftover boosted
    // capture in this tab has to be released. Mirrors syncTabAudioState.
    await applyAudioCapture(state).catch(() => {});
    return { ...state, supported: true, captureActive: false, error: "" };
  }
  await ensureAudioContentScript(tab.id);
  return activateAudioVolumeState(state);
}

async function getPageAudioState(sender) {
  const tab = sender?.tab;
  const normalized = normalizeSiteInput(tab?.url);
  if (!tab?.id || !normalized) {
    return unsupportedAudioState();
  }
  return readAudioVolumeState(tab.id, normalized.host);
}

async function activateAudioVolumeState(state) {
  await notifyContentAudioState(state);
  try {
    const capture = await applyAudioCapture(state);
    return {
      ...state,
      supported: true,
      captureActive: capture.active,
      error: "",
    };
  } catch (error) {
    return {
      ...state,
      supported: true,
      captureActive: false,
      error: error.message || String(error),
    };
  }
}

async function setTabVolume(volume) {
  const { tab, host } = await requireAudioTab();
  const normalizedVolume = normalizeAudioInputVolume(volume);
  const overrides = await getTabVolumeOverrides();
  if (normalizedVolume === AUDIO_DEFAULT_VOLUME) {
    delete overrides[tab.id];
  } else {
    overrides[tab.id] = normalizedVolume;
  }
  await browsezSessionSet({ [AUDIO_TAB_OVERRIDES_KEY]: overrides });
  const state = await readAudioVolumeState(tab.id, host);
  return activateAudioVolumeState(state);
}

async function setDomainVolume(volume) {
  const { tab, host } = await requireAudioTab();
  const normalizedVolume = normalizeAudioInputVolume(volume);
  const domainVolumes = await getDomainVolumes();
  if (normalizedVolume === AUDIO_DEFAULT_VOLUME) {
    delete domainVolumes[host];
  } else {
    domainVolumes[host] = normalizedVolume;
  }
  await chrome.storage.local.set({ [AUDIO_DOMAIN_VOLUMES_KEY]: domainVolumes });
  await updateDomainAudioTabs(host);
  scheduleAutoSync();

  const state = await readAudioVolumeState(tab.id, host);
  return activateAudioVolumeState(state);
}

async function ensureAudioCapture(tabId, volume) {
  if (!chrome.offscreen || !chrome.tabCapture?.getMediaStreamId) {
    return { active: false };
  }
  await ensureAudioOffscreenDocument();
  const updated = await sendAudioOffscreen("audio.set", { tabId, volume });
  if (updated.active) {
    return updated;
  }
  const streamId = await chrome.tabCapture.getMediaStreamId({
    targetTabId: tabId,
  });
  return sendAudioOffscreen("audio.ensure", { tabId, streamId, volume });
}

// Above 100% the offscreen processor boosts the captured stream; at or
// below 100% the content script alone is enough, so any active capture is
// released — otherwise Chrome keeps showing the tab-recording indicator.
async function applyAudioCapture(state) {
  if (state.effectiveVolume > 100) {
    return ensureAudioCapture(state.tabId, state.captureVolume);
  }
  if (await hasAudioOffscreenDocument()) {
    await sendAudioOffscreen("audio.stop", { tabId: state.tabId }).catch(
      () => {},
    );
  }
  return { active: false };
}

async function ensureAudioOffscreenDocument() {
  if (!chrome.offscreen?.createDocument) {
    return;
  }
  if (globalThis.BrowsezOffscreen?.ensureOffscreenDocument) {
    return globalThis.BrowsezOffscreen.ensureOffscreenDocument({
      url: AUDIO_OFFSCREEN_PATH,
      reasons: ["USER_MEDIA"],
      justification: "Route captured tab audio through a per-tab volume control.",
    });
  }
  if (await hasAudioOffscreenDocument()) {
    return;
  }
  if (!audioOffscreenCreation) {
    audioOffscreenCreation = chrome.offscreen
      .createDocument({
        url: AUDIO_OFFSCREEN_PATH,
        reasons: ["USER_MEDIA"],
        justification:
          "Route captured tab audio through a per-tab volume control.",
      })
      .finally(() => {
        audioOffscreenCreation = null;
      });
  }
  await audioOffscreenCreation;
}

async function hasAudioOffscreenDocument() {
  if (globalThis.BrowsezOffscreen?.hasOffscreenDocument) {
    return globalThis.BrowsezOffscreen.hasOffscreenDocument({ url: AUDIO_OFFSCREEN_PATH });
  }
  if (!chrome.offscreen || !chrome.runtime?.getContexts) {
    return false;
  }
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [chrome.runtime.getURL(AUDIO_OFFSCREEN_PATH)],
    });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

async function sendAudioOffscreen(type, payload) {
  const response = await chrome.runtime.sendMessage({
    target: AUDIO_OFFSCREEN_TARGET,
    type,
    ...payload,
  });
  if (!response?.ok) {
    throw new Error(response?.error || "Audio processor command failed.");
  }
  return response.data;
}

async function notifyContentAudioState(state) {
  await chrome.tabs
    .sendMessage(state.tabId, {
      target: "audio-content",
      type: "audio.apply",
      state: {
        domainVolume: state.domainVolume,
        tabVolume: state.tabVolume,
        effectiveVolume: state.effectiveVolume,
        contentVolume: state.contentVolume,
      },
    })
    .catch(() => {});
}

async function updateDomainAudioTabs(host) {
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.map(async (tab) => {
      const normalized = normalizeSiteInput(tab.url);
      if (!tab.id || normalized?.host !== host) {
        return;
      }
      await ensureAudioContentScript(tab.id);
      const state = await readAudioVolumeState(tab.id, host);
      await notifyContentAudioState(state);
      await applyAudioCapture(state).catch(() => {});
    }),
  );
}

async function syncTabAudioState(tabId, url) {
  const normalized = normalizeSiteInput(url);
  if (!normalized) {
    return;
  }
  const state = await readAudioVolumeState(tabId, normalized.host);
  if (state.effectiveVolume === AUDIO_DEFAULT_VOLUME && !state.hasTabOverride) {
    // A page at normal volume needs no script; only a capture left over
    // from a boosted page in this tab has to be released.
    await applyAudioCapture(state).catch(() => {});
    return;
  }
  await ensureAudioContentScript(tabId);
  await notifyContentAudioState(state);
  await applyAudioCapture(state).catch(() => {});
}

async function removeAudioTab(tabId) {
  const overrides = await getTabVolumeOverrides();
  if (Object.prototype.hasOwnProperty.call(overrides, tabId)) {
    delete overrides[tabId];
    await browsezSessionSet({ [AUDIO_TAB_OVERRIDES_KEY]: overrides });
  }
  if (await hasAudioOffscreenDocument()) {
    await sendAudioOffscreen("audio.stop", { tabId });
  }
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url) {
    syncTabAudioState(tabId, changeInfo.url).catch(() => {});
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  queueAudioMutation(() => removeAudioTab(tabId)).catch(() => {});
});

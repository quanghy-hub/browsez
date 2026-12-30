const AUDIO_DOMAIN_VOLUMES_KEY = "audioDomainVolumes";
const AUDIO_TAB_OVERRIDES_KEY = "audioTabOverrides";
const AUDIO_DEFAULT_VOLUME = 100;
const AUDIO_MIN_VOLUME = 0;
const AUDIO_MAX_INPUT_VOLUME = 200;
const AUDIO_MAX_EFFECTIVE_VOLUME = 400;

async function readAudioVolumeState(tabId, host) {
  const [domainVolumes, overrides] = await Promise.all([
    getDomainVolumes(),
    getTabVolumeOverrides(),
  ]);
  const domainVolume = normalizeAudioInputVolume(domainVolumes[host]);
  const hasTabOverride = Object.prototype.hasOwnProperty.call(overrides, tabId);
  const tabVolume = hasTabOverride
    ? normalizeAudioInputVolume(overrides[tabId])
    : AUDIO_DEFAULT_VOLUME;
  const effectiveVolume = normalizeEffectiveAudioVolume(
    (domainVolume * tabVolume) / 100,
  );
  return {
    supported: true,
    captureActive: false,
    error: "",
    host,
    tabId,
    domainVolume,
    tabVolume,
    hasTabOverride,
    effectiveVolume,
    contentVolume: Math.min(effectiveVolume, 100),
    captureVolume: Math.max(effectiveVolume, 100),
  };
}

async function requireAudioTab() {
  const tab = await getActiveTab();
  const normalized = normalizeSiteInput(tab.url);
  if (!normalized) {
    throw new Error("Open an http or https page to control its audio.");
  }
  return { tab, host: normalized.host };
}

function unsupportedAudioState() {
  return {
    supported: false,
    captureActive: false,
    error: "Open an http or https page to control its audio.",
    host: "",
    tabId: null,
    domainVolume: AUDIO_DEFAULT_VOLUME,
    tabVolume: AUDIO_DEFAULT_VOLUME,
    hasTabOverride: false,
    effectiveVolume: AUDIO_DEFAULT_VOLUME,
    contentVolume: AUDIO_DEFAULT_VOLUME,
    captureVolume: AUDIO_DEFAULT_VOLUME,
  };
}

function normalizeAudioInputVolume(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return AUDIO_DEFAULT_VOLUME;
  }
  return clampRoundedAudioVolume(numeric, AUDIO_MAX_INPUT_VOLUME);
}

function normalizeEffectiveAudioVolume(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return AUDIO_DEFAULT_VOLUME;
  }
  return clampRoundedAudioVolume(numeric, AUDIO_MAX_EFFECTIVE_VOLUME);
}

function clampRoundedAudioVolume(value, maximum) {
  return Math.min(maximum, Math.max(AUDIO_MIN_VOLUME, Math.round(value)));
}

async function getDomainVolumes() {
  const stored = await chrome.storage.local.get(AUDIO_DOMAIN_VOLUMES_KEY);
  return normalizeDomainVolumeMap(stored[AUDIO_DOMAIN_VOLUMES_KEY]);
}

// chrome.storage.session is absent on some Android forks; fall back to an
// in-memory store (identical helpers in the app background files).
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

async function getTabVolumeOverrides() {
  const stored = await browsezSessionGet(AUDIO_TAB_OVERRIDES_KEY);
  return normalizeTabVolumeOverrideMap(stored[AUDIO_TAB_OVERRIDES_KEY]);
}

function normalizeTabVolumeOverrideMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const normalized = {};
  Object.entries(value).forEach(([tabId, value]) => {
    const volume = normalizeAudioInputVolume(value);
    if (volume !== AUDIO_DEFAULT_VOLUME) {
      normalized[tabId] = volume;
    }
  });
  return normalized;
}

function normalizeDomainVolumeMap(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const normalized = {};
  Object.entries(value).forEach(([host, value]) => {
    const site = normalizeSiteInput(`https://${host}`);
    const volume = normalizeAudioInputVolume(value);
    if (site?.host === host.toLowerCase() && volume !== AUDIO_DEFAULT_VOLUME) {
      normalized[site.host] = volume;
    }
  });
  return normalized;
}

async function replaceDomainVolumes(value) {
  const previous = await getDomainVolumes();
  const next = normalizeDomainVolumeMap(value);
  await chrome.storage.local.set({ [AUDIO_DOMAIN_VOLUMES_KEY]: next });

  const affectedHosts = new Set([
    ...Object.keys(previous),
    ...Object.keys(next),
  ]);
  await Promise.all(
    [...affectedHosts].map((host) => updateDomainAudioTabs(host)),
  );
  return next;
}

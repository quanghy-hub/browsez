import { DEFAULT_PROFILE_ID } from '../shared/constants/home-defaults.js';
import { STORAGE_KEYS } from '../shared/constants/storage-keys.js';
import { normalizeWorkerUrl } from './sync-api.js';

// Personal defaults live in an optional git-ignored file so they never leak
// into a published build. Copy worker-config.local.example.js to enable them.
export const DEFAULT_WORKER_URL = '';
const PROFILE_IDS = ['macbook', 'mobile'];
const DEFAULT_SYNC_DELAY_SECONDS = 5;
const MIN_SYNC_DELAY_SECONDS = 1;
const MAX_SYNC_DELAY_SECONDS = 3600;

function normalizeDelaySeconds(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return DEFAULT_SYNC_DELAY_SECONDS;
  return Math.min(MAX_SYNC_DELAY_SECONDS, Math.max(MIN_SYNC_DELAY_SECONDS, Math.round(parsed)));
}

// Status text is persisted so a freshly opened new tab can show the last
// sync outcome. Skip identical writes (e.g. repeated background pulls) to
// keep chrome.storage.local write churn low.
const lastPersistedStatus = { sync: null, verify: null };

export function setSyncStatus(dom, msg, type = '') {
  dom.syncStatus.textContent = msg;
  dom.syncStatus.className = 'sync-status' + (type ? ' ' + type : '');
  if (lastPersistedStatus.sync === msg + '\u0000' + type) return;
  lastPersistedStatus.sync = msg + '\u0000' + type;
  chrome.storage.local.set({
    [STORAGE_KEYS.syncStatus]: msg,
    [STORAGE_KEYS.syncStatusType]: type
  });
}

export function setVerifyStatus(dom, msg, type = '') {
  if (!dom.syncVerifyStatus) return;
  dom.syncVerifyStatus.textContent = msg;
  dom.syncVerifyStatus.className = 'sync-status' + (type ? ' ' + type : '');
  if (lastPersistedStatus.verify === msg + '\u0000' + type) return;
  lastPersistedStatus.verify = msg + '\u0000' + type;
  chrome.storage.local.set({
    [STORAGE_KEYS.syncVerifyStatus]: msg,
    [STORAGE_KEYS.syncVerifyStatusType]: type
  });
}

function readStorage(keys) {
  return new Promise((resolve) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime?.lastError || !result || typeof result !== 'object') {
        resolve({});
        return;
      }
      resolve(result);
    });
  });
}

export async function loadSavedSyncStatuses(dom) {
  const result = await readStorage([
    STORAGE_KEYS.syncStatus,
    STORAGE_KEYS.syncStatusType,
    STORAGE_KEYS.syncVerifyStatus,
    STORAGE_KEYS.syncVerifyStatusType
  ]);
  if (result[STORAGE_KEYS.syncStatus]) {
    dom.syncStatus.textContent = result[STORAGE_KEYS.syncStatus];
    dom.syncStatus.className =
      'sync-status' +
      (result[STORAGE_KEYS.syncStatusType] ? ' ' + result[STORAGE_KEYS.syncStatusType] : '');
  }
  if (dom.syncVerifyStatus && result[STORAGE_KEYS.syncVerifyStatus]) {
    dom.syncVerifyStatus.textContent = result[STORAGE_KEYS.syncVerifyStatus];
    dom.syncVerifyStatus.className =
      'sync-status' +
      (result[STORAGE_KEYS.syncVerifyStatusType]
        ? ' ' + result[STORAGE_KEYS.syncVerifyStatusType]
        : '');
  }
}

/**
 * Accepts https URLs with a real host name (plus http://localhost for wrangler
 * dev) so a half-typed or bogus value never receives the API code.
 */
function parseValidWorkerUrl(value) {
  const normalized = normalizeWorkerUrl(value);
  if (!normalized) return null;
  try {
    const url = new URL(normalized);
    if (url.username || url.password || url.search || url.hash) return null;
    const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol === 'http:') return isLocal ? url : null;
    if (url.protocol !== 'https:') return null;
    const validHost =
      isLocal || /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i.test(url.hostname);
    return validHost ? url : null;
  } catch {
    return null;
  }
}

export function isValidWorkerUrl(value) {
  return Boolean(parseValidWorkerUrl(value));
}

export function getSyncSettings(dom) {
  const parsed = parseValidWorkerUrl(dom.syncWorkerUrlInput.value);
  const workerUrl = parsed ? `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}` : '';
  const apiCode = dom.syncApiCodeInput.value.trim();
  const delaySeconds = normalizeDelaySeconds(dom.syncDelayInput?.value);
  return { workerUrl, apiCode, delaySeconds };
}

/**
 * @param {any} dom
 * @param {((profileId: string) => void) | { onProfileChange?: (profileId: string) => void, onConfigChange?: () => void, onDelayChange?: () => void }} [handlers]
 */
export function bindSyncCredentialInputs(dom, handlers = {}) {
  const onProfileChange = typeof handlers === 'function' ? handlers : handlers.onProfileChange;
  const onConfigChange = typeof handlers === 'object' ? handlers.onConfigChange : null;
  const onDelayChange = typeof handlers === 'object' ? handlers.onDelayChange : null;

  function markSyncConfigChanged() {
    chrome.storage.local.set({ [STORAGE_KEYS.syncReady]: false });
    if (onConfigChange) onConfigChange();
  }

  // Commit on `change` (blur / Enter), never per keystroke: every config change
  // triggers a cloud check that sends the API code to the typed URL.
  dom.syncWorkerUrlInput.addEventListener('change', () => {
    const raw = dom.syncWorkerUrlInput.value.trim();
    const parsed = raw ? parseValidWorkerUrl(raw) : null;
    const normalized = parsed ? `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}` : '';
    if (raw && !normalized) {
      setVerifyStatus(dom, '✗ Invalid Worker URL', 'err');
      return;
    }
    dom.syncWorkerUrlInput.value = normalized;
    chrome.storage.local.set({ [STORAGE_KEYS.syncWorkerUrl]: normalized });
    markSyncConfigChanged();
  });

  dom.syncApiCodeInput.addEventListener('change', () => {
    chrome.storage.local.set({ [STORAGE_KEYS.syncApiCode]: dom.syncApiCodeInput.value.trim() });
    markSyncConfigChanged();
  });

  dom.syncProfileSelect.addEventListener('change', () => {
    const profileId = PROFILE_IDS.includes(dom.syncProfileSelect.value)
      ? dom.syncProfileSelect.value
      : DEFAULT_PROFILE_ID;
    if (onProfileChange) onProfileChange(profileId);
  });

  const saveSyncDelay = () => {
    const delaySeconds = normalizeDelaySeconds(dom.syncDelayInput?.value);
    if (dom.syncDelayInput) dom.syncDelayInput.value = String(delaySeconds);
    chrome.storage.local.set({ [STORAGE_KEYS.syncDelaySeconds]: delaySeconds });
    if (onDelayChange) onDelayChange();
  };
  dom.syncDelayInput?.addEventListener('change', saveSyncDelay);
  dom.syncDelayInput?.addEventListener('blur', saveSyncDelay);
}

async function loadLocalDefaultWorkerUrl() {
  try {
    const config = await import('../shared/constants/worker-config.local.js');
    if (typeof config.DEFAULT_WORKER_URL === 'string' && config.DEFAULT_WORKER_URL.trim()) {
      return config.DEFAULT_WORKER_URL.trim();
    }
  } catch {
    // Optional config absent.
  }
  return '';
}

export async function loadSavedSyncCredentials(dom) {
  const localDefaultWorkerUrl = await loadLocalDefaultWorkerUrl();
  const result = await readStorage([
    STORAGE_KEYS.syncWorkerUrl,
    STORAGE_KEYS.syncApiCode,
    STORAGE_KEYS.syncProfile,
    STORAGE_KEYS.syncDelaySeconds
  ]);
  const savedUrl = result[STORAGE_KEYS.syncWorkerUrl];
  const effectiveUrl = savedUrl || localDefaultWorkerUrl;
  dom.syncWorkerUrlInput.value = effectiveUrl;
  if (!savedUrl && effectiveUrl) {
    chrome.storage.local.set({ [STORAGE_KEYS.syncWorkerUrl]: effectiveUrl });
  }
  dom.syncApiCodeInput.value = result[STORAGE_KEYS.syncApiCode] || '';
  dom.syncProfileSelect.value = PROFILE_IDS.includes(result[STORAGE_KEYS.syncProfile])
    ? result[STORAGE_KEYS.syncProfile]
    : DEFAULT_PROFILE_ID;
  if (dom.syncDelayInput) {
    const savedDelay = Number(result[STORAGE_KEYS.syncDelaySeconds]);
    dom.syncDelayInput.value = String(normalizeDelaySeconds(savedDelay));
  }
}

export async function loadSavedSyncRevision() {
  const result = await readStorage([STORAGE_KEYS.syncRevision]);
  const revision = result[STORAGE_KEYS.syncRevision];
  return Number.isSafeInteger(revision) ? revision : null;
}

export function saveSyncRevision(revision) {
  if (!Number.isSafeInteger(revision)) return;
  chrome.storage.local.set({ [STORAGE_KEYS.syncRevision]: revision });
}

export async function loadSyncReady() {
  const result = await readStorage([STORAGE_KEYS.syncReady]);
  return result[STORAGE_KEYS.syncReady] === true;
}

export function saveSyncReady(isReady) {
  chrome.storage.local.set({ [STORAGE_KEYS.syncReady]: isReady === true });
}

// Tracks local edits that may not have reached the cloud yet (push debounced,
// tab hidden, browser killed...). Persisted so an un-pushed edit survives a
// page reload and is flushed before any pull can overwrite it.
export async function loadSyncPending() {
  const result = await readStorage([STORAGE_KEYS.syncPending]);
  return result[STORAGE_KEYS.syncPending] === true;
}

export function saveSyncPending(isPending) {
  chrome.storage.local.set({ [STORAGE_KEYS.syncPending]: isPending === true });
}

export async function loadSyncLastPullAt() {
  const result = await readStorage([STORAGE_KEYS.syncLastPullAt]);
  const value = Number(result[STORAGE_KEYS.syncLastPullAt]);
  return Number.isFinite(value) ? value : 0;
}

export function saveSyncLastPullAt(at = Date.now()) {
  chrome.storage.local.set({ [STORAGE_KEYS.syncLastPullAt]: at });
}

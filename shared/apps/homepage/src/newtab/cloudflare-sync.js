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
let lastPersistedDelaySeconds = null;

function persistStatus(cacheKey, payload, cacheValue) {
  let settled = false;
  const succeed = () => {
    if (settled) return;
    settled = true;
    lastPersistedStatus[cacheKey] = cacheValue;
  };
  const fail = (err) => {
    if (settled) return;
    settled = true;
    console.warn('[homepage sync] Failed to persist sync status:', err?.message || err);
  };
  try {
    const runtime = chrome.runtime;
    const maybePromise = chrome.storage.local.set(payload, () => {
      if (runtime?.lastError) fail(runtime.lastError);
      else succeed();
    });
    if (maybePromise && typeof maybePromise.then === 'function') {
      maybePromise.then(succeed, fail);
    }
  } catch (err) {
    fail(err);
  }
}

export function setSyncStatus(dom, msg, type = '') {
  if (!dom?.syncStatus) return;
  dom.syncStatus.textContent = msg;
  dom.syncStatus.className = 'sync-status' + (type ? ' ' + type : '');
  const cacheValue = msg + '\u0000' + type;
  if (lastPersistedStatus.sync === cacheValue) return;
  persistStatus(
    'sync',
    {
      [STORAGE_KEYS.syncStatus]: msg,
      [STORAGE_KEYS.syncStatusType]: type
    },
    cacheValue
  );
}

export function setVerifyStatus(dom, msg, type = '') {
  if (!dom?.syncVerifyStatus) return;
  dom.syncVerifyStatus.textContent = msg;
  dom.syncVerifyStatus.className = 'sync-status' + (type ? ' ' + type : '');
  const cacheValue = msg + '\u0000' + type;
  if (lastPersistedStatus.verify === cacheValue) return;
  persistStatus(
    'verify',
    {
      [STORAGE_KEYS.syncVerifyStatus]: msg,
      [STORAGE_KEYS.syncVerifyStatusType]: type
    },
    cacheValue
  );
}

function readStorage(keys) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const runtime = (() => {
      try {
        return chrome.runtime;
      } catch {
        return undefined;
      }
    })();
    const onResult = (result) => {
      if (runtime?.lastError || !result || typeof result !== 'object' || Array.isArray(result)) {
        done(null);
        return;
      }
      done(result);
    };
    try {
      const maybePromise = chrome.storage.local.get(keys, onResult);
      if (maybePromise && typeof maybePromise.then === 'function') {
        maybePromise.then(onResult, () => done(null));
      }
    } catch {
      done(null);
    }
  });
}

export async function loadSavedSyncStatuses(dom) {
  const result = await readStorage([
    STORAGE_KEYS.syncStatus,
    STORAGE_KEYS.syncStatusType,
    STORAGE_KEYS.syncVerifyStatus,
    STORAGE_KEYS.syncVerifyStatusType
  ]);
  if (!result) return;
  if (dom?.syncStatus && result[STORAGE_KEYS.syncStatus]) {
    dom.syncStatus.textContent = result[STORAGE_KEYS.syncStatus];
    dom.syncStatus.className =
      'sync-status' +
      (result[STORAGE_KEYS.syncStatusType] ? ' ' + result[STORAGE_KEYS.syncStatusType] : '');
  }
  if (dom?.syncVerifyStatus && result[STORAGE_KEYS.syncVerifyStatus]) {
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
    if (lastPersistedDelaySeconds === delaySeconds) return;
    lastPersistedDelaySeconds = delaySeconds;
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
  const initialWorkerUrl = dom?.syncWorkerUrlInput?.value;
  const initialApiCode = dom?.syncApiCodeInput?.value;
  const initialProfile = dom?.syncProfileSelect?.value;
  const initialDelay = dom?.syncDelayInput?.value;
  // Distinguish 'cleared by user during load' from 'not yet loaded': an
  // input event during the awaits marks the field dirty, so clearing it
  // (even back to the initial value) never resurrects the saved value.
  // Mocks without addEventListener fall back to value comparison only.
  const dirtyInputs = new Set();
  const dirtyListeners = [];
  [dom?.syncWorkerUrlInput, dom?.syncApiCodeInput, dom?.syncProfileSelect, dom?.syncDelayInput]
    .filter(Boolean)
    .forEach((input) => {
      if (typeof input.addEventListener !== 'function') return;
      const listener = () => dirtyInputs.add(input);
      dirtyListeners.push([input, listener]);
      input.addEventListener('input', listener);
      input.addEventListener('change', listener);
    });
  const untouched = (input, initial) =>
    !input || (!dirtyInputs.has(input) && input.value === initial);
  const forgetDirtyListeners = () => {
    dirtyListeners.forEach(([input, listener]) => {
      try {
        input.removeEventListener?.('input', listener);
        input.removeEventListener?.('change', listener);
      } catch {
        /* best effort */
      }
    });
  };
  const result = await readStorage([
    STORAGE_KEYS.syncWorkerUrl,
    STORAGE_KEYS.syncApiCode,
    STORAGE_KEYS.syncProfile,
    STORAGE_KEYS.syncDelaySeconds
  ]);
  forgetDirtyListeners();
  if (!result) return;
  // An explicit '' in storage means the user cleared the URL on purpose;
  // only a missing key may fall back to the local default (never resurrect it).
  const hasSavedUrl = Object.prototype.hasOwnProperty.call(result, STORAGE_KEYS.syncWorkerUrl);
  const savedUrl = result[STORAGE_KEYS.syncWorkerUrl];
  // Only probe the optional local config when no URL was ever saved: release
  // builds ship no worker-config.local.js, so probing unconditionally failed
  // (and logged) on every new tab.
  const localDefaultWorkerUrl = hasSavedUrl ? '' : await loadLocalDefaultWorkerUrl();
  const effectiveUrl = hasSavedUrl ? savedUrl || '' : localDefaultWorkerUrl;
  const appliedWorkerUrl = untouched(dom.syncWorkerUrlInput, initialWorkerUrl);
  if (dom.syncWorkerUrlInput && appliedWorkerUrl) {
    dom.syncWorkerUrlInput.value = effectiveUrl;
  }
  if (!hasSavedUrl && effectiveUrl && appliedWorkerUrl) {
    chrome.storage.local.set({ [STORAGE_KEYS.syncWorkerUrl]: effectiveUrl });
  }
  if (dom.syncApiCodeInput && untouched(dom.syncApiCodeInput, initialApiCode)) {
    dom.syncApiCodeInput.value = result[STORAGE_KEYS.syncApiCode] || '';
  }
  if (dom.syncProfileSelect && untouched(dom.syncProfileSelect, initialProfile)) {
    dom.syncProfileSelect.value = PROFILE_IDS.includes(result[STORAGE_KEYS.syncProfile])
      ? result[STORAGE_KEYS.syncProfile]
      : DEFAULT_PROFILE_ID;
  }
  if (dom.syncDelayInput && untouched(dom.syncDelayInput, initialDelay)) {
    const savedDelay = Number(result[STORAGE_KEYS.syncDelaySeconds]);
    const delaySeconds = normalizeDelaySeconds(savedDelay);
    dom.syncDelayInput.value = String(delaySeconds);
    lastPersistedDelaySeconds = delaySeconds;
  }
}

export async function loadSavedSyncRevision() {
  const result = await readStorage([STORAGE_KEYS.syncRevision]);
  if (!result) return null;
  const revision = result[STORAGE_KEYS.syncRevision];
  return Number.isSafeInteger(revision) ? revision : null;
}

export function saveSyncRevision(revision) {
  if (!Number.isSafeInteger(revision)) return;
  chrome.storage.local.set({ [STORAGE_KEYS.syncRevision]: revision });
}

export async function loadSyncReady() {
  const result = await readStorage([STORAGE_KEYS.syncReady]);
  return result?.[STORAGE_KEYS.syncReady] === true;
}

export function saveSyncReady(isReady) {
  chrome.storage.local.set({ [STORAGE_KEYS.syncReady]: isReady === true });
}

// Tracks local edits that may not have reached the cloud yet (push debounced,
// tab hidden, browser killed...). Persisted so an un-pushed edit survives a
// page reload and is flushed before any pull can overwrite it.
export async function loadSyncPending() {
  const result = await readStorage([STORAGE_KEYS.syncPending]);
  // Fail closed: a storage error is indistinguishable from un-pushed edits,
  // so treat it as pending and never let a pull overwrite local changes.
  if (!result) return true;
  return result[STORAGE_KEYS.syncPending] === true;
}

export function saveSyncPending(isPending) {
  chrome.storage.local.set({ [STORAGE_KEYS.syncPending]: isPending === true });
}

export async function loadSyncLastPullAt() {
  const result = await readStorage([STORAGE_KEYS.syncLastPullAt]);
  if (!result) return 0;
  const value = Number(result[STORAGE_KEYS.syncLastPullAt]);
  return Number.isFinite(value) ? value : 0;
}

export function saveSyncLastPullAt(at = Date.now()) {
  chrome.storage.local.set({ [STORAGE_KEYS.syncLastPullAt]: at });
}

'use strict';
/*
 * ClipSync background: local clipboard history (last 100 copied texts) with
 * optional end-to-end encrypted sync through the shared Cloudflare Worker
 * (/sync/clipsync/state, Bearer API code, revision CAS) — the same transport
 * shape session/pacs/homepage use, with a small self-contained crypto envelope
 * (PBKDF2 + AES-GCM) instead of the session sync-core payload machinery.
 */

const CLIP_LIMIT = 100;
const CLIP_MAX_CHARS = 10240;
const CLIP_APP_ID = 'clipsync';
const CLIP_PROFILE_ID = 'default';
const CLIP_DEFAULT_WORKER_URL = 'https://extension.quavav15-6.workers.dev';
const CLIP_KEYS = {
  items: 'clipsyncItems',
  deleted: 'clipsyncDeleted',
  settings: 'clipsyncSettings',
  revision: 'clipsyncRevision',
  seq: 'clipsyncSeq',
  status: 'clipsyncStatus',
};

function clipNow() {
  return Date.now();
}

function clipUid() {
  return `${clipNow().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

async function clipStorageGet(keys) {
  const res = await chrome.storage.local.get(keys);
  return res || {};
}

async function clipStorageSet(values) {
  await chrome.storage.local.set(values);
}

function normalizeSettings(raw) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const workerUrl =
    typeof s.workerUrl === 'string' && s.workerUrl.trim()
      ? s.workerUrl.trim().replace(/\/+$/, '')
      : CLIP_DEFAULT_WORKER_URL;
  return {
    workerUrl,
    apiCode: typeof s.apiCode === 'string' ? s.apiCode.trim() : '',
    passphrase: typeof s.passphrase === 'string' ? s.passphrase : '',
  };
}

async function loadClipState() {
  const res = await clipStorageGet([
    CLIP_KEYS.items,
    CLIP_KEYS.deleted,
    CLIP_KEYS.settings,
    CLIP_KEYS.revision,
    CLIP_KEYS.seq,
    CLIP_KEYS.status,
  ]);
  return {
    items: Array.isArray(res[CLIP_KEYS.items]) ? res[CLIP_KEYS.items] : [],
    deleted:
      res[CLIP_KEYS.deleted] && typeof res[CLIP_KEYS.deleted] === 'object'
        ? res[CLIP_KEYS.deleted]
        : {},
    settings: normalizeSettings(res[CLIP_KEYS.settings]),
    revision: Number.isSafeInteger(res[CLIP_KEYS.revision]) ? res[CLIP_KEYS.revision] : 0,
    seq: Number.isSafeInteger(res[CLIP_KEYS.seq]) ? res[CLIP_KEYS.seq] : 0,
    status: typeof res[CLIP_KEYS.status] === 'string' ? res[CLIP_KEYS.status] : '',
  };
}

async function saveClipState(state) {
  await clipStorageSet({
    [CLIP_KEYS.items]: state.items,
    [CLIP_KEYS.deleted]: state.deleted,
    [CLIP_KEYS.settings]: state.settings,
    [CLIP_KEYS.revision]: state.revision,
    [CLIP_KEYS.seq]: state.seq,
    [CLIP_KEYS.status]: state.status,
  });
}

function validateClipText(text, fromPassword) {
  if (fromPassword) return false;
  if (typeof text !== 'string') return false;
  if (!text.trim()) return false;
  if (text.length > CLIP_MAX_CHARS) return false;
  return true;
}

function addClipToState(state, text, sourceUrl, ts) {
  const now = typeof ts === 'number' ? ts : clipNow();
  const items = [...state.items];
  const existingIndex = items.findIndex((it) => it.text === text);
  if (existingIndex === 0) return state;
  let id;
  if (existingIndex > 0) {
    id = items[existingIndex].id;
    items.splice(existingIndex, 1);
  } else {
    id = clipUid();
  }
  items.unshift({
    id,
    text,
    sourceUrl: typeof sourceUrl === 'string' ? sourceUrl : '',
    ts: now,
  });
  const deleted = { ...(state.deleted || {}) };
  if (deleted[id] && deleted[id] >= now) delete deleted[id];
  return { ...state, items: items.slice(0, CLIP_LIMIT), deleted };
}

function deleteClipFromState(state, id, ts) {
  if (typeof id !== 'string' || !id) return state;
  const deleted = { ...(state.deleted || {}), [id]: typeof ts === 'number' ? ts : clipNow() };
  return {
    ...state,
    items: state.items.filter((it) => it.id !== id),
    deleted,
  };
}

function clearClipState(state, ts) {
  const now = typeof ts === 'number' ? ts : clipNow();
  const deleted = { ...(state.deleted || {}) };
  for (const it of state.items) deleted[it.id] = now;
  return { ...state, items: [], deleted };
}

function mergeClipStates(local, remote) {
  const deleted = {};
  for (const src of [local.deleted || {}, remote.deleted || {}]) {
    for (const [id, ts] of Object.entries(src)) {
      if (Number.isSafeInteger(ts)) deleted[id] = Math.max(deleted[id] || 0, ts);
    }
  }
  const byId = new Map();
  const consider = (item) => {
    if (!item || typeof item.id !== 'string' || typeof item.text !== 'string') return;
    const cur = byId.get(item.id);
    if (!cur || (item.ts || 0) > (cur.ts || 0)) byId.set(item.id, { ...item });
  };
  (local.items || []).forEach(consider);
  (remote.items || []).forEach(consider);
  const items = [...byId.values()].filter(
    (it) => !(it.id in deleted && deleted[it.id] >= (it.ts || 0)),
  );
  for (const it of items) delete deleted[it.id];
  items.sort((a, b) => (b.ts || 0) - (a.ts || 0));
  return { items: items.slice(0, CLIP_LIMIT), deleted };
}

/* --- Crypto envelope: cs1.<iterations>.<salt>.<iv>.<ciphertext> (base64) --- */

function bytesToB64(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveClipKey(passphrase, salt, iterations) {
  const base = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptClipPayload(value, passphrase) {
  const iterations = 100000;
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveClipKey(passphrase, salt, iterations);
  const plain = new TextEncoder().encode(
    typeof value === 'string' ? value : JSON.stringify(value),
  );
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain);
  return `cs1.${iterations}.${bytesToB64(salt)}.${bytesToB64(iv)}.${bytesToB64(new Uint8Array(cipher))}`;
}

async function decryptClipPayload(envelope, passphrase) {
  const parts = String(envelope || '').split('.');
  if (parts.length !== 5 || parts[0] !== 'cs1') {
    throw new Error('Định dạng dữ liệu đồng bộ không hợp lệ.');
  }
  const iterations = Number.parseInt(parts[1], 10) || 100000;
  const salt = b64ToBytes(parts[2]);
  const iv = b64ToBytes(parts[3]);
  const data = b64ToBytes(parts[4]);
  const key = await deriveClipKey(passphrase, salt, iterations);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, data);
  return JSON.parse(new TextDecoder().decode(plain));
}

/* --- Worker transport: GET/PUT /sync/clipsync/state with revision CAS --- */

function clipSyncEndpoint(workerUrl) {
  const base = String(workerUrl || '').trim().replace(/\/+$/, '');
  let url;
  try {
    url = new URL(base);
  } catch (_e) {
    throw new Error('Địa chỉ worker không hợp lệ.');
  }
  const isLocal = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLocal)) {
    throw new Error('Địa chỉ worker phải dùng https.');
  }
  return `${base}/sync/${CLIP_APP_ID}/state`;
}

async function clipFetchState(settings) {
  const res = await fetch(clipSyncEndpoint(settings.workerUrl), {
    method: 'GET',
    headers: { Authorization: `Bearer ${settings.apiCode}`, Accept: 'application/json' },
  });
  if (res.status === 404) return { revision: 0, profile: null };
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText || ''}`.trim());
  const body = await res.json();
  return {
    revision: Number.isSafeInteger(body.revision) ? body.revision : 0,
    profile:
      body.profiles && body.profiles[CLIP_PROFILE_ID] ? body.profiles[CLIP_PROFILE_ID] : null,
  };
}

async function clipPutState(settings, baseRevision, encrypted) {
  const res = await fetch(clipSyncEndpoint(settings.workerUrl), {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${settings.apiCode}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      version: 1,
      appId: CLIP_APP_ID,
      profileId: CLIP_PROFILE_ID,
      baseRevision,
      profile: { encrypted },
    }),
  });
  if (res.status === 409) {
    const err = new Error('Revision conflict');
    err.status = 409;
    throw err;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText || ''}`.trim());
  const body = await res.json().catch(() => ({}));
  return Number.isSafeInteger(body.revision) ? body.revision : baseRevision + 1;
}

async function decodeRemoteProfile(profile, passphrase) {
  if (!profile || typeof profile.encrypted !== 'string' || !profile.encrypted) {
    return { items: [], deleted: {}, seq: 0 };
  }
  const parsed = await decryptClipPayload(profile.encrypted, passphrase);
  return {
    items: Array.isArray(parsed.items) ? parsed.items : [],
    deleted: parsed.deleted && typeof parsed.deleted === 'object' ? parsed.deleted : {},
    seq: Number.isSafeInteger(parsed.seq) ? parsed.seq : 0,
  };
}

async function syncNow() {
  const state = await loadClipState();
  const settings = state.settings;
  const persistStatus = async (msg) => {
    state.status = msg;
    await clipStorageSet({ [CLIP_KEYS.status]: msg });
  };
  if (!settings.apiCode || !settings.passphrase) {
    const msg = 'Chưa cấu hình đồng bộ: nhập địa chỉ worker, mã API và mật khẩu đồng bộ trong phần Đồng bộ Cloudflare.';
    await persistStatus(msg);
    return { ok: false, error: msg, status: msg, items: state.items };
  }
  try {
    let remote = await clipFetchState(settings);
    let remoteState = await decodeRemoteProfile(remote.profile, settings.passphrase);
    let merged = mergeClipStates(
      { items: state.items, deleted: state.deleted },
      { items: remoteState.items, deleted: remoteState.deleted },
    );
    const seq = Math.max(state.seq || 0, remoteState.seq || 0) + 1;
    let revision;
    try {
      const envelope = await encryptClipPayload(
        { items: merged.items, deleted: merged.deleted, seq },
        settings.passphrase,
      );
      revision = await clipPutState(settings, remote.revision, envelope);
    } catch (err) {
      if (!err || err.status !== 409) throw err;
      remote = await clipFetchState(settings);
      remoteState = await decodeRemoteProfile(remote.profile, settings.passphrase);
      merged = mergeClipStates(
        { items: merged.items, deleted: merged.deleted },
        { items: remoteState.items, deleted: remoteState.deleted },
      );
      const envelope2 = await encryptClipPayload(
        { items: merged.items, deleted: merged.deleted, seq },
        settings.passphrase,
      );
      revision = await clipPutState(settings, remote.revision, envelope2);
    }
    state.items = merged.items;
    state.deleted = merged.deleted;
    state.revision = revision;
    state.seq = seq;
    const msg = `Đã đồng bộ lúc ${new Date().toLocaleString('vi-VN')}.`;
    state.status = msg;
    await saveClipState(state);
    return { ok: true, status: msg, items: state.items };
  } catch (err) {
    const msg = `Lỗi đồng bộ: ${err && err.message ? err.message : err}`;
    await persistStatus(msg);
    return { ok: false, error: msg, status: msg, items: state.items };
  }
}

/* --- Message handling (popup + content script) --- */

async function handleClipMessage(msg) {
  if (!msg || typeof msg.type !== 'string') {
    return { ok: false, error: 'Tin nhắn không hợp lệ.' };
  }
  if (msg.type === 'clip-capture') {
    if (!validateClipText(msg.text, msg.fromPassword)) {
      return { ok: false, skipped: true };
    }
    const state = await loadClipState();
    const next = addClipToState(
      state,
      msg.text,
      msg.sourceUrl,
      typeof msg.ts === 'number' ? msg.ts : undefined,
    );
    if (next === state) return { ok: true, skipped: true, items: state.items };
    await clipStorageSet({
      [CLIP_KEYS.items]: next.items,
      [CLIP_KEYS.deleted]: next.deleted,
    });
    return { ok: true, items: next.items };
  }
  if (msg.type === 'clip-list' || msg.type === 'clip-init') {
    const state = await loadClipState();
    if (msg.type === 'clip-init' && state.settings.apiCode && state.settings.passphrase) {
      syncNow().catch(() => {});
    }
    return {
      ok: true,
      items: state.items,
      settings: state.settings,
      status: state.status,
      revision: state.revision,
    };
  }
  if (msg.type === 'clip-delete') {
    const state = await loadClipState();
    const next = deleteClipFromState(state, msg.id);
    await clipStorageSet({
      [CLIP_KEYS.items]: next.items,
      [CLIP_KEYS.deleted]: next.deleted,
    });
    return { ok: true, items: next.items };
  }
  if (msg.type === 'clip-clear') {
    const state = await loadClipState();
    const next = clearClipState(state);
    await clipStorageSet({
      [CLIP_KEYS.items]: next.items,
      [CLIP_KEYS.deleted]: next.deleted,
    });
    return { ok: true, items: next.items };
  }
  if (msg.type === 'clip-save-settings') {
    const settings = normalizeSettings(msg.settings || {});
    await clipStorageSet({ [CLIP_KEYS.settings]: settings });
    return { ok: true, settings };
  }
  if (msg.type === 'clip-sync') {
    const res = await syncNow();
    const state = await loadClipState();
    return { ...res, items: state.items, settings: state.settings, status: state.status };
  }
  return { ok: false, error: 'Loại tin nhắn không được hỗ trợ.' };
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    handleClipMessage(msg)
      .then(sendResponse)
      .catch((err) =>
        sendResponse({ ok: false, error: String((err && err.message) || err) }),
      );
    return true;
  });
}

globalThis.ClipSyncBG = {
  handleMessage: handleClipMessage,
  addClipToState,
  deleteClipFromState,
  clearClipState,
  mergeClipStates,
  validateClipText,
  encryptClipPayload,
  decryptClipPayload,
  syncNow,
  loadClipState,
  CLIP_KEYS,
  CLIP_LIMIT,
  CLIP_MAX_CHARS,
};

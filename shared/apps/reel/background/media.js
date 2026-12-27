import {
  getMediaKind as detectMediaKind,
  scoreMediaCandidate,
} from "../popup/media-detector/index.js";

const MEDIA_CANDIDATE_LIMIT = 80;
const MEDIA_CANDIDATE_MAX_AGE_MS = 20 * 60 * 1000;
const PERSIST_DELAY_MS = 400;
const STORAGE_PREFIX = "mediaCandidates:";
const MAX_CANDIDATE_URL_LENGTH = 16384;
const CONTROL_CHARS_RE = /[\u0000-\u001F\u007F]/;

// URLs that getMediaKind() can accept for XHR/fetch, object and other
// requests (media elements are always watched). Filtering them in the
// webRequest listener keeps the browser from waking the worker for every
// API call on every page. Match patterns compare against path + query.
export const MEDIA_URL_PATTERNS = [
  ".m3u8", "mpegurl", ".mpd", ".mp4", ".m4v", ".mov", ".webm",
  "videoplayback", "mime=video", "mime_type=video", "video_mp4", "playwm", "play_addr",
].map((part) => `*://*/*${part}*`);

const mediaCandidatesByTab = new Map();
// Per-tab generation: bumped by clearTabCandidates() so an in-flight
// ensureLoaded() from before the clear cannot resurrect cleared entries.
const tabGenerations = new Map();

// The worker sleeps after ~30s without events and loses this map, so each
// tab's list is also kept in session storage (memory only, per browser run).
const sessionStore = globalThis.chrome?.storage?.session || null;
const loadingTabs = new Map();
const persistTimers = new Map();

function warnStorage(action, error) {
  console.warn(`[reel] media candidate storage ${action} failed:`, error);
}

function tabGeneration(tabId) {
  return tabGenerations.get(tabId) || 0;
}

function storageKey(tabId) {
  return `${STORAGE_PREFIX}${tabId}`;
}

function isSafeHttpUrlString(value, maxLength) {
  if (typeof value !== "string" || !value) return false;
  if (value.length > maxLength || CONTROL_CHARS_RE.test(value)) return false;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    if (parsed.username || parsed.password) return false;
    return true;
  } catch {
    return false;
  }
}

function ensureLoaded(tabId) {
  if (mediaCandidatesByTab.has(tabId) || !sessionStore) return Promise.resolve();
  if (!loadingTabs.has(tabId)) {
    const key = storageKey(tabId);
    const generation = tabGeneration(tabId);
    let loading;
    try {
      loading = Promise.resolve(sessionStore.get(key))
        .then((stored) => {
          // Cleared (or otherwise advanced) while loading: drop the stale
          // snapshot instead of resurrecting cleared candidates.
          if (tabGeneration(tabId) !== generation) return;
          if (mediaCandidatesByTab.has(tabId)) return;
          // Written by this worker; only the shape is checked (re-deriving
          // the kind would drop streams known only from a media request).
          const list = Array.isArray(stored?.[key]) ? stored[key] : [];
          mediaCandidatesByTab.set(
            tabId,
            list.filter(
              (item) =>
                isSafeHttpUrlString(item?.url, MAX_CANDIDATE_URL_LENGTH) &&
                ["hls", "dash", "video"].includes(item.kind) &&
                Number.isFinite(item.time),
            ),
          );
        })
        .catch((error) => {
          warnStorage("get", error);
        })
        .finally(() => {
          if (loadingTabs.get(tabId) === loading) loadingTabs.delete(tabId);
        });
    } catch (error) {
      warnStorage("get", error);
      return Promise.resolve();
    }
    loadingTabs.set(tabId, loading);
  }
  return loadingTabs.get(tabId);
}

function schedulePersist(tabId) {
  if (!sessionStore || persistTimers.has(tabId)) return;
  persistTimers.set(
    tabId,
    setTimeout(() => {
      persistTimers.delete(tabId);
      const list = mediaCandidatesByTab.get(tabId);
      if (!list) return;
      try {
        Promise.resolve(sessionStore.set({ [storageKey(tabId)]: list })).catch(
          (error) => warnStorage("set", error),
        );
      } catch (error) {
        warnStorage("set", error);
      }
    }, PERSIST_DELAY_MS),
  );
}

// One implementation of media classification/scoring, shared with the popup
// and content scripts (popup/media-detector).
export function getMediaKind(url = "", type = "") {
  return detectMediaKind(url, type);
}

function scoreCandidate(candidate) {
  return scoreMediaCandidate(candidate);
}

export function normalizeCandidate(candidate) {
  if (!candidate || typeof candidate.url !== "string") return null;
  if (candidate.url.length > MAX_CANDIDATE_URL_LENGTH) return null;
  if (CONTROL_CHARS_RE.test(candidate.url)) return null;
  let parsed;
  try {
    parsed = new URL(candidate.url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  // Re-derive the kind instead of trusting a caller-supplied one.
  const kind = getMediaKind(
    candidate.url,
    candidate.type === "media" ? "media" : "",
  );
  if (!kind) return null;
  let pageUrl = "";
  if (typeof candidate.pageUrl === "string" && candidate.pageUrl) {
    // A bad pageUrl must not poison an otherwise valid candidate: drop it
    // rather than storing userinfo/control-char laden or oversized values.
    if (
      candidate.pageUrl.length <= MAX_CANDIDATE_URL_LENGTH &&
      isSafeHttpUrlString(candidate.pageUrl, MAX_CANDIDATE_URL_LENGTH)
    ) {
      pageUrl = candidate.pageUrl;
    } else if (
      !CONTROL_CHARS_RE.test(candidate.pageUrl) &&
      candidate.pageUrl.length > MAX_CANDIDATE_URL_LENGTH
    ) {
      const capped = candidate.pageUrl.slice(0, MAX_CANDIDATE_URL_LENGTH);
      pageUrl = isSafeHttpUrlString(capped, MAX_CANDIDATE_URL_LENGTH) ? capped : "";
    }
  }
  return {
    url: candidate.url,
    kind,
    source: String(candidate.source || "unknown").slice(0, 64),
    pageUrl,
    time: Number.isFinite(candidate.time) ? candidate.time : Date.now(),
  };
}

export async function rememberMediaCandidate(tabId, rawCandidate) {
  if (tabId == null || tabId < 0) return false;
  const candidate = normalizeCandidate(rawCandidate);
  if (!candidate) return false;
  const generation = tabGeneration(tabId);
  await ensureLoaded(tabId);
  // Cleared while the saved list was loading: this candidate predates the
  // clear, so storing it would resurrect cleared state.
  if (tabGeneration(tabId) !== generation) return false;

  const now = Date.now();
  const current = mediaCandidatesByTab.get(tabId) || [];
  const fresh = current.filter(
    (item) => now - item.time < MEDIA_CANDIDATE_MAX_AGE_MS,
  );
  const existingIndex = fresh.findIndex((item) => item.url === candidate.url);

  if (existingIndex >= 0) {
    const existing = fresh[existingIndex];
    fresh[existingIndex] = {
      ...existing,
      ...candidate,
      pageUrl: candidate.pageUrl || existing.pageUrl || "",
      source:
        candidate.source && candidate.source !== "unknown"
          ? candidate.source
          : existing.source || candidate.source,
      time: now,
    };
  } else {
    fresh.unshift({ ...candidate, time: now });
  }

  fresh.sort(
    (a, b) => scoreCandidate(b) - scoreCandidate(a) || b.time - a.time,
  );
  mediaCandidatesByTab.set(tabId, fresh.slice(0, MEDIA_CANDIDATE_LIMIT));
  schedulePersist(tabId);
  return true;
}

export function getTabCandidates(tabId) {
  // A tab not in memory yet may still have a saved list (loadTabCandidates).
  if (!mediaCandidatesByTab.has(tabId)) return [];
  const now = Date.now();
  const fresh = mediaCandidatesByTab
    .get(tabId)
    .filter((item) => now - item.time < MEDIA_CANDIDATE_MAX_AGE_MS)
    .sort((a, b) => scoreCandidate(b) - scoreCandidate(a) || b.time - a.time);
  mediaCandidatesByTab.set(tabId, fresh);
  return fresh;
}

// getTabCandidates() after the tab's saved list is back in memory.
export async function loadTabCandidates(tabId) {
  if (tabId == null) return [];
  await ensureLoaded(tabId);
  return getTabCandidates(tabId);
}

export function clearTabCandidates(tabId) {
  tabGenerations.set(tabId, tabGeneration(tabId) + 1);
  mediaCandidatesByTab.delete(tabId);
  clearTimeout(persistTimers.get(tabId));
  persistTimers.delete(tabId);
  // Drop the in-flight load handle; its generation check will discard the
  // stale result, and the finally() guard will not delete a newer load.
  loadingTabs.delete(tabId);
  if (!sessionStore) return;
  try {
    Promise.resolve(sessionStore.remove(storageKey(tabId))).catch((error) =>
      warnStorage("remove", error),
    );
  } catch (error) {
    warnStorage("remove", error);
  }
}

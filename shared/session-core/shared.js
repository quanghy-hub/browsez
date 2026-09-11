// Shared helpers and constants.
// Loaded by the background service worker, the popup, and the audio
// offscreen document. Keep this file free of chrome.* calls so it can be
// loaded anywhere and unit-tested directly.

// Users configure their own sync Worker in the popup settings; no default
// endpoint is baked in so session data only ever reaches a server the user
// chose.
const DEFAULT_WORKER_URL = "";
const AUDIO_OFFSCREEN_TARGET = "audio-offscreen";

function normalizeSiteInput(input) {
  if (!input || typeof input !== "string") {
    return null;
  }
  const trimmed = input.trim();
  if (!trimmed) {
    return null;
  }

  const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  let url;
  try {
    url = new URL(withScheme);
  } catch {
    return null;
  }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname) {
    return null;
  }
  return {
    href: url.href,
    origin: url.origin,
    host: url.hostname.toLowerCase(),
  };
}

function formatSyncStamp(date = new Date()) {
  // Follow the browser UI locale so sync timestamps match the rest of the
  // extension instead of pinning one locale.
  return date.toLocaleString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
}

function syncStatusSuffix(revision) {
  return (
    "Revision " +
    (Number.isSafeInteger(revision) ? revision : 0) +
    " · " +
    formatSyncStamp()
  );
}
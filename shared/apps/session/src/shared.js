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

// Second-level labels that country domains use as public suffixes
// (co.uk, com.vn, ...) and shared hosting suffixes. Browsers refuse cookies
// on a public suffix, so a suffix missing here only adds a useless
// permission entry; it never captures a wrong cookie.
const PUBLIC_SECOND_LEVEL_LABELS = new Set([
  "ac", "biz", "co", "com", "edu", "gob", "gov", "govt", "gv", "health",
  "id", "info", "int", "ltd", "mil", "name", "ne", "net", "nhs", "nom",
  "or", "org", "plc", "pro", "sch",
]);
const SHARED_HOSTING_SUFFIXES = new Set([
  "appspot.com", "azurewebsites.net", "blogspot.com", "cloudfront.net",
  "firebaseapp.com", "fly.dev", "github.io", "gitlab.io", "glitch.me",
  "herokuapp.com", "netlify.app", "ngrok-free.app", "ngrok.io",
  "onrender.com", "pages.dev", "vercel.app", "web.app", "workers.dev",
]);

function isPublicSuffixLike(domain) {
  const labels = domain.split(".");
  if (labels.length < 2 || SHARED_HOSTING_SUFFIXES.has(domain)) {
    return true;
  }
  return (
    labels.length === 2 &&
    labels[1].length === 2 &&
    PUBLIC_SECOND_LEVEL_LABELS.has(labels[0])
  );
}

// The host plus every parent domain whose cookies the host receives
// (www.example.com → example.com). Sites often keep the login cookie on the
// parent domain, so a session has to include it.
function siteCookieDomains(host) {
  const clean = String(host || "")
    .toLowerCase()
    .replace(/^\.+/, "")
    .replace(/\.+$/, "");
  if (!clean) {
    return [];
  }
  if (/^[\d.]+$/.test(clean) || clean.includes(":")) {
    return [clean];
  }
  const labels = clean.split(".");
  const domains = [clean];
  for (let index = 1; index < labels.length - 1; index += 1) {
    const parent = labels.slice(index).join(".");
    if (isPublicSuffixLike(parent)) {
      break;
    }
    domains.push(parent);
  }
  return domains;
}

// Host permissions a site needs: its own host and the parent domains above.
function sitePermissionOrigins(host) {
  return siteCookieDomains(host).flatMap((domain) => [
    `http://${domain}/*`,
    `https://${domain}/*`,
  ]);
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
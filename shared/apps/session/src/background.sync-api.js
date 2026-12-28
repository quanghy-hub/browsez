/* global sanitizeHeaderValue, SYNC_APP_ID */
// sanitizeHeaderValue is provided by shared/sync-core/client.global.js
const sanitizeToken = typeof globalThis.sanitizeHeaderValue === "function"
  ? globalThis.sanitizeHeaderValue
  : (val) => String(val || "").trim();

// Sync runs in the same queue as Save and Switch, so a request that never
// answers must not hold them up.
const SYNC_REQUEST_TIMEOUT_MS = 20000;

// The API code authenticates the request and the profile blob travels in
// it, so neither may cross the network in clear. Plain http stays allowed
// for a Worker running on localhost during development.
const SYNC_LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function syncEndpoint(workerUrl) {
  const raw = String(workerUrl || "").trim().replace(/\/+$/, "");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Worker URL is not a valid URL.");
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error("Worker URL must not contain credentials, query strings, or fragments.");
  }
  const local = parsed.protocol === "http:" && SYNC_LOCAL_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(
      "Worker URL must start with https:// so the API code and the encrypted profile are never sent in clear (http://localhost is allowed for development).",
    );
  }
  const pathname = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${pathname}/sync/${encodeURIComponent(SYNC_APP_ID)}/`;
}

async function syncFetchJson(workerUrl, apiCode, path, options = {}, { notFoundMessage } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SYNC_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${syncEndpoint(workerUrl)}${path}`, {
      ...options,
      redirect: "error",
      headers: {
        Authorization: "Bearer " + sanitizeToken(apiCode),
        "Content-Type": "application/json",
      },
      signal: controller.signal,
    });
    if (res.status === 404 && notFoundMessage) {
      throw new Error(notFoundMessage);
    }
    if (res.status === 409) {
      const err = new Error("Revision conflict");
      err.status = 409;
      throw err;
    }
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("Invalid sync response payload.");
    }
    return data;
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new Error("The sync Worker did not answer in time.");
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCloudflareState(workerUrl, apiCode) {
  return syncFetchJson(workerUrl, apiCode, "state", { method: "GET" });
}

// Backup a (daily) or b (the state before a recent write), kept by the Worker.
async function fetchCloudflareBackup(workerUrl, apiCode, slot) {
  if (slot !== "a" && slot !== "b") {
    throw new Error("Unknown backup.");
  }
  return syncFetchJson(
    workerUrl,
    apiCode,
    `backup/${slot}`,
    { method: "GET" },
    { notFoundMessage: `The Worker has no backup ${slot.toUpperCase()} yet.` },
  );
}

async function putCloudflareProfile(
  workerUrl,
  apiCode,
  profileId,
  profile,
  baseRevision,
) {
  const payload = {
    version: 1,
    appId: SYNC_APP_ID,
    profileId,
    baseRevision: Number.isSafeInteger(baseRevision) ? baseRevision : null,
    profile,
  };

  return syncFetchJson(workerUrl, apiCode, "state", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

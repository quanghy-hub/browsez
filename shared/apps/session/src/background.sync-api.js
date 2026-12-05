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
  const local = parsed.protocol === "http:" && SYNC_LOCAL_HOSTS.has(parsed.hostname);
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(
      "Worker URL must start with https:// so the API code and the encrypted profile are never sent in clear (http://localhost is allowed for development).",
    );
  }
  return `${raw}/sync/${SYNC_APP_ID}/`;
}

async function syncFetch(workerUrl, apiCode, path, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SYNC_REQUEST_TIMEOUT_MS);
  try {
    return await fetch(`${syncEndpoint(workerUrl)}${path}`, {
      ...options,
      headers: {
        Authorization: "Bearer " + sanitizeToken(apiCode),
        "Content-Type": "application/json",
      },
      signal: controller.signal,
    });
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
  const res = await syncFetch(workerUrl, apiCode, "state", { method: "GET" });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }

  return res.json();
}

// Backup a (daily) or b (the state before a recent write), kept by the Worker.
async function fetchCloudflareBackup(workerUrl, apiCode, slot) {
  const res = await syncFetch(workerUrl, apiCode, `backup/${slot}`, {
    method: "GET",
  });

  if (res.status === 404) {
    throw new Error(`The Worker has no backup ${slot.toUpperCase()} yet.`);
  }
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }

  return res.json();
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

  const res = await syncFetch(workerUrl, apiCode, "state", {
    method: "PUT",
    body: JSON.stringify(payload),
  });

  if (res.status === 409) {
    const err = new Error("Revision conflict");
    err.status = 409;
    throw err;
  }

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  }

  return res.json();
}

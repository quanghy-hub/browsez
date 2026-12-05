/* global sanitizeHeaderValue, SYNC_APP_ID */
// sanitizeHeaderValue is provided by shared/sync-core/client.global.js
const sanitizeToken = typeof globalThis.sanitizeHeaderValue === "function"
  ? globalThis.sanitizeHeaderValue
  : (val) => String(val || "").trim();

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

async function fetchCloudflareState(workerUrl, apiCode) {
  const token = sanitizeToken(apiCode);
  const endpoint = `${syncEndpoint(workerUrl)}state`;
  const res = await fetch(endpoint, {
    method: "GET",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
  });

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

  const token = sanitizeToken(apiCode);
  const endpoint = `${syncEndpoint(workerUrl)}state`;
  const res = await fetch(endpoint, {
    method: "PUT",
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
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

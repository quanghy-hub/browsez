/* global sanitizeHeaderValue, SYNC_APP_ID */
// sanitizeHeaderValue is provided by shared/sync-core/client.global.js
const sanitizeToken = typeof globalThis.sanitizeHeaderValue === "function"
  ? globalThis.sanitizeHeaderValue
  : (val) => String(val || "").trim();

async function fetchCloudflareState(workerUrl, apiCode) {
  const token = sanitizeToken(apiCode);
  const endpoint = `${workerUrl.replace(/\/+$/, "")}/sync/${SYNC_APP_ID}/state`;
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
  const endpoint = `${workerUrl.replace(/\/+$/, "")}/sync/${SYNC_APP_ID}/state`;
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

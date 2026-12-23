import {
  BACKUP_SLOTS,
  buildConfiguredSync,
  getBackupEndpoint,
  getSyncHeaders
} from './sync-api-endpoints.js';
import { buildExportData, mergeLocalAddsIntoRemote } from './sync-api-merge.js';

export const SYNC_REQUEST_TIMEOUT_MS = 15000;

async function fetchWithTimeout(url, options = {}, timeoutMs = SYNC_REQUEST_TIMEOUT_MS) {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    return await fetch(url, controller ? { ...options, signal: controller.signal } : options);
  } catch (err) {
    if (err?.name === 'AbortError') {
      const timeoutErr = new Error(`Sync request timed out after ${timeoutMs}ms`, { cause: err });
      timeoutErr.code = 'SYNC_TIMEOUT';
      timeoutErr.transientError = true;
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function verifyCloudflareSync(workerUrl, apiCode, options = {}) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers
    },
    options.timeoutMs
  );

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function pullCloudflareState(workerUrl, apiCode, options = {}) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers
    },
    options.timeoutMs
  );

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pullCloudflareBackup(workerUrl, apiCode, slot, options = {}) {
  const normalizedSlot = String(slot || '').toLowerCase();
  if (!BACKUP_SLOTS.includes(normalizedSlot)) {
    throw new Error('Invalid backup slot');
  }
  const endpoint = getBackupEndpoint(workerUrl, normalizedSlot);
  const headers = getSyncHeaders(apiCode);

  if (!workerUrl) throw new Error('Please enter Worker URL first');
  if (!headers) throw new Error('Please enter API code first');

  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'GET',
      headers
    },
    options.timeoutMs
  );

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pushCloudflareBackup(workerUrl, apiCode, slot, options = {}) {
  const normalizedSlot = String(slot || '').toLowerCase();
  if (!BACKUP_SLOTS.includes(normalizedSlot)) {
    throw new Error('Invalid backup slot');
  }
  const endpoint = getBackupEndpoint(workerUrl, normalizedSlot);
  const headers = getSyncHeaders(apiCode);

  if (!workerUrl) throw new Error('Please enter Worker URL first');
  if (!headers) throw new Error('Please enter API code first');

  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'PUT',
      headers
    },
    options.timeoutMs
  );

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pushCloudflareState(
  workerUrl,
  apiCode,
  state,
  baseRevision = null,
  options = {}
) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const putState = async (revision, nextState = state) =>
    fetchWithTimeout(
      endpoint,
      {
        method: 'PUT',
        headers,
        body: JSON.stringify(buildExportData(nextState, revision))
      },
      options.timeoutMs
    );
  const fetchLatestState = async () => {
    const latest = await fetchWithTimeout(
      endpoint,
      {
        method: 'GET',
        headers
      },
      options.timeoutMs
    );
    if (!latest.ok) throw new Error(`HTTP ${latest.status}: ${latest.statusText}`);
    const data = await latest.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error('Invalid sync state response');
    }
    return data;
  };

  if (!Number.isSafeInteger(baseRevision)) {
    const latestState = await fetchLatestState();
    const res = await putState(latestState.revision, mergeLocalAddsIntoRemote(latestState, state));
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return {
      ...(await res.json()),
      syncMerged: true
    };
  }

  let res = await putState(baseRevision);
  if (res.status === 409) {
    const latestState = await fetchLatestState();
    res = await putState(latestState.revision, mergeLocalAddsIntoRemote(latestState, state));
    if (res.status === 409) {
      return {
        ...latestState,
        syncConflict: true
      };
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    return {
      ...(await res.json()),
      syncMerged: true
    };
  }

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

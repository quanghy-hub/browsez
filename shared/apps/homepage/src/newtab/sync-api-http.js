import {
  BACKUP_SLOTS,
  buildConfiguredSync,
  getBackupEndpoint,
  getSyncHeaders
} from './sync-api-endpoints.js';
import { buildExportData, mergeLocalAddsIntoRemote } from './sync-api-merge.js';

export async function verifyCloudflareSync(workerUrl, apiCode) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const res = await fetch(endpoint, {
    method: 'GET',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

export async function pullCloudflareState(workerUrl, apiCode) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const res = await fetch(endpoint, {
    method: 'GET',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pullCloudflareBackup(workerUrl, apiCode, slot) {
  const normalizedSlot = String(slot || '').toLowerCase();
  if (!BACKUP_SLOTS.includes(normalizedSlot)) {
    throw new Error('Invalid backup slot');
  }
  const endpoint = getBackupEndpoint(workerUrl, normalizedSlot);
  const headers = getSyncHeaders(apiCode);

  if (!workerUrl) throw new Error('Please enter Worker URL first');
  if (!headers) throw new Error('Please enter API code first');

  const res = await fetch(endpoint, {
    method: 'GET',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pushCloudflareBackup(workerUrl, apiCode, slot) {
  const normalizedSlot = String(slot || '').toLowerCase();
  if (!BACKUP_SLOTS.includes(normalizedSlot)) {
    throw new Error('Invalid backup slot');
  }
  const endpoint = getBackupEndpoint(workerUrl, normalizedSlot);
  const headers = getSyncHeaders(apiCode);

  if (!workerUrl) throw new Error('Please enter Worker URL first');
  if (!headers) throw new Error('Please enter API code first');

  const res = await fetch(endpoint, {
    method: 'PUT',
    headers
  });

  if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
  return res.json();
}

export async function pushCloudflareState(workerUrl, apiCode, state, baseRevision = null) {
  const { endpoint, headers } = buildConfiguredSync(workerUrl, apiCode);
  const putState = async (revision, nextState = state) =>
    fetch(endpoint, {
      method: 'PUT',
      headers,
      body: JSON.stringify(buildExportData(nextState, revision))
    });
  const fetchLatestState = async () => {
    const latest = await fetch(endpoint, {
      method: 'GET',
      headers
    });
    if (!latest.ok) throw new Error(`HTTP ${latest.status}: ${latest.statusText}`);
    return latest.json();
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

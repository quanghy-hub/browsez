import { sanitizeHeaderValue, getEndpoints } from '../shared/sync-core/client.js';

export const SYNC_APP_ID = 'homepage';
export const BACKUP_SLOTS = ['a', 'b'];

export function getStateEndpoint(workerUrl) {
  return getEndpoints(workerUrl, SYNC_APP_ID).state;
}

export function getBackupEndpoint(workerUrl, slot) {
  return getEndpoints(workerUrl, SYNC_APP_ID).backup(slot);
}

export function getSyncHeaders(apiCode) {
  const token = sanitizeHeaderValue(apiCode);
  if (!token) return null;
  return {
    Authorization: 'Bearer ' + token,
    'Content-Type': 'application/json'
  };
}

export function buildConfiguredSync(workerUrl, apiCode) {
  if (!workerUrl) throw new Error('Please enter Worker URL first');
  const headers = getSyncHeaders(apiCode);
  if (!headers) throw new Error('Please enter API code first');
  const endpoint = getStateEndpoint(workerUrl);

  return { endpoint, headers };
}

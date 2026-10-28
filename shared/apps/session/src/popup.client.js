async function send(type, payload = {}) {
  if (globalThis.BrowsezFoundation?.sendRuntimeMessage) {
    return globalThis.BrowsezFoundation.sendRuntimeMessage(type, payload, { unwrapResult: true });
  }
  const response = await chrome.runtime.sendMessage({ type, ...payload });
  if (!response?.ok) {
    throw new Error(response?.error || "Extension command failed.");
  }
  return response.data;
}

// Asks for the site's host and its parent domains in one prompt (login
// cookies often live on the parent). With `optional`, a refusal is not an
// error: the site keeps working with the access it already has.
async function ensureSitePermission(input, { optional = false } = {}) {
  const normalized = normalizeSiteInput(input);
  if (!normalized) {
    throw new Error("Active tab is not an http or https page.");
  }
  const origins = sitePermissionOrigins(normalized.host);
  const hasPermission = await chrome.permissions.contains({ origins });
  if (hasPermission) {
    return;
  }
  const granted = await chrome.permissions.request({ origins });
  if (!granted && !optional) {
    throw new Error("Site permission was not granted.");
  }
}

function cloneData(value) {
  if (globalThis.BrowsezFoundation?.deepClone) {
    return globalThis.BrowsezFoundation.deepClone(value);
  }
  return JSON.parse(JSON.stringify(value));
}

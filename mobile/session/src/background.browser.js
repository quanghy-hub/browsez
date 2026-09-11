function permissionOriginsForHost(host) {
  if (globalThis.BrowsezUrl?.permissionOriginsForHost) {
    return globalThis.BrowsezUrl.permissionOriginsForHost(host);
  }
  return [`http://${host}/*`, `https://${host}/*`];
}

function findSiteByUrl(state, url) {
  const normalized = normalizeSiteInput(url);
  if (!normalized) {
    return null;
  }
  return (
    state.sites.find(
      (site) =>
        normalized.host === site.host ||
        normalized.host.endsWith(`.${site.host}`),
    ) || null
  );
}

function ensureTabMatchesSite(tab, site) {
  const normalized = normalizeSiteInput(tab?.url);
  if (
    !normalized ||
    !(
      normalized.host === site.host || normalized.host.endsWith(`.${site.host}`)
    )
  ) {
    throw new Error(
      `Open ${site.host} in the active tab before using this session.`,
    );
  }
}

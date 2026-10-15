async function getCookieStoreIdForTab(tabId) {
  const stores = await chrome.cookies.getAllCookieStores();
  const store = stores.find((item) => item.tabIds.includes(tabId));
  return store?.id;
}

async function getSiteCookies(site, storeId) {
  const details = { domain: site.host };
  if (storeId) {
    details.storeId = storeId;
  }
  return chrome.cookies.getAll(details);
}

function snapshotCookie(cookie) {
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.domain,
    hostOnly: cookie.hostOnly,
    path: cookie.path,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite,
    expirationDate: cookie.expirationDate,
    storeId: cookie.storeId,
    partitionKey: cookie.partitionKey || null,
  };
}

async function removeCookies(cookies, activeStoreId) {
  let removed = 0;
  for (const cookie of cookies) {
    const details = {
      url: cookieUrl(cookie),
      name: cookie.name,
      storeId: activeStoreId || cookie.storeId,
    };
    if (cookie.partitionKey) {
      details.partitionKey = cookie.partitionKey;
    }
    const result = await withPartitionFallback(
      () => chrome.cookies.remove(details),
      details,
    );
    if (result) {
      removed += 1;
    }
  }
  return removed;
}

// Cookies restored for a site must belong to that site: its host or a
// subdomain (what getSiteCookies captures). The cookie domain also decides
// the URL a cookie is written to, so a synced or imported session could
// otherwise plant cookies on any granted site.
function cookieBelongsToHost(cookie, host) {
  const siteHost = String(host || "").toLowerCase();
  const cookieHost = String(cookie?.domain || "")
    .replace(/^\./, "")
    .toLowerCase();
  return Boolean(
    siteHost &&
      cookieHost &&
      (cookieHost === siteHost || cookieHost.endsWith(`.${siteHost}`)),
  );
}

async function setCookies(cookies, activeStoreId, allowedHost) {
  let restored = 0;
  for (const cookie of cookies) {
    if (!cookieBelongsToHost(cookie, allowedHost)) {
      continue;
    }
    const details = {
      url: cookieUrl(cookie),
      name: cookie.name,
      value: cookie.value,
      path: cookie.path || "/",
      secure: Boolean(cookie.secure),
      httpOnly: Boolean(cookie.httpOnly),
      sameSite: cookie.sameSite,
      storeId: activeStoreId || cookie.storeId,
    };
    if (!cookie.hostOnly && cookie.domain) {
      details.domain = cookie.domain;
    }
    if (cookie.expirationDate) {
      details.expirationDate = cookie.expirationDate;
    }
    if (cookie.partitionKey) {
      details.partitionKey = cookie.partitionKey;
    }
    const result = await withPartitionFallback(
      () => chrome.cookies.set(details),
      details,
    );
    if (result) {
      restored += 1;
    }
  }
  return restored;
}

async function withPartitionFallback(operation, details) {
  try {
    return await operation();
  } catch (error) {
    if (!details.partitionKey) {
      throw error;
    }
    const retryDetails = { ...details };
    delete retryDetails.partitionKey;
    return details.value === undefined
      ? chrome.cookies.remove(retryDetails)
      : chrome.cookies.set(retryDetails);
  }
}

function cookieUrl(cookie) {
  const protocol = cookie.secure ? "https:" : "http:";
  const host = String(cookie.domain || "").replace(/^\./, "");
  const path = cookie.path && cookie.path.startsWith("/") ? cookie.path : "/";
  return `${protocol}//${host}${path}`;
}

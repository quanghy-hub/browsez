async function getCookieStoreIdForTab(tabId) {
  const stores = await chrome.cookies.getAllCookieStores();
  const store = stores.find((item) => item.tabIds.includes(tabId));
  return store?.id;
}

// The site's own cookies (its host and subdomains) plus the domain cookies
// its parent domains share with it, e.g. a login cookie on .example.com for
// www.example.com. Parent domains need their own host permission; without
// it Chrome simply returns none of their cookies.
async function getSiteCookies(site, storeId) {
  const [host, ...parents] = siteCookieDomains(site.host);
  const query = (domain) =>
    chrome.cookies.getAll(storeId ? { domain, storeId } : { domain });
  const cookies = await query(host);
  for (const parent of parents) {
    // A parent query also returns its other subdomains; keep only cookies
    // set on the parent itself and sent to subdomains.
    (await query(parent)).forEach((cookie) => {
      if (!cookie.hostOnly && cookieDomainOf(cookie) === parent) {
        cookies.push(cookie);
      }
    });
  }
  return cookies;
}

function cookieDomainOf(cookie) {
  return String(cookie?.domain || "")
    .replace(/^\./, "")
    .toLowerCase();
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

// Cookies restored for a site must belong to that site: its host, a
// subdomain or one of its parent domains (what getSiteCookies captures). The
// cookie domain also decides the URL a cookie is written to, so a synced or
// imported session could otherwise plant cookies on any granted site.
function cookieBelongsToHost(cookie, host) {
  const siteHost = String(host || "").toLowerCase();
  const cookieHost = cookieDomainOf(cookie);
  return Boolean(
    siteHost &&
      cookieHost &&
      (cookieHost.endsWith(`.${siteHost}`) ||
        siteCookieDomains(siteHost).includes(cookieHost)),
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

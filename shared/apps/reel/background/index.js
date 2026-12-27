import {
  getMediaKind,
  rememberMediaCandidate,
  getTabCandidates,
  loadTabCandidates,
  clearTabCandidates,
  MEDIA_URL_PATTERNS,
} from "./media.js";
import { sendToNativeHost } from "./native.js";
import {
  buildNativeRequest,
  isExtensionPageSender,
  isContentScriptSender,
} from "./nativeRequest.js";

const EXTENSION_BASE_URL = chrome.runtime.getURL("");
const DOWNLOADS_URL = chrome.runtime.getURL("downloads.html");
const PROBE_TIMEOUT_MS = 2500;
const MAX_PROBE_REDIRECTS = 5;
let downloadsWindowId = null;
let openDownloadsWindowPromise = null;

function parseIpv4(hostname) {
  const parts = String(hostname).split(".");
  if (parts.length !== 4 || parts.some((part) => !/^\d+$/.test(part))) return null;
  const nums = parts.map((part) => Number(part));
  if (nums.some((num) => !Number.isInteger(num) || num < 0 || num > 255)) return null;
  return nums;
}

function isPrivateOrReservedIpv4(nums) {
  const [a, b] = nums;
  if (a === 0) return true; // 0.0.0.0/8 "this host"
  if (a === 10) return true; // private
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT shared space
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reserved (240/4) + broadcast
  return false;
}

// Also reject the documentation ranges by full triple/prefix.
function isReservedIpv4(nums) {
  if (isPrivateOrReservedIpv4(nums)) return true;
  const [a, b, c] = nums;
  if (a === 192 && b === 0 && c === 2) return true; // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  return false;
}

function isPrivateOrReservedIpv6(hostname) {
  let host = String(hostname || "").toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (!host.includes(":")) return false;
  // Strip zone id if present.
  host = host.split("%")[0];
  if (host === "::" || host === "::1") return true;
  // IPv4-mapped/compatible embedded address (::ffff:7f00:1 form is what
  // the URL parser emits; also handle a dotted tail defensively).
  const mappedDotted = host.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (mappedDotted) {
    const nums = parseIpv4(mappedDotted[1]);
    if (nums && isReservedIpv4(nums)) return true;
    if (host.startsWith("::ffff:") || host.startsWith("::")) return true;
  }
  // ::ffff:7f00:1 style mapped IPv4: decode last two hextets.
  const mappedHex = host.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    const nums = [(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255];
    if (isReservedIpv4(nums)) return true;
  }
  const firstHextet = host.split(":")[0];
  const first = firstHextet ? parseInt(firstHextet || "0", 16) : 0;
  if (Number.isFinite(first)) {
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
    if ((first & 0xff00) === 0xff00) return true; // multicast
    if (first === 0x2001) {
      const second = parseInt(host.split(":")[1] || "0", 16);
      if (second === 0x0db8) return true; // documentation
    }
    if (first === 0x0100) return true; // 100::/64 discard-only (conservative)
  }
  return false;
}

// SSRF hardening for the auto header probe: lexical/hostname checks only
// (private/reserved IP literals, localhost/internal suffixes, no userinfo,
// redirect hops revalidated). Residual limit (mitigated, not fixed): an MV3
// worker has no DNS API, so a public hostname resolving/rebinding to a
// private address cannot be detected here; HEAD + credentials:"omit" +
// short timeout bound the impact.
function isBlockedProbeHost(hostname) {
  if (!hostname || typeof hostname !== "string") return true;
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local")) return true;
  if (host === "localdomain" || host.endsWith(".localdomain")) return true;
  if (host === "broadcasthost") return true;
  // Internal/LAN suffixes, matching the fetch-image URL checks elsewhere.
  if (/\.(home|corp|lan|internal|intranet|private)$/.test(host)) return true;
  if (host.includes(":")) return isPrivateOrReservedIpv6(host);
  if (host.includes(".")) {
    const nums = parseIpv4(host);
    if (nums) return isReservedIpv4(nums);
  }
  return false;
}

function isProbeableHttpUrl(rawUrl) {
  if (typeof rawUrl !== "string" || !rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    // Reject userinfo rather than silently using embedded credentials.
    if (parsed.username || parsed.password) return false;
    const hostname = parsed.hostname;
    if (!hostname || !hostname.includes(".")) return false;
    if (isBlockedProbeHost(hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

function probeFailure(status, error, finalUrl, extra = {}) {
  return {
    success: false,
    ...(status != null ? { status } : {}),
    error: error || "Probe failed",
    reason: error || "",
    ...(finalUrl ? { finalUrl } : {}),
    ...extra,
  };
}

async function probeUrlHeaders(rawUrl) {
  if (!isProbeableHttpUrl(rawUrl)) {
    return probeFailure(null, "Non-probeable URL");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
  let currentUrl = rawUrl;
  try {
    for (let hop = 0; hop <= MAX_PROBE_REDIRECTS; hop += 1) {
      if (!isProbeableHttpUrl(currentUrl)) {
        return probeFailure(null, "Non-probeable URL", currentUrl);
      }
      let response;
      try {
        response = await fetch(currentUrl, {
          method: "HEAD",
          redirect: "manual",
          credentials: "omit",
          signal: controller.signal,
        });
      } catch (error) {
        if (error?.name === "AbortError") {
          return probeFailure(null, "Probe timed out", currentUrl);
        }
        return probeFailure(
          null,
          error?.message || "Probe failed",
          currentUrl,
        );
      }
      const status = response.status;
      const isRedirect =
        status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
      const headers = response.headers;
      const headerValue = (name) => {
        try {
          return headers?.get?.(name) || "";
        } catch {
          return "";
        }
      };
      const base = {
        status,
        contentType: headerValue("content-type"),
        contentDisposition: headerValue("content-disposition"),
      };
      if (isRedirect) {
        const location = headerValue("location");
        if (!location) {
          return probeFailure(
            status,
            response.statusText || `HTTP ${status} redirect without Location`,
            currentUrl,
            base,
          );
        }
        if (hop >= MAX_PROBE_REDIRECTS) {
          return probeFailure(status, "Too many redirects", currentUrl, base);
        }
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl).toString();
        } catch {
          return probeFailure(status, "Invalid redirect location", currentUrl, base);
        }
        if (!isProbeableHttpUrl(nextUrl)) {
          return probeFailure(status, "Redirect to non-probeable URL", currentUrl, base);
        }
        currentUrl = nextUrl;
        continue;
      }
      if (response.ok) {
        return {
          success: true,
          status,
          contentType: base.contentType,
          contentDisposition: base.contentDisposition,
          finalUrl: response.url || currentUrl,
        };
      }
      const reasonText = response.statusText || `HTTP ${status}`;
      return {
        success: false,
        status,
        error: reasonText,
        reason: response.statusText || "",
        contentType: base.contentType,
        contentDisposition: base.contentDisposition,
        finalUrl: response.url || currentUrl,
      };
    }
    return probeFailure(null, "Too many redirects", currentUrl);
  } catch (error) {
    console.warn("[reel] probe_url_headers failed:", error);
    return probeFailure(null, error?.message || "Probe failed", currentUrl);
  } finally {
    clearTimeout(timer);
  }
}

function openDownloadsWindow() {
  if (openDownloadsWindowPromise) return openDownloadsWindowPromise;
  const promise = (async () => {
    if (downloadsWindowId != null) {
      try {
        await chrome.windows.update(downloadsWindowId, { focused: true });
        return { success: true, windowId: downloadsWindowId };
      } catch (error) {
        console.warn("[reel] focusing downloads window failed:", error);
        downloadsWindowId = null;
      }
    }
    try {
      const windows = await chrome.windows.getAll({
        populate: true,
        windowTypes: ["popup"],
      });
      const existing = windows.find((win) =>
        (win.tabs || []).some((tab) => tab.url === DOWNLOADS_URL),
      );
      if (existing?.id != null) {
        downloadsWindowId = existing.id;
        await chrome.windows.update(existing.id, { focused: true });
        return { success: true, windowId: existing.id };
      }
      const created = await chrome.windows.create({
        url: DOWNLOADS_URL,
        type: "popup",
        width: 540,
        height: 640,
        focused: true,
      });
      downloadsWindowId = created?.id ?? null;
      return { success: true, windowId: downloadsWindowId };
    } catch (error) {
      console.warn("[reel] opening downloads window failed:", error);
      return { success: false, error: error?.message || "Could not open window" };
    }
  })();
  openDownloadsWindowPromise = promise;
  // Memoize only while in flight so concurrent callers share one window;
  // once settled, the next call re-checks (downloadsWindowId path above).
  promise.finally(() => {
    if (openDownloadsWindowPromise === promise) openDownloadsWindowPromise = null;
  });
  return promise;
}

chrome.windows?.onRemoved?.addListener((windowId) => {
  if (windowId === downloadsWindowId) downloadsWindowId = null;
});

function recordWebRequest(details) {
  const kind = getMediaKind(details.url, details.type);
  if (!kind) return;
  rememberMediaCandidate(details.tabId, {
    url: details.url,
    type: details.type,
    source: `webRequest:${details.type}`,
    time: details.timeStamp || Date.now(),
  }).catch((error) => {
    console.warn("[reel] recording webRequest media candidate failed:", error);
  });
}

// Media element requests are always media. XHR/fetch, object and other
// requests are only seen when their URL looks like a stream, so ordinary
// API calls on every page never wake the worker.
chrome.webRequest.onBeforeRequest.addListener(recordWebRequest, {
  urls: ["<all_urls>"],
  types: ["media"],
});
chrome.webRequest.onBeforeRequest.addListener(recordWebRequest, {
  urls: MEDIA_URL_PATTERNS,
  types: ["xmlhttprequest", "object", "other"],
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTabCandidates(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === "loading") {
    clearTabCandidates(tabId);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender?.id !== chrome.runtime.id) return false;
  const fromExtensionPage = isExtensionPageSender(sender, EXTENSION_BASE_URL);

  if (message?.action === "record_media_candidates") {
    const tabId = sender.tab?.id;
    const candidates = Array.isArray(message.candidates)
      ? message.candidates.slice(0, 100)
      : [];
    (async () => {
      let stored = 0;
      let rejected = candidates.length;
      try {
        const results = await Promise.all(
          candidates.map((candidate) =>
            rememberMediaCandidate(tabId, {
              ...candidate,
              source: candidate?.source || "content",
              pageUrl: sender.tab?.url || "",
            }),
          ),
        );
        stored = results.filter(Boolean).length;
        rejected = candidates.length - stored;
      } catch (error) {
        console.warn("[reel] record_media_candidates failed:", error);
        stored = 0;
        rejected = candidates.length;
      }
      sendResponse({
        success: true,
        count: getTabCandidates(tabId).length,
        stored,
        rejected,
        storedCount: stored,
        rejectedCount: rejected,
      });
    })();
    return true;
  }

  if (message?.action === "get_media_candidates") {
    const respond = (tabId) => {
      loadTabCandidates(tabId)
        .then((candidates) => sendResponse({ success: true, candidates }))
        .catch((error) => {
          console.warn("[reel] get_media_candidates failed:", error);
          sendResponse({
            success: false,
            error: error?.message || "Could not load media candidates",
            candidates: [],
          });
        });
    };

    // A content script may only read its own tab's candidates.
    if (sender.tab?.id != null) {
      respond(sender.tab.id);
      return true;
    }

    if (fromExtensionPage && message.tabId != null) {
      respond(message.tabId);
      return true;
    }

    // Active-tab fallback is for extension pages only; a tab-less web
    // sender must not be able to read whatever tab happens to be active.
    if (!fromExtensionPage) {
      sendResponse({ success: false, error: "Extension page only" });
      return false;
    }

    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      if (chrome.runtime.lastError) {
        sendResponse({
          success: false,
          error: chrome.runtime.lastError.message,
        });
        return;
      }
      respond(tabs[0]?.id);
    });
    return true;
  }

  if (message?.action === "clear_media_candidates") {
    const tabId = sender.tab?.id ?? (fromExtensionPage ? message.tabId : null);
    if (tabId != null) clearTabCandidates(tabId);
    sendResponse({ success: true });
    return false;
  }

  if (message?.action === "open_downloads_window") {
    // Extension pages (popup/downloads) OR this extension's own top-frame
    // content script (the download modal, whose sender.url is the web
    // page). Scoped to this action only; page scripts cannot send.
    const fromContentScript = isContentScriptSender(sender, chrome.runtime.id);
    if (!fromExtensionPage && !fromContentScript) {
      sendResponse({ success: false, error: "Extension page only" });
      return false;
    }
    openDownloadsWindow()
      .then((res) => sendResponse(res))
      .catch((error) => {
        console.warn("[reel] open_downloads_window failed:", error);
        sendResponse({ success: false, error: error?.message || "Could not open window" });
      });
    return true;
  }

  if (message?.action === "probe_url_headers") {
    if (!fromExtensionPage) {
      sendResponse({ success: false, error: "Extension page only" });
      return false;
    }
    probeUrlHeaders(message.url)
      .then((res) => sendResponse(res))
      .catch((error) => {
        console.warn("[reel] probe_url_headers failed:", error);
        sendResponse({ success: false, error: error?.message || "Probe failed" });
      });
    return true;
  }

  const { request, error } = buildNativeRequest(message, sender, {
    extensionId: chrome.runtime.id,
    extensionBaseUrl: EXTENSION_BASE_URL,
  });
  if (!request) {
    sendResponse({ success: false, error });
    return false;
  }

  sendToNativeHost(request, (response) => {
    sendResponse(response);
  });
  return true;
});

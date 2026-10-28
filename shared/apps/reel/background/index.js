import {
  getMediaKind,
  rememberMediaCandidate,
  getTabCandidates,
  loadTabCandidates,
  clearTabCandidates,
  MEDIA_URL_PATTERNS,
} from "./media.js";
import { sendToNativeHost } from "./native.js";
import { buildNativeRequest, isExtensionPageSender } from "./nativeRequest.js";

const EXTENSION_BASE_URL = chrome.runtime.getURL("");

function recordWebRequest(details) {
  const kind = getMediaKind(details.url, details.type);
  if (!kind) return;
  rememberMediaCandidate(details.tabId, {
    url: details.url,
    type: details.type,
    source: `webRequest:${details.type}`,
    time: details.timeStamp || Date.now(),
  }).catch(() => {});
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
    Promise.all(
      candidates.map((candidate) =>
        rememberMediaCandidate(tabId, {
          ...candidate,
          source: candidate?.source || "content",
          pageUrl: sender.tab?.url || "",
        }),
      ),
    )
      .catch(() => {})
      .then(() =>
        sendResponse({ success: true, count: getTabCandidates(tabId).length }),
      );
    return true;
  }

  if (message?.action === "get_media_candidates") {
    const respond = (tabId) => {
      loadTabCandidates(tabId).then((candidates) =>
        sendResponse({ success: true, candidates }),
      );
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

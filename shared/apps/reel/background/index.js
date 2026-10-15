import {
  getMediaKind,
  rememberMediaCandidate,
  getTabCandidates,
  clearTabCandidates,
} from "./media.js";
import { sendToNativeHost } from "./native.js";
import { buildNativeRequest, isExtensionPageSender } from "./nativeRequest.js";

const EXTENSION_BASE_URL = chrome.runtime.getURL("");

// Only resource types that can carry media/manifests; skips images, scripts,
// stylesheets, fonts, documents, etc. so the worker isn't woken for them.
const MEDIA_REQUEST_TYPES = ["media", "xmlhttprequest", "object", "other"];

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const kind = getMediaKind(details.url, details.type);
    if (!kind) return;
    rememberMediaCandidate(details.tabId, {
      url: details.url,
      type: details.type,
      source: `webRequest:${details.type}`,
      time: details.timeStamp || Date.now(),
    });
  },
  { urls: ["<all_urls>"], types: MEDIA_REQUEST_TYPES },
);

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
    for (const candidate of candidates) {
      rememberMediaCandidate(tabId, {
        ...candidate,
        source: candidate?.source || "content",
        pageUrl: sender.tab?.url || "",
      });
    }
    sendResponse({ success: true, count: getTabCandidates(tabId).length });
    return false;
  }

  if (message?.action === "get_media_candidates") {
    const respond = (tabId) => {
      sendResponse({ success: true, candidates: getTabCandidates(tabId) });
    };

    // A content script may only read its own tab's candidates.
    if (sender.tab?.id != null) {
      respond(sender.tab.id);
      return false;
    }

    if (fromExtensionPage && message.tabId != null) {
      respond(message.tabId);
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

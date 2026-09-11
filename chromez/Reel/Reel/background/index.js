import {
  getMediaKind,
  rememberMediaCandidate,
  getTabCandidates,
  clearTabCandidates,
} from "./media.js";
import { sendToNativeHost } from "./native.js";

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    const kind = getMediaKind(details.url, details.type);
    if (!kind) return;
    rememberMediaCandidate(details.tabId, {
      url: details.url,
      kind,
      source: `webRequest:${details.type}`,
      time: details.timeStamp || Date.now(),
    });
  },
  { urls: ["<all_urls>"] },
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
  if (message?.action === "record_media_candidates") {
    const tabId = sender.tab?.id;
    for (const candidate of message.candidates || []) {
      rememberMediaCandidate(tabId, {
        ...candidate,
        source: candidate.source || "content",
        pageUrl: message.page_url || sender.tab?.url || "",
      });
    }
    sendResponse({ success: true, count: getTabCandidates(tabId).length });
    return false;
  }

  if (message?.action === "get_media_candidates") {
    const respond = (tabId) => {
      sendResponse({ success: true, candidates: getTabCandidates(tabId) });
    };

    if (message.tabId != null) {
      respond(message.tabId);
      return false;
    }

    if (sender.tab?.id != null) {
      respond(sender.tab.id);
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
    const tabId = message.tabId ?? sender.tab?.id;
    if (tabId != null) clearTabCandidates(tabId);
    sendResponse({ success: true });
    return false;
  }

  sendToNativeHost(message, (response) => {
    sendResponse(response);
  });
  return true;
});

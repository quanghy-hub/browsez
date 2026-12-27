import {
  getActiveTab,
  normalizePlayableUrl,
  pickBestMediaCandidate,
  sendToBackground,
} from "./utils.js";
import { isUsableTabUrl } from "./url-kit/index.js";

export async function getPopupPageContext(url) {
  const activeTab = await getActiveTab();
  const pageUrl = normalizePlayableUrl(activeTab?.url || "");
  const pageTitle = activeTab?.title || "";
  const samePage = pageUrl && samePageUrl(pageUrl, url);
  if (!samePage) {
    // Pasted/other-tab URL: no tab media context is known for this URL.
    // samePage:false lets callers treat hasVideoStream as unknown (null)
    // instead of falsely "no video stream" (fallbackUrl "").
    return { pageUrl: url, pageTitle: "", fallbackUrl: "", samePage: false };
  }

  const mediaResponse = await sendToBackground({
    action: "get_media_candidates",
    tabId: activeTab.id,
  });
  const candidate = pickBestMediaCandidate(
    mediaResponse?.success ? mediaResponse.candidates : [],
  );

  return {
    pageUrl,
    pageTitle,
    fallbackUrl: candidate?.url || "",
    samePage: true,
  };
}

export async function getCurrentTabPlayableUrl() {
  const activeTab = await getActiveTab();
  const tabUrl = normalizePlayableUrl(activeTab?.url || "");
  return isUsableTabUrl(tabUrl) ? tabUrl : "";
}

function isYoutubeWatchUrl(parsed) {
  return (
    /(?:^|\.)youtube\.com$/i.test(parsed.hostname) &&
    parsed.pathname === "/watch"
  );
}

function samePageUrl(left, right) {
  try {
    const a = new URL(left);
    const b = new URL(right);
    if (a.origin !== b.origin || a.pathname !== b.pathname) return false;
    // YouTube watch pages are only the same page for the same video id;
    // other query params (t=, list=, tracking) do not change the page.
    if (isYoutubeWatchUrl(a) || isYoutubeWatchUrl(b)) {
      const videoA = a.searchParams.get("v");
      const videoB = b.searchParams.get("v");
      return Boolean(videoA) && videoA === videoB;
    }
    return true;
  } catch {
    return false;
  }
}

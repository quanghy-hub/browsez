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
    return { pageUrl: url, pageTitle: "", fallbackUrl: "" };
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
  };
}

export async function getCurrentTabPlayableUrl() {
  const activeTab = await getActiveTab();
  const tabUrl = normalizePlayableUrl(activeTab?.url || "");
  return isUsableTabUrl(tabUrl) ? tabUrl : "";
}

function samePageUrl(left, right) {
  try {
    const a = new URL(left);
    const b = new URL(right);
    a.hash = "";
    b.hash = "";
    return a.href === b.href;
  } catch {
    return false;
  }
}

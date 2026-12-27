import { getActiveTab } from "./popup-kit/popup-core.js";
import { clampNumber, sendRuntimeMessage } from "./foundation-kit/index.js";
import { normalizeUrl } from "./url-kit/index.js";
import { scoreMediaCandidate, pickBestMediaCandidate } from "./media-detector/index.js";

import { isMagnetUrl } from "./engineRouter.js";

export {
  getActiveTab,
  clampNumber,
  isMagnetUrl,
  scoreMediaCandidate,
  pickBestMediaCandidate,
};

export function normalizePlayableUrl(value) {
  const url = normalizeUrl(value);
  if (!url) return "";

  try {
    const parsed = new URL(url);
    if (
      parsed.hostname === "music.youtube.com" &&
      parsed.pathname === "/watch" &&
      parsed.searchParams.get("v")
    ) {
      const videoId = parsed.searchParams.get("v");
      return `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
    }
  } catch {
    return "";
  }

  return url;
}

export function normalizeDownloadSource(value, tool) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  if ((tool === "auto" || tool === "gopeed") && isMagnetUrl(raw)) {
    return raw;
  }
  return normalizePlayableUrl(raw);
}

export function isFacebookReelsListing(url) {
  try {
    const parsed = new URL(url);
    return (
      parsed.hostname.endsWith("facebook.com") &&
      parsed.pathname.replace(/\/+$/, "").endsWith("/reels") &&
      !/\/reel\/\d+/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function sendToBackground(message) {
  return sendRuntimeMessage(message, {}, { alwaysResolve: true }).then((res) => {
    if (res?.ok === false && res?.error) {
      return { success: false, error: res.error };
    }
    return res;
  });
}

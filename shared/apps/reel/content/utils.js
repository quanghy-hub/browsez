window.Reel = window.Reel || {};

const host = window.location.hostname;
let platform = "html5";
if (host.includes("youtube.com")) platform = "youtube";
if (host.includes("x.com") || host.includes("twitter.com"))
  platform = "twitter";
if (host.includes("tiktok.com")) platform = "tiktok";
if (host.includes("instagram.com")) platform = "instagram";
if (host.includes("facebook.com")) platform = "facebook";
Reel.platform = platform;

// Classification and scoring come from popup/media-detector (BrowsezMedia,
// loaded before this file by the manifest) so all contexts agree.
Reel.getMediaKind = function (url = "") {
  return globalThis.BrowsezMedia?.getMediaKind?.(url) || "";
};

Reel.scoreMediaCandidate = function (candidate) {
  return globalThis.BrowsezMedia?.scoreMediaCandidate?.(candidate) ?? 0;
};

Reel.clampNumber = function (value, fallback, min, max) {
  if (globalThis.BrowsezFoundation?.clampNumber) {
    return globalThis.BrowsezFoundation.clampNumber(value, fallback, min, max);
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
};

Reel.cleanTitle = function (value) {
  if (globalThis.BrowsezFoundation?.cleanTitle) {
    return globalThis.BrowsezFoundation.cleanTitle(value);
  }
  return (value || "")
    .replace(/[\\/:*?"<>|\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
};

Reel.getPageVideoTitle = function (videoElement, extractedTitle) {
  const metaTitle = document.querySelector(
    'meta[property="og:title"], meta[name="twitter:title"]',
  )?.content;
  const candidates = [
    videoElement?.getAttribute?.("title"),
    videoElement?.getAttribute?.("aria-label"),
    metaTitle,
    document.title,
    extractedTitle,
  ];

  for (const candidate of candidates) {
    const cleaned = Reel.cleanTitle(candidate);
    if (cleaned) return cleaned.slice(0, 160);
  }

  return "";
};

Reel.buildFallbackInfo = function (videoElement, targetUrl, errorMessage) {
  const title = Reel.getPageVideoTitle(videoElement, "");
  return {
    status: "partial",
    title: title || "Video",
    thumbnail:
      document.querySelector(
        'meta[property="og:image"], meta[name="twitter:image"]',
      )?.content || "",
    duration: "Unknown",
    resolutions: [{ label: "Best Quality (Default)", value: "best" }],
    effective_url: targetUrl,
    message: errorMessage || "",
  };
};

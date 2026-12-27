window.Reel = window.Reel || {};

const host = String(window.location.hostname || "").toLowerCase();
const isHost = (domain) => host === domain || host.endsWith(`.${domain}`);
let platform = "html5";
if (isHost("youtube.com")) platform = "youtube";
else if (isHost("x.com") || isHost("twitter.com")) platform = "twitter";
else if (isHost("tiktok.com")) platform = "tiktok";
else if (isHost("instagram.com")) platform = "instagram";
else if (isHost("facebook.com")) platform = "facebook";
Reel.platform = platform;

// Classification and scoring come from popup/media-detector (BrowsezMedia,
// loaded before this file by the manifest) so all contexts agree.
Reel.__missingDepsWarned = Reel.__missingDepsWarned || {};
Reel.warnMissingDependencyOnce = function (name) {
  if (Reel.__missingDepsWarned[name]) return;
  Reel.__missingDepsWarned[name] = true;
  console.warn(`[Reel] ${name} is missing; related Reel features are degraded.`);
};

Reel.getMediaKind = function (url = "") {
  if (!globalThis.BrowsezMedia?.getMediaKind) {
    Reel.warnMissingDependencyOnce("BrowsezMedia");
    return "";
  }
  return globalThis.BrowsezMedia.getMediaKind(url) || "";
};

Reel.scoreMediaCandidate = function (candidate) {
  if (!globalThis.BrowsezMedia?.scoreMediaCandidate) {
    Reel.warnMissingDependencyOnce("BrowsezMedia");
    return 0;
  }
  return globalThis.BrowsezMedia.scoreMediaCandidate(candidate) ?? 0;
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
    return String(globalThis.BrowsezFoundation.cleanTitle(value) || "")
      .replace(/^[\s.]+|[\s.]+$/g, "");
  }
  return (value || "")
    .replace(/[\\/:*?"<>|\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[\s.]+|[\s.]+$/g, "");
};

Reel.getPageVideoTitle = function (videoElement, extractedTitle) {
  const metaTitle = document.querySelector(
    'meta[property="og:title"], meta[name="twitter:title"]',
  )?.content;
  const candidates = [
    videoElement?.getAttribute?.("title"),
    videoElement?.getAttribute?.("aria-label"),
    extractedTitle,
    metaTitle,
    document.title,
  ];

  for (const candidate of candidates) {
    const cleaned = Reel.cleanTitle(candidate);
    if (cleaned) return Array.from(cleaned).slice(0, 160).join("");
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

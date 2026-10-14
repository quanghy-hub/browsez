window.Reel = window.Reel || {};

Reel.supportedLangs = {
  af: "af",
  am: "am",
  ar: "ar",
  as: "as",
  az: "az",
  be: "be",
  bg: "bg",
  bn: "bn",
  bs: "bs",
  ca: "ca",
  cs: "cs",
  da: "da",
  de: "de",
  dz: "dz",
  el: "el",
  en: "en",
  "en-GB": "en-GB",
  "en-US": "en-US",
  eo: "eo",
  es: "es",
  "es-419": "es-419",
  "es-US": "es-US",
  et: "et",
  eu: "eu",
  fa: "fa",
  fi: "fi",
  fil: "fil",
  fr: "fr",
  "fr-CA": "fr-CA",
  ga: "ga",
  gl: "gl",
  gn: "gn",
  gu: "gu",
  ha: "ha",
  hi: "hi",
  hr: "hr",
  hu: "hu",
  hy: "hy",
  id: "id",
  ig: "ig",
  is: "is",
  it: "it",
  iw: "iw",
  ja: "ja",
  jv: "jv",
  ka: "ka",
  kk: "kk",
  km: "km",
  kn: "kn",
  ko: "ko",
  ky: "ky",
  lo: "lo",
  lt: "lt",
  lv: "lv",
  mg: "mg",
  mk: "mk",
  ml: "ml",
  mn: "mn",
  mr: "mr",
  ms: "ms",
  mt: "mt",
  my: "my",
  ne: "ne",
  nl: "nl",
  no: "no",
  om: "om",
  or: "or",
  pa: "pa",
  pl: "pl",
  ps: "ps",
  pt: "pt",
  "pt-BR": "pt-BR",
  "pt-PT": "pt-PT",
  ro: "ro",
  ru: "ru",
  rw: "rw",
  si: "si",
  sk: "sk",
  sl: "sl",
  sn: "sn",
  so: "so",
  sq: "sq",
  sr: "sr",
  "sr-Latn": "sr-Latn",
  st: "st",
  sv: "sv",
  sw: "sw",
  ta: "ta",
  te: "te",
  tg: "tg",
  th: "th",
  ti: "ti",
  tk: "tk",
  tr: "tr",
  ug: "ug",
  uk: "uk",
  ur: "ur",
  uz: "uz",
  vi: "vi",
  yo: "yo",
  zh: "zh-CN",
  "zh-CN": "zh-CN",
  "zh-HK": "zh-HK",
  "zh-TW": "zh-TW",
  zu: "zu",
};

const userLang = navigator.language || "en";
Reel.langCodeForUrl =
  Reel.supportedLangs[userLang] ||
  Reel.supportedLangs[userLang.split("-")[0]] ||
  "en";

const host = window.location.hostname;
let platform = "html5";
if (host.includes("youtube.com")) platform = "youtube";
if (host.includes("x.com") || host.includes("twitter.com"))
  platform = "twitter";
if (host.includes("tiktok.com")) platform = "tiktok";
if (host.includes("instagram.com")) platform = "instagram";
if (host.includes("facebook.com")) platform = "facebook";
Reel.platform = platform;

// Classification and scoring come from shared/media-detector (BrowsezMedia,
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

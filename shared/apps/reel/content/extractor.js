window.Reel = window.Reel || {};

Reel.debugLog = function (...args) {
  if (globalThis.__REEL_DEBUG__) console.debug("[Reel]", ...args);
};

Reel.isValidHttpUrl = function (value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

Reel.getHtml5VideoUrl = function (videoElement) {
  if (!videoElement) return "";

  const candidates = [
    videoElement.currentSrc,
    videoElement.src,
    ...Array.from(videoElement.querySelectorAll?.("source") || []).map(
      (source) => source.src,
    ),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!candidate.startsWith("blob:") && !candidate.startsWith("data:")) {
      try {
        return new URL(candidate, window.location.href).href;
      } catch (error) {
        Reel.debugLog("getHtml5VideoUrl: invalid candidate URL", error);
      }
    }
  }

  return window.location.href;
};

/**
 * Direct (non-MSE) media URL of the hovered element itself, or "" when the
 * element plays a blob:/MediaSource stream and network candidates must be used.
 */
Reel.getElementMediaUrl = function (videoElement) {
  if (!videoElement) return "";
  const url = Reel.getHtml5VideoUrl(videoElement);
  if (!url || url === window.location.href || !Reel.isValidHttpUrl(url)) return "";
  return url;
};

Reel.getRecentMediaCandidates = function () {
  try {
    return performance
      .getEntriesByType("resource")
      .slice(-300)
      .reverse()
      .map((entry) => {
        const kind = Reel.getMediaKind(entry.name || "");
        if (!kind) return null;
        const startTime = Number(entry.startTime);
        return {
          url: entry.name,
          kind,
          source: "performance",
          pageUrl: window.location.href,
          time: Number.isFinite(startTime) ? startTime : Date.now(),
        };
      })
      .filter((candidate) => {
        if (!candidate) return false;
        const name = candidate.url || "";
        return !name.startsWith("blob:") && !name.startsWith("data:");
      });
  } catch (error) {
    Reel.debugLog("getRecentMediaCandidates failed", error);
    return [];
  }
};

Reel.getRecentMediaUrl = function () {
  try {
    const mediaEntry = Reel.getRecentMediaCandidates().find((entry) => {
      const name = entry.url || "";
      return (
        /(tiktokcdn|byteoversea|muscdn|akamaized|googlevideo|fbcdn|cdninstagram)/i.test(
          name,
        ) &&
        /(mime_type=video|video_mp4|\.mp4|\.m3u8|playwm|play_addr|videoplayback)/i.test(
          name,
        ) &&
        !name.startsWith("blob:") &&
        !name.startsWith("data:")
      );
    });
    if (!mediaEntry || !Reel.isValidHttpUrl(mediaEntry.url)) return "";
    return mediaEntry.url;
  } catch (error) {
    Reel.debugLog("getRecentMediaUrl failed", error);
    return "";
  }
};

Reel.__recordedCandidateUrls = Reel.__recordedCandidateUrls || new Set();
Reel.__lastRecordedAt = Reel.__lastRecordedAt || 0;
Reel.__recordFlushTimer = Reel.__recordFlushTimer || null;
Reel.__pendingRecordCandidates = Reel.__pendingRecordCandidates || [];

Reel.flushRecordedMediaCandidates = function () {
  Reel.__recordFlushTimer = null;
  const pending = Reel.__pendingRecordCandidates.splice(0);
  if (!pending.length) return;
  Reel.__lastRecordedAt = Date.now();
  try {
    const result = chrome.runtime.sendMessage(
      {
        action: "record_media_candidates",
        page_url: window.location.href,
        candidates: pending,
      },
      () => {
        const lastError = chrome.runtime?.lastError;
        if (lastError) Reel.debugLog("record_media_candidates failed", lastError.message);
      },
    );
    if (result && typeof result.catch === "function") {
      result.catch((error) => Reel.debugLog("record_media_candidates failed", error));
    }
  } catch (error) {
    Reel.debugLog("record_media_candidates failed", error);
  }
};

Reel.rememberContentMediaCandidates = function (candidates) {
  if (!Array.isArray(candidates) || !candidates.length) return;
  const fresh = candidates.filter((candidate) => {
    const url = candidate?.url;
    if (!url || Reel.__recordedCandidateUrls.has(url)) return false;
    Reel.__recordedCandidateUrls.add(url);
    return true;
  });
  if (!fresh.length) return;
  if (Reel.__recordedCandidateUrls.size > 500) Reel.__recordedCandidateUrls.clear();
  Reel.__pendingRecordCandidates.push(...fresh);

  const now = Date.now();
  const elapsed = now - (Reel.__lastRecordedAt || 0);
  if (elapsed >= 500) {
    Reel.flushRecordedMediaCandidates();
  } else if (!Reel.__recordFlushTimer) {
    Reel.__recordFlushTimer = setTimeout(
      () => Reel.flushRecordedMediaCandidates(),
      500 - elapsed,
    );
  }
};

Reel.pickBestMediaUrl = function (candidates, fallbackUrl = "") {
  const all = [
    ...candidates,
    ...(fallbackUrl
      ? [
          {
            url: fallbackUrl,
            kind: Reel.getMediaKind(fallbackUrl),
            source: "fallback",
            time: Date.now(),
          },
        ]
      : []),
  ]
    .filter((candidate) => candidate.url && candidate.kind)
    .filter(
      (candidate) =>
        !candidate.url.startsWith("blob:") &&
        !candidate.url.startsWith("data:"),
    )
    .sort((a, b) => Reel.scoreMediaCandidate(b) - Reel.scoreMediaCandidate(a));

  return all[0]?.url || "";
};

Reel.isFacebookReelsListing = function (url) {
  try {
    const parsed = new URL(url);
    return (
      (parsed.hostname === "facebook.com" ||
        parsed.hostname.endsWith(".facebook.com")) &&
      parsed.pathname.replace(/\/+$/, "").endsWith("/reels") &&
      !/\/reel\/\d+/.test(parsed.pathname)
    );
  } catch (error) {
    Reel.debugLog("isFacebookReelsListing failed", error);
    return false;
  }
};

Reel.getFallbackVideoUrl = function (videoElement) {
  const html5Url = Reel.getHtml5VideoUrl(videoElement);
  if (
    html5Url &&
    html5Url !== window.location.href &&
    Reel.isValidHttpUrl(html5Url)
  ) {
    return html5Url;
  }
  const recent = Reel.getRecentMediaUrl();
  return Reel.isValidHttpUrl(recent) ? recent : "";
};

Reel.getTargetUrl = function (videoElement) {
  if (Reel.platform === "youtube") {
    const directLink = Reel.getYoutubeVideoLink(videoElement);
    if (directLink) {
      return directLink;
    }

    let container = videoElement.closest(
      "ytd-rich-item-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-reel-item-renderer, ytd-grid-video-renderer, ytd-compact-video-renderer, ytd-video-renderer, ytd-playlist-panel-video-renderer, ytd-thumbnail",
    );
    if (container) {
      const containerLink = Reel.getYoutubeVideoLink(container);
      if (containerLink) return containerLink;
    }

    const ytPlayer = document.querySelector("#movie_player");
    if (ytPlayer && ytPlayer.getVideoData) {
      const data = ytPlayer.getVideoData();
      if (data && data.video_id) {
        const normalized = Reel.normalizeYoutubeVideoUrl(
          "https://www.youtube.com/watch?v=" + encodeURIComponent(data.video_id),
        );
        if (normalized) return normalized;
      }
    }

    if (window.location.pathname.startsWith("/shorts/")) {
      const id = window.location.pathname.split("/")[2];
      const normalized = Reel.normalizeYoutubeVideoUrl(
        "https://www.youtube.com/shorts/" + encodeURIComponent(id || ""),
      );
      if (normalized) return normalized;
    }

    const params = new URLSearchParams(window.location.search);
    const v = params.get("v");
    if (v) {
      const normalized = Reel.normalizeYoutubeVideoUrl(
        "https://www.youtube.com/watch?v=" + encodeURIComponent(v),
      );
      if (normalized) return normalized;
    }

    let current = videoElement;
    while (current && current !== document.body) {
      if (current.tagName === "A" && current.href) {
        const currentLink = Reel.normalizeYoutubeVideoUrl(current.href);
        if (currentLink) return currentLink;
      }
      current = current.parentElement;
    }

    return window.location.href;
  }
  if (Reel.platform === "twitter") {
    let article = videoElement.closest("article");
    if (article) {
      let links = Array.from(article.querySelectorAll('a[href*="/status/"]'));
      if (links.length > 0) {
        const statusLink = links.find((link) => {
          try {
            const segments = new URL(link.href).pathname
              .split("/")
              .filter(Boolean);
            const statusIndex = segments.indexOf("status");
            return (
              statusIndex >= 0 && /^\d+$/.test(segments[statusIndex + 1] || "")
            );
          } catch (error) {
            Reel.debugLog("twitter status link parse failed", error);
            return false;
          }
        });
        if (statusLink) return statusLink.href;
        return links[0].href;
      }
    }
    return window.location.href;
  }
  if (Reel.platform === "tiktok") {
    let current = videoElement.parentElement;
    let videoId = "",
      username = "";
    let wrapper = null;
    let depth = 0;
    while (current && depth < 10) {
      if (!videoId && current.id && current.id.includes("xgwrapper")) {
        wrapper = current;
        const idMatch = current.id.match(/\d{15,}/);
        if (idMatch) videoId = idMatch[0];
      }
      if (!username) {
        // Scope the author lookup to this (nearby) ancestor; reject a link
        // that belongs to a different video wrapper higher up the tree.
        const userLink = current.querySelector?.('a[href*="/@"]');
        const linkWrapper = userLink?.closest?.('[id*="xgwrapper"]');
        if (userLink && (!linkWrapper || !wrapper || linkWrapper === wrapper)) {
          const userMatch = userLink.href.match(/\/(@[^\/\?]+)/);
          if (userMatch) username = userMatch[1];
        }
      }
      if (videoId && username) break;
      current = current.parentElement;
      depth++;
    }
    if (videoId && username)
      return `https://www.tiktok.com/${username}/video/${videoId}`;
    if (videoId) return `https://www.tiktok.com/video/${videoId}`;
    return window.location.href.split("?")[0];
  }
  if (Reel.platform === "instagram") {
    let article = videoElement.closest("article");
    if (article) {
      let a = article.querySelector(
        'a[href*="/p/"], a[href*="/reels/"], a[href*="/reel/"]',
      );
      const href = a?.getAttribute?.("href");
      if (href) {
        try {
          return new URL(href, window.location.origin).href.split("?")[0];
        } catch (error) {
          Reel.debugLog("instagram link parse failed", error);
        }
      }
    }
    return window.location.href.split("?")[0];
  }
  if (Reel.platform === "facebook") {
    let href = window.location.href;
    let idMatch = href.match(/(?:v=|\/videos\/|\/reel\/|\/reels\/)(\d+)/);
    if (idMatch) return "https://www.facebook.com/reel/" + idMatch[1];
    let article = videoElement.closest('[role="article"], [data-pagelet]');
    if (article) {
      let links = Array.from(
        article.querySelectorAll(
          'a[href*="/videos/"], a[href*="/watch/"], a[href*="/reel/"]',
        ),
      );
      if (links.length > 0) {
        let aHref = links[0].href;
        let aMatch = aHref.match(/(?:v=|\/videos\/|\/reel\/|\/reels\/)(\d+)/);
        if (aMatch) return "https://www.facebook.com/reel/" + aMatch[1];
        return aHref.split("&")[0];
      }
    }
    return href.split("&")[0];
  }
  return Reel.getHtml5VideoUrl(videoElement);
};

Reel.getYoutubeVideoLink = function (element) {
  if (!element) return "";

  const link = element.matches?.(
    'a[href*="/watch?v="], a[href*="/shorts/"], a.ytp-videowall-still[href]',
  )
    ? element
    : element.closest?.(
        'a[href*="/watch?v="], a[href*="/shorts/"], a.ytp-videowall-still[href]',
      ) ||
      element.querySelector?.(
        'a[href*="/watch?v="], a[href*="/shorts/"], a.ytp-videowall-still[href]',
      );

  if (!link) return "";
  return Reel.normalizeYoutubeVideoUrl(link.href || link.getAttribute?.("href"));
};

Reel.YOUTUBE_VIDEO_ID_PATTERN = /^[A-Za-z0-9_-]{6,20}$/;
Reel.YOUTUBE_ALLOWED_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "music.youtube.com",
]);

Reel.normalizeYoutubeVideoUrl = function (rawUrl) {
  if (!rawUrl) return "";
  let url;
  try {
    url = new URL(rawUrl, window.location.origin);
  } catch (error) {
    Reel.debugLog("normalizeYoutubeVideoUrl parse failed", error);
    return "";
  }
  if (!Reel.YOUTUBE_ALLOWED_HOSTS.has(url.hostname)) return "";

  if (url.pathname.startsWith("/shorts/")) {
    const id = url.pathname.split("/").filter(Boolean)[1] || "";
    return Reel.YOUTUBE_VIDEO_ID_PATTERN.test(id)
      ? "https://www.youtube.com/shorts/" + encodeURIComponent(id)
      : "";
  }

  const id = url.searchParams.get("v");
  if (url.pathname === "/watch" && id) {
    return Reel.YOUTUBE_VIDEO_ID_PATTERN.test(id)
      ? "https://www.youtube.com/watch?v=" + encodeURIComponent(id)
      : "";
  }

  return "";
};

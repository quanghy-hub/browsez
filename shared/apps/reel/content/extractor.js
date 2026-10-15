window.Reel = window.Reel || {};

Reel.getHtml5VideoUrl = function (videoElement) {
  if (!videoElement) return "";

  const candidates = [
    videoElement.currentSrc,
    videoElement.src,
    ...Array.from(videoElement.querySelectorAll("source")).map(
      (source) => source.src,
    ),
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (!candidate.startsWith("blob:") && !candidate.startsWith("data:")) {
      return new URL(candidate, window.location.href).href;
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
  if (!url || url === window.location.href || !/^https?:/i.test(url)) return "";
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
        return {
          url: entry.name,
          kind,
          source: "performance",
          pageUrl: window.location.href,
          time: Date.now(),
        };
      })
      .filter((candidate) => {
        if (!candidate) return false;
        const name = candidate.url || "";
        return !name.startsWith("blob:") && !name.startsWith("data:");
      });
  } catch {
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
    return mediaEntry ? mediaEntry.url : "";
  } catch {
    return "";
  }
};

Reel.rememberContentMediaCandidates = function (candidates) {
  if (!candidates.length) return;
  chrome.runtime.sendMessage({
    action: "record_media_candidates",
    page_url: window.location.href,
    candidates,
  });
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
      parsed.hostname.endsWith("facebook.com") &&
      parsed.pathname.replace(/\/+$/, "").endsWith("/reels") &&
      !/\/reel\/\d+/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
};

Reel.getFallbackVideoUrl = function (videoElement) {
  const html5Url = Reel.getHtml5VideoUrl(videoElement);
  if (
    html5Url &&
    html5Url !== window.location.href &&
    !html5Url.startsWith("blob:")
  ) {
    return html5Url;
  }
  return Reel.getRecentMediaUrl();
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
      if (data && data.video_id)
        return "https://www.youtube.com/watch?v=" + data.video_id;
    }

    if (window.location.pathname.startsWith("/shorts/")) {
      const id = window.location.pathname.split("/")[2];
      if (id) return "https://www.youtube.com/shorts/" + id;
    }

    const params = new URLSearchParams(window.location.search);
    const v = params.get("v");
    if (v) return "https://www.youtube.com/watch?v=" + v;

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
        let statusLink = links.find((l) => l.href.match(/\/status\/\d+$/));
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
    let depth = 0;
    while (current && depth < 25) {
      if (!videoId && current.id && current.id.includes("xgwrapper")) {
        const idMatch = current.id.match(/\d{15,}/);
        if (idMatch) videoId = idMatch[0];
      }
      if (!username) {
        const userLink = current.querySelector('a[href*="/@"]');
        if (userLink) {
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
      if (a)
        return window.location.origin + a.getAttribute("href").split("?")[0];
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
  return Reel.normalizeYoutubeVideoUrl(link.href || link.getAttribute("href"));
};

Reel.normalizeYoutubeVideoUrl = function (rawUrl) {
  if (!rawUrl) return "";

  const url = new URL(rawUrl, window.location.origin);
  if (url.pathname.startsWith("/shorts/")) {
    const id = url.pathname.split("/").filter(Boolean)[1];
    return id ? "https://www.youtube.com/shorts/" + id : "";
  }

  const id = url.searchParams.get("v");
  if (url.pathname === "/watch" && id) {
    return "https://www.youtube.com/watch?v=" + id;
  }

  return "";
};

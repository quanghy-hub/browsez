window.Reel = window.Reel || {};

Reel.triggerPlayMpv = function () {
  try {
    if (!Reel.activeVideo) return;
    const targetUrl = Reel.getTargetUrl(Reel.activeVideo);
    if (!targetUrl || targetUrl.includes("undefined")) return;

    Reel.pausePagePlayback();
    Reel.setActionButtonBusy(Reel.mpvBtn);
    Reel.loadMpv(targetUrl, Reel.getFallbackVideoUrl(Reel.activeVideo));
  } catch (error) {
    Reel.showActionButtonError(Reel.mpvBtn, Reel.mpvIcon);
    Reel.showToast("Lỗi kết nối Extension: " + error.message, "error");
  }
};

Reel.loadMpv = function (targetUrl, fallbackUrl) {
  // The hovered element's own direct source beats any tab-wide guess.
  const elementUrl = Reel.getElementMediaUrl(Reel.activeVideo);
  if (elementUrl) {
    Reel.requestMpvPlayback(targetUrl, elementUrl);
    return;
  }

  const localCandidates = Reel.getRecentMediaCandidates();
  Reel.rememberContentMediaCandidates(localCandidates);

  chrome.runtime.sendMessage(
    { action: "get_media_candidates" },
    (mediaResponse) => {
      const backgroundCandidates = mediaResponse?.success
        ? mediaResponse.candidates || []
        : [];
      const mediaUrl = Reel.pickBestMediaUrl(
        [...backgroundCandidates, ...localCandidates],
        fallbackUrl,
      );
      Reel.requestMpvPlayback(targetUrl, mediaUrl || fallbackUrl);
    },
  );
};

Reel.requestMpvPlayback = function (targetUrl, fallbackUrl) {
  const request = Reel.buildMpvPlaybackRequest(targetUrl, fallbackUrl);
  chrome.runtime.sendMessage(request, (response) => {
    Reel.restoreActionButton(Reel.mpvBtn, Reel.mpvIcon);
    if (
      chrome.runtime.lastError ||
      !response ||
      !response.success ||
      response.data?.status === "error"
    ) {
      const error = chrome.runtime.lastError
        ? chrome.runtime.lastError.message
        : response?.data?.message || response?.message || "No response";
      Reel.showToast("Lỗi mở MPV: " + error, "error");
    }
  });
};

Reel.buildMpvPlaybackRequest = function (targetUrl, mediaUrl) {
  if (Reel.shouldPreferMpvMediaUrl(targetUrl, mediaUrl)) {
    return { action: "play", url: mediaUrl, fallback_url: targetUrl };
  }
  return { action: "play", url: targetUrl, fallback_url: mediaUrl };
};

Reel.shouldPreferMpvMediaUrl = function (targetUrl, mediaUrl) {
  if (!mediaUrl || mediaUrl === targetUrl || !Reel.getMediaKind(mediaUrl))
    return false;
  if (Reel.platform === "youtube") return false;
  return (
    Reel.platform === "html5" ||
    targetUrl === window.location.href ||
    targetUrl === window.location.href.split("#")[0] ||
    ["facebook", "instagram", "tiktok", "twitter"].includes(Reel.platform)
  );
};

Reel.pausePagePlayback = function () {
  for (const video of document.querySelectorAll("video")) {
    if (!video.paused && !video.ended) {
      video.pause();
    }
  }

  const ytPlayer = document.querySelector("#movie_player");
  if (ytPlayer && typeof ytPlayer.pauseVideo === "function") {
    ytPlayer.pauseVideo();
  }
};

Reel.triggerDownload = function () {
  try {
    if (!Reel.activeVideo) return;
    const targetUrl = Reel.getTargetUrl(Reel.activeVideo);
    const fallbackUrl = Reel.getFallbackVideoUrl(Reel.activeVideo);
    if (!targetUrl || targetUrl.includes("undefined")) return;

    Reel.setActionButtonBusy(Reel.downloadBtn);
    Reel.loadDownloadInfo(targetUrl, fallbackUrl);
  } catch (error) {
    Reel.showActionButtonError(Reel.downloadBtn, Reel.svgIcon);
    Reel.showToast(
      "Lỗi kết nối Extension: Vui lòng nhấn F5 (Tải lại) trang web này để cập nhật ngữ cảnh tiện ích mới!\n\nChi tiết: " +
        error.message,
      "error",
    );
  }
};

Reel.loadDownloadInfo = function (targetUrl, fallbackUrl) {
  const elementUrl = Reel.getElementMediaUrl(Reel.activeVideo);
  if (elementUrl) {
    Reel.requestDownloadFormats(targetUrl, elementUrl, 1);
    return;
  }

  const localCandidates = Reel.getRecentMediaCandidates();
  Reel.rememberContentMediaCandidates(localCandidates);

  chrome.runtime.sendMessage(
    { action: "get_media_candidates" },
    (mediaResponse) => {
      const backgroundCandidates = mediaResponse?.success
        ? mediaResponse.candidates || []
        : [];
      const mediaUrl = Reel.pickBestMediaUrl(
        [...backgroundCandidates, ...localCandidates],
        fallbackUrl,
      );
      Reel.requestDownloadFormats(
        targetUrl,
        mediaUrl || fallbackUrl,
        backgroundCandidates.length + localCandidates.length,
      );
    },
  );
};

Reel.requestDownloadFormats = function (
  targetUrl,
  fallbackUrl,
  candidateCount,
) {
  chrome.runtime.sendMessage(
    {
      action: "get_formats",
      url: targetUrl,
      fallback_url: fallbackUrl,
      page_title: Reel.getPageVideoTitle(Reel.activeVideo, ""),
    },
    (response) => {
      try {
        Reel.handleFormatResponse(
          targetUrl,
          fallbackUrl,
          candidateCount,
          response,
        );
      } catch (error) {
        Reel.showActionButtonError(Reel.downloadBtn, Reel.svgIcon);
        Reel.showToast("Lỗi xử lý giao diện: " + error.message, "error");
      }
    },
  );
};

Reel.handleFormatResponse = function (
  targetUrl,
  fallbackUrl,
  candidateCount,
  response,
) {
  if (
    chrome.runtime.lastError ||
    !response ||
    !response.success ||
    response.data?.status === "error"
  ) {
    const error = chrome.runtime.lastError
      ? chrome.runtime.lastError.message
      : response?.data?.message || response?.message || "No response";
    Reel.handleFormatError(
      targetUrl,
      fallbackUrl,
      candidateCount,
      error,
      !response?.success || chrome.runtime.lastError,
    );
    return;
  }

  Reel.restoreActionButton(Reel.downloadBtn, Reel.svgIcon);
  const info = response.data;
  Reel.renderDownloadModal(
    info.effective_url || targetUrl,
    info,
    fallbackUrl,
    candidateCount,
  );
};

Reel.handleFormatError = function (
  targetUrl,
  fallbackUrl,
  candidateCount,
  error,
  isConnectionError,
) {
  if (isConnectionError) {
    Reel.showActionButtonError(Reel.downloadBtn, Reel.svgIcon);
    Reel.showToast(
      "Lỗi kết nối Native Host: " +
        error +
        "\n\nHướng dẫn khắc phục:\n1. Đảm bảo bạn đã reload Extension trong chrome://extensions.\n2. Chắc chắn rằng đã chạy ./update_id.sh với đúng ID Extension.",
      "error",
    );
    return;
  }

  const fallbackInfo = Reel.buildFallbackInfo(
    Reel.activeVideo,
    targetUrl,
    error,
  );
  Reel.restoreActionButton(Reel.downloadBtn, Reel.svgIcon);
  Reel.renderDownloadModal(
    targetUrl,
    fallbackInfo,
    fallbackUrl,
    candidateCount,
  );
};

Reel.setActionButtonBusy = function (button) {
  button.textContent = "...";
  button.style.transform = "scale(0.95)";
};

Reel.restoreActionButton = function (button, icon) {
  button.textContent = "";
  button.appendChild(icon);
  button.style.transform = "scale(1)";
};

Reel.showActionButtonError = function (button, icon) {
  button.textContent = "!";
  setTimeout(() => Reel.restoreActionButton(button, icon), 1500);
};

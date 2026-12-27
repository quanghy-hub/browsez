window.Reel = window.Reel || {};

Reel.isValidHttpUrl =
  Reel.isValidHttpUrl ||
  function (value) {
    try {
      const parsed = new URL(value);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch (error) {
      Reel.debugLog?.("isValidHttpUrl parse failed", error);
      return false;
    }
  };

Reel.snapshotActiveVideo = function () {
  const video = Reel.activeVideo || null;
  return {
    video,
    title: video ? Reel.getPageVideoTitle?.(video, "") || "" : "",
  };
};

Reel.triggerPlayMpv = function () {
  try {
    if (!Reel.activeVideo) return;
    const snapshot = Reel.snapshotActiveVideo();
    const targetUrl = Reel.getTargetUrl(snapshot.video);
    if (!Reel.isValidHttpUrl(targetUrl)) {
      Reel.showToast("URL video không hợp lệ.", "error");
      return;
    }
    snapshot.url = targetUrl;
    const fallbackUrl = Reel.getFallbackVideoUrl(snapshot.video);

    Reel.pausePagePlayback(snapshot.video);
    const token = Reel.setActionButtonBusy(Reel.mpvBtn, Reel.mpvIcon);
    Reel.loadMpv(targetUrl, fallbackUrl, snapshot, token);
  } catch (error) {
    Reel.showActionButtonError(Reel.mpvBtn, Reel.mpvIcon);
    Reel.showToast("Lỗi kết nối Extension: " + (error?.message || String(error)), "error");
  }
};

Reel.loadMpv = function (targetUrl, fallbackUrl, snapshot, token) {
  snapshot = snapshot || { ...Reel.snapshotActiveVideo(), url: targetUrl };
  // The hovered element's own direct source beats any tab-wide guess.
  const elementUrl = Reel.getElementMediaUrl(snapshot.video);
  if (elementUrl) {
    Reel.requestMpvPlayback(targetUrl, elementUrl, snapshot, token);
    return;
  }

  Reel.fetchMediaCandidates(fallbackUrl, snapshot, (result) => {
    Reel.requestMpvPlayback(
      targetUrl,
      result.mediaUrl || fallbackUrl,
      snapshot,
      token,
    );
  });
};

Reel.requestMpvPlayback = function (targetUrl, fallbackUrl, snapshot, token) {
  snapshot = snapshot || Reel.snapshotActiveVideo();
  const request = Reel.buildMpvPlaybackRequest(targetUrl, fallbackUrl);
  let settled = false;
  const done = (response) => {
    if (settled) return;
    settled = true;
    Reel.restoreActionButton(Reel.mpvBtn, Reel.mpvIcon, token);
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
  };
  try {
    const maybePromise = chrome.runtime.sendMessage(request, done);
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch((error) => done({ success: false, message: error?.message || String(error) }));
    }
  } catch (error) {
    if (!settled) {
      settled = true;
      Reel.restoreActionButton(Reel.mpvBtn, Reel.mpvIcon, token);
      Reel.showToast("Lỗi mở MPV: " + (error?.message || String(error)), "error");
    }
  }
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

Reel.pausePagePlayback = function (videoElement) {
  const video = videoElement || Reel.activeVideo;
  if (video && typeof video.pause === "function" && !video.paused && !video.ended) {
    video.pause();
  }

  const ytPlayer = document.querySelector("#movie_player");
  if (ytPlayer && typeof ytPlayer.pauseVideo === "function") {
    ytPlayer.pauseVideo();
  }
};

Reel.triggerDownload = function () {
  try {
    if (!Reel.activeVideo) return;
    const snapshot = Reel.snapshotActiveVideo();
    const targetUrl = Reel.getTargetUrl(snapshot.video);
    if (!Reel.isValidHttpUrl(targetUrl)) {
      Reel.showToast("URL video không hợp lệ.", "error");
      return;
    }
    snapshot.url = targetUrl;
    const fallbackUrl = Reel.getFallbackVideoUrl(snapshot.video);

    const token = Reel.setActionButtonBusy(Reel.downloadBtn, Reel.svgIcon);
    Reel.loadDownloadInfo(targetUrl, fallbackUrl, snapshot, token);
  } catch (error) {
    Reel.showActionButtonError(Reel.downloadBtn, Reel.svgIcon);
    Reel.showToast(
      "Lỗi kết nối Extension: Vui lòng nhấn F5 (Tải lại) trang web này để cập nhật ngữ cảnh tiện ích mới!\n\nChi tiết: " +
        (error?.message || String(error)),
      "error",
    );
  }
};

/**
 * Shared candidate fetch used by both MPV and download. Reports
 * backgroundError separately so a runtime failure is distinguishable from
 * "the background simply has no candidates yet".
 */
Reel.fetchMediaCandidates = function (fallbackUrl, snapshot, callback) {
  const localCandidates = Reel.getRecentMediaCandidates();
  Reel.rememberContentMediaCandidates(localCandidates);
  let settled = false;
  const finish = (backgroundCandidates, backgroundError) => {
    if (settled) return;
    settled = true;
    const mediaUrl = Reel.pickBestMediaUrl(
      [...backgroundCandidates, ...localCandidates],
      fallbackUrl,
    );
    callback({
      mediaUrl: mediaUrl || fallbackUrl || "",
      backgroundCandidates,
      localCandidates,
      backgroundError: backgroundError || "",
    });
  };
  try {
    const maybePromise = chrome.runtime.sendMessage(
      { action: "get_media_candidates" },
      (mediaResponse) => {
        if (chrome.runtime.lastError) {
          finish([], chrome.runtime.lastError.message || "runtime error");
          return;
        }
        if (!mediaResponse?.success) {
          finish(
            [],
            mediaResponse?.message || mediaResponse?.error || "No response",
          );
          return;
        }
        finish(
          Array.isArray(mediaResponse.candidates) ? mediaResponse.candidates : [],
          "",
        );
      },
    );
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch((error) =>
        finish([], error?.message || String(error)),
      );
    }
  } catch (error) {
    finish([], error?.message || String(error));
  }
};

Reel.loadDownloadInfo = function (targetUrl, fallbackUrl, snapshot, token) {
  snapshot = snapshot || { ...Reel.snapshotActiveVideo(), url: targetUrl };
  const elementUrl = Reel.getElementMediaUrl(snapshot.video);
  if (elementUrl) {
    Reel.requestDownloadFormats(targetUrl, elementUrl, 1, snapshot, token);
    return;
  }

  Reel.fetchMediaCandidates(fallbackUrl, snapshot, (result) => {
    Reel.requestDownloadFormats(
      targetUrl,
      result.mediaUrl || fallbackUrl,
      result.backgroundCandidates.length + result.localCandidates.length,
      snapshot,
      token,
    );
  });
};

Reel.requestDownloadFormats = function (
  targetUrl,
  fallbackUrl,
  candidateCount,
  snapshot,
  token,
) {
  snapshot = snapshot || { ...Reel.snapshotActiveVideo(), url: targetUrl };
  let settled = false;
  const done = (response) => {
    if (settled) return;
    settled = true;
    try {
      Reel.handleFormatResponse(
        targetUrl,
        fallbackUrl,
        candidateCount,
        response,
        snapshot,
        token,
      );
    } catch (error) {
      Reel.showActionButtonError(Reel.downloadBtn, Reel.svgIcon);
      Reel.showToast("Lỗi xử lý giao diện: " + (error?.message || String(error)), "error");
    }
  };
  try {
    const maybePromise = chrome.runtime.sendMessage(
      {
        action: "get_formats",
        url: targetUrl,
        fallback_url: fallbackUrl,
        page_title: snapshot.title || "",
      },
      done,
    );
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch((error) =>
        done({ success: false, message: error?.message || String(error) }),
      );
    }
  } catch (error) {
    done({ success: false, message: error?.message || String(error) });
  }
};

Reel.isStaleActionToken = function (button, token) {
  return (
    token != null &&
    button != null &&
    button.__reelOpToken != null &&
    button.__reelOpToken !== token
  );
};

Reel.handleFormatResponse = function (
  targetUrl,
  fallbackUrl,
  candidateCount,
  response,
  snapshot,
  token,
) {
  // Operation-token guard (popup loadRequestId pattern): a newer download
  // click bumped the button token, so this stale formats response must
  // neither render a modal nor disturb the current button state.
  if (Reel.isStaleActionToken(Reel.downloadBtn, token)) return;
  snapshot = snapshot || { ...Reel.snapshotActiveVideo(), url: targetUrl };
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
      snapshot,
      token,
    );
    return;
  }

  const info = response.data;
  if (!info || typeof info !== "object" || Array.isArray(info)) {
    Reel.handleFormatError(
      targetUrl,
      fallbackUrl,
      candidateCount,
      "Phản hồi không hợp lệ từ Native Host.",
      false,
      snapshot,
      token,
    );
    return;
  }

  Reel.restoreActionButton(Reel.downloadBtn, Reel.svgIcon, token);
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
  snapshot,
  token,
) {
  if (Reel.isStaleActionToken(Reel.downloadBtn, token)) return;
  snapshot = snapshot || { ...Reel.snapshotActiveVideo(), url: targetUrl };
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
    snapshot.video,
    targetUrl,
    error,
  );
  if (snapshot.title) fallbackInfo.title = snapshot.title;
  Reel.restoreActionButton(Reel.downloadBtn, Reel.svgIcon, token);
  Reel.renderDownloadModal(
    targetUrl,
    fallbackInfo,
    fallbackUrl,
    candidateCount,
  );
};

Reel.nextActionButtonToken = function (button) {
  button.__reelOpToken = (button.__reelOpToken || 0) + 1;
  return button.__reelOpToken;
};

Reel.setActionBusyIndicator = function (button, icon, label) {
  if (icon?.style) icon.style.display = "none";
  Reel.clearActionBusyIndicator(button);
  try {
    const indicator = document.createElement("span");
    indicator.className = "tenzaa-busy-indicator";
    indicator.textContent = label;
    indicator.setAttribute?.("aria-hidden", "true");
    button.appendChild(indicator);
    button.__reelBusyIndicator = indicator;
  } catch (error) {
    Reel.debugLog?.("busy indicator failed", error);
  }
};

Reel.clearActionBusyIndicator = function (button) {
  const indicator = button.__reelBusyIndicator;
  if (!indicator) return;
  button.__reelBusyIndicator = null;
  try {
    if (typeof indicator.remove === "function") indicator.remove();
    else button.removeChild?.(indicator);
  } catch (error) {
    Reel.debugLog?.("busy indicator cleanup failed", error);
  }
};

Reel.setActionButtonBusy = function (button, icon) {
  if (!button) return 0;
  const resolvedIcon = icon || button.querySelector?.("svg") || null;
  const token = Reel.nextActionButtonToken(button);
  Reel.setActionBusyIndicator(button, resolvedIcon, "...");
  if (button.style) button.style.transform = "scale(0.95)";
  return token;
};

Reel.restoreActionButton = function (button, icon, token) {
  if (!button) return;
  if (token !== undefined && token !== null && button.__reelOpToken !== token) return;
  const resolvedIcon = icon || button.querySelector?.("svg") || null;
  Reel.clearActionBusyIndicator(button);
  if (resolvedIcon?.style) resolvedIcon.style.display = "";
  if (button.style) button.style.transform = "scale(1)";
};

Reel.showActionButtonError = function (button, icon) {
  if (!button) return;
  const resolvedIcon = icon || button.querySelector?.("svg") || null;
  const token = Reel.nextActionButtonToken(button);
  Reel.setActionBusyIndicator(button, resolvedIcon, "!");
  setTimeout(() => Reel.restoreActionButton(button, resolvedIcon, token), 1500);
};

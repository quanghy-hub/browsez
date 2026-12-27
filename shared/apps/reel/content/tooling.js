window.Reel = window.Reel || {};

Reel.ALLOWED_DOWNLOADERS = new Set([
  "auto",
  "ytdlp",
  "gallery-dl",
  "cyberdrop-dl",
  "gopeed",
  "n-m3u8dl-re",
]);

Reel.isAllowedDownloader = function (downloader) {
  return Reel.ALLOWED_DOWNLOADERS.has(downloader);
};

Reel.resolveModalDownloader = function (selected, url, mediaUrl, tools) {
  if (selected && selected !== "auto") {
    return Reel.isAllowedDownloader(selected) ? selected : "ytdlp";
  }
  const candidate = mediaUrl || url || "";
  const kind = Reel.getMediaKind ? Reel.getMediaKind(candidate) : "";
  if (
    (kind === "hls" || kind === "dash") &&
    tools?.["n-m3u8dl-re"]?.available
  ) {
    return "n-m3u8dl-re";
  }
  return "ytdlp";
};

Reel.CHECK_TOOLS_TIMEOUT_MS = 20000;

Reel.checkDownloaderReady = function (downloader, callback, mediaUrl = "", targetUrl = "") {
  if (downloader && !Reel.isAllowedDownloader(downloader)) {
    callback({
      ok: false,
      message: `Công cụ tải không được hỗ trợ: ${String(downloader)}`,
    });
    return;
  }

  let settled = false;
  const finish = (result) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    callback(result);
  };
  const timer = setTimeout(() => {
    finish({
      ok: false,
      message: "Kiểm tra công cụ tải quá thời gian (20 giây).",
    });
  }, Reel.CHECK_TOOLS_TIMEOUT_MS);

  try {
    const maybePromise = chrome.runtime.sendMessage(
      { action: "check_tools" },
      (response) => {
        if (settled) return;
        if (
          chrome.runtime.lastError ||
          !response ||
          !response.success ||
          response.data?.status === "error"
        ) {
          const error = chrome.runtime.lastError
            ? chrome.runtime.lastError.message
            : response?.data?.message || response?.error || "No response";
          finish({
            ok: false,
            message: "Không kiểm tra được Native Host: " + error,
          });
          return;
        }

        const tools =
          response.data?.tools &&
          typeof response.data.tools === "object" &&
          !Array.isArray(response.data.tools)
            ? response.data.tools
            : {};
        const isAuto = !downloader || downloader === "auto";
        const effective = Reel.resolveModalDownloader(
          downloader,
          targetUrl,
          mediaUrl,
          tools,
        );
        const tool = tools[effective];
        if (!tool?.available) {
          finish({
            ok: false,
            message: `${effective} chưa sẵn sàng: ${tool?.error || "không tìm thấy CLI"}`,
          });
          return;
        }

        finish({ ok: true, tool, effective, isAuto });
      },
    );
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch((error) => {
        finish({
          ok: false,
          message:
            "Không kiểm tra được Native Host: " +
            (error?.message || String(error)),
        });
      });
    }
  } catch (error) {
    finish({
      ok: false,
      message:
        "Không kiểm tra được Native Host: " + (error?.message || String(error)),
    });
  }
};

Reel.getDownloaderHint = function (downloader) {
  const hints = {
    auto: "Auto chọn N_m3u8DL-RE cho stream .m3u8/.mpd (nếu đã cài), còn lại dùng yt-dlp.",
    "gallery-dl":
      "gallery-dl hợp với ảnh/album/manga/bài đăng mạng xã hội.",
    "cyberdrop-dl":
      "cyberdrop-dl chuyên album/file host hàng loạt (Bunkr, GoFile, MediaFire, MEGA, 1fichier, Pixeldrain).",
    gopeed:
      "Gopeed dùng cho file trực tiếp/CDN đa luồng (và link magnet/torrent từ popup).",
    "n-m3u8dl-re":
      "N_m3u8DL-RE chuyên tải stream .m3u8/.mpd nhanh; cần cài sẵn, nếu chưa có hãy chọn Auto/yt-dlp.",
  };
  return (
    hints[downloader] ||
    "yt-dlp dùng cho trang video/playlist từ YouTube, TikTok, Facebook và nhiều site khác."
  );
};

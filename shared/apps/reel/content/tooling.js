window.Reel = window.Reel || {};

Reel.checkDownloaderReady = function (downloader, callback) {
  chrome.runtime.sendMessage({ action: "check_tools" }, (response) => {
    if (
      chrome.runtime.lastError ||
      !response ||
      !response.success ||
      response.data?.status === "error"
    ) {
      const error = chrome.runtime.lastError
        ? chrome.runtime.lastError.message
        : response?.data?.message || response?.error || "No response";
      callback({
        ok: false,
        message: "Không kiểm tra được Native Host: " + error,
      });
      return;
    }

    const tools = response.data?.tools || {};
    const tool = tools[downloader] || tools.ytdlp;
    if (!tool?.available) {
      callback({
        ok: false,
        message: `${downloader} chưa sẵn sàng: ${tool?.error || "không tìm thấy CLI"}`,
      });
      return;
    }

    callback({ ok: true, tool });
  });
};

Reel.getDownloaderHint = function (downloader) {
  const hints = {
    "gallery-dl":
      "gallery-dl hợp với ảnh/album/bài đăng mạng xã hội. Hỗ trợ giới hạn số lượng, không chia luồng trực tiếp.",
    aria2c:
      "aria2c chỉ dùng cho link tải file trực tiếp như .mp4, .zip, .iso, CDN/file server; không tải trang YouTube/TikTok/Facebook.",
    spotdl: "spotdl dùng cho Spotify URL hoặc từ khóa tìm nhạc.",
    subliminal: "subliminal dùng cho file/folder video local để tìm phụ đề.",
  };
  return (
    hints[downloader] ||
    "yt-dlp dùng cho trang video/playlist từ YouTube, TikTok, Facebook và nhiều site khác."
  );
};

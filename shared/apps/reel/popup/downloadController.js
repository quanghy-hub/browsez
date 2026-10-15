import {
  requiresUrl,
  isFacebookReelsListing,
  sendToBackground,
} from "./utils.js";

export function createDownloadController(deps) {
  return {
    startDownload: () => startDownload(deps),
    stopDownloads: () => stopDownloads(deps),
  };
}

async function startDownload(deps) {
  const url = deps.getDownloadSource();
  const isYtdlp = deps.selectedTool() === "ytdlp";

  if (!url) {
    const message = requiresUrl(deps.selectedTool())
      ? "Enter or paste a valid URL."
      : "Enter a source or file path.";
    deps.setStatus(message);
    return;
  }
  if (isYtdlp && (!deps.getLoadedInfo() || deps.getLoadedSourceUrl() !== url)) {
    deps.setStatus("Get formats before downloading with yt-dlp.");
    return;
  }
  if (deps.selectedTool() === "gallery-dl" && isFacebookReelsListing(url)) {
    deps.setStatus(
      "gallery-dl cannot download Facebook /user/reels listing pages. Open a specific reel and use yt-dlp.",
    );
    return;
  }

  deps.dom.downloadBtn.disabled = true;
  deps.setStatus("Checking CLI...");
  if (!(await deps.verifySelectedTool())) {
    deps.dom.downloadBtn.disabled = false;
    return;
  }

  await sendDownloadCommand(deps, url, isYtdlp);
  deps.dom.downloadBtn.disabled = false;
}

async function sendDownloadCommand(deps, url, isYtdlp) {
  deps.setStatus("Sending download command...");
  const loadedInfo = deps.getLoadedInfo();
  const context =
    isYtdlp && loadedInfo
      ? deps.getLoadedContext(url)
      : await deps.getPopupPageContext(url);

  const response = await sendToBackground(
    buildDownloadMessage(deps, url, context, isYtdlp),
  );
  if (!response || !response.success) {
    deps.setStatus(`Native Host error: ${response?.error || "No response"}`);
    return;
  }
  if (response.data?.status === "error") {
    deps.setStatus(
      `Download error: ${response.data.message || "Unknown error"}`,
    );
    return;
  }
  deps.setStatus("Opened Terminal to start the download.");
}

function buildDownloadMessage(deps, url, context, isYtdlp) {
  const loadedInfo = deps.getLoadedInfo();
  return {
    action: "download",
    downloader: deps.selectedTool(),
    url,
    format_value: isYtdlp ? deps.dom.formatSelect.value : "best",
    save_dir: deps.dom.saveSelect.value,
    source_platform: "link",
    fallback_url: context.fallbackUrl,
    page_url: requiresUrl(deps.selectedTool()) ? context.pageUrl : "",
    page_title:
      deps.dom.fileNameInput.value ||
      context.pageTitle ||
      loadedInfo?.title ||
      "",
    item_limit: deps.getItemLimit(),
    thread_count: deps.getThreadCount(),
    subtitle_languages: deps.selectedToolConfig().subtitles
      ? deps.dom.subtitleLanguageInput.value || "vi,en"
      : "",
  };
}

async function stopDownloads(deps) {
  deps.dom.stopBtn.disabled = true;
  deps.setStatus("Stopping download processes...");
  const response = await sendToBackground({ action: "stop_downloads" });
  deps.dom.stopBtn.disabled = false;

  if (!response || !response.success || response.data?.status === "error") {
    deps.setStatus(
      `Could not stop downloads: ${response?.error || response?.data?.message || "Unknown error"}`,
    );
    return;
  }

  const stopped = response.data?.stopped || [];
  deps.setStatus(
    stopped.length
      ? `Stopped: ${stopped.join(", ")}`
      : "No active download processes.",
  );
}

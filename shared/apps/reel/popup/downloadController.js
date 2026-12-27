import {
  isFacebookReelsListing,
  isMagnetUrl,
  sendToBackground,
} from "./utils.js";

export function createDownloadController(deps) {
  return {
    startDownload: () => startDownload(deps),
    stopDownloads: () => stopDownloads(deps),
  };
}

async function startDownload(deps) {
  const downloadBtn = deps.dom?.downloadBtn;
  // Disable synchronously, before any await (resolveEffectiveToolAsync can
  // take seconds): a fast double-click must not start parallel jobs.
  if (downloadBtn?.disabled) return;
  if (downloadBtn) downloadBtn.disabled = true;
  try {
    const tool = await deps.resolveEffectiveToolAsync();
    const url = deps.getDownloadSource(tool);
    const isYtdlp = tool === "ytdlp";

    if (!url) {
      deps.setStatus(
        tool === "gopeed"
          ? "Enter or paste a valid URL or magnet link."
          : "Enter or paste a valid URL.",
      );
      return;
    }
    if (isYtdlp && (!deps.getLoadedInfo() || deps.getLoadedSourceUrl() !== url)) {
      deps.setStatus("Get formats before downloading with yt-dlp.");
      return;
    }
    if (tool === "gallery-dl" && isFacebookReelsListing(url)) {
      deps.setStatus(
        "gallery-dl cannot download Facebook /user/reels listing pages. Open a specific reel and use yt-dlp.",
      );
      return;
    }

    deps.setStatus("Checking CLI...");
    if (!(await deps.verifyTool(tool))) {
      return;
    }

    await sendDownloadCommand(deps, url, tool, isYtdlp);
  } catch (error) {
    console.warn("startDownload failed", error);
    deps.setStatus(`Download error: ${error?.message || "Unknown error"}`);
  } finally {
    if (downloadBtn) downloadBtn.disabled = false;
  }
}

async function sendDownloadCommand(deps, url, tool, isYtdlp) {
  deps.setStatus("Sending download command...");
  const loadedInfo = deps.getLoadedInfo();
  const magnet = isMagnetUrl(url);
  const context = magnet
    ? { pageUrl: "", pageTitle: "", fallbackUrl: "" }
    : isYtdlp && loadedInfo
      ? deps.getLoadedContext(url)
      : await deps.getPopupPageContext(url);

  const response = await sendToBackground(
    buildDownloadMessage(deps, url, tool, context, isYtdlp, magnet),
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
  deps.setStatus(`Started ${response.data?.downloader || tool} in background.`);
  sendToBackground({ action: "open_downloads_window" }).catch((error) => {
    console.warn("open_downloads_window failed", error);
  });
}

function buildDownloadMessage(deps, url, tool, context, isYtdlp, magnet) {
  const loadedInfo = deps.getLoadedInfo();
  const isAuto = deps.selectedTool?.() === "auto";
  return {
    action: "download",
    downloader: tool,
    auto_fallback: isAuto ? 1 : 0,
    url,
    format_value: isYtdlp ? deps.dom.formatSelect.value : "best",
    save_dir: deps.dom.saveSelect.value,
    source_platform: "link",
    fallback_url: context.fallbackUrl,
    page_url: magnet ? "" : context.pageUrl,
    page_title:
      deps.dom.fileNameInput.value ||
      context.pageTitle ||
      loadedInfo?.title ||
      "",
    item_limit: deps.getItemLimit(tool),
    thread_count: deps.getThreadCount(tool),
  };
}

async function stopDownloads(deps) {
  const stopBtn = deps.dom?.stopBtn;
  try {
    if (stopBtn) stopBtn.disabled = true;
    deps.setStatus("Stopping download processes...");
    const response = await sendToBackground({ action: "stop_downloads" });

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
  } catch (error) {
    console.warn("stopDownloads failed", error);
    deps.setStatus(`Could not stop downloads: ${error?.message || "Unknown error"}`);
  } finally {
    if (stopBtn) stopBtn.disabled = false;
  }
}

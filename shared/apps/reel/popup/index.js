import {
  normalizePlayableUrl,
  requiresUrl,
  clampNumber,
  sendToBackground,
} from "./utils.js";
import {
  dom,
  setStatus,
  setFieldVisible,
  configureNumberInput,
  hideInfo,
  renderInfo,
} from "./dom.js";
import { getToolConfig } from "./toolConfig.js";
import { availableToolLabels, refreshToolStatus, verifyTool } from "./toolStatus.js";
import {
  getCurrentTabPlayableUrl,
  getPopupPageContext,
} from "./pageContext.js";
import { createDownloadController } from "./downloadController.js";

let loadedInfo = null;
let loadedSourceUrl = "";
let loadedFallbackUrl = "";
let loadedPageUrl = "";
let loadedPageTitle = "";

function selectedTool() {
  return dom.toolSelect.value;
}

function selectedToolConfig() {
  return getToolConfig(selectedTool());
}

function selectedToolNote() {
  return selectedToolConfig().note;
}

function resetLoadedInfo() {
  loadedInfo = null;
  loadedSourceUrl = "";
  loadedFallbackUrl = "";
  loadedPageUrl = "";
  loadedPageTitle = "";
  hideInfo();
}

function applyToolControls() {
  const config = selectedToolConfig();
  const isYtdlp = selectedTool() === "ytdlp";

  dom.sourceLabel.textContent = config.sourceLabel;
  dom.urlInput.placeholder = config.sourcePlaceholder;
  dom.loadBtn.textContent = config.loadLabel;

  setFieldVisible(dom.fileNameLabel, dom.fileNameInput, config.fileName);
  setFieldVisible(dom.itemLimitLabel, dom.itemLimitInput, !!config.itemLimit);
  setFieldVisible(dom.threadCountLabel, dom.threadCountInput, !!config.threads);
  setFieldVisible(
    dom.subtitleLanguageLabel,
    dom.subtitleLanguageInput,
    config.subtitles,
  );

  if (config.itemLimit) {
    dom.itemLimitLabel.textContent = config.itemLimit.label;
    configureNumberInput(dom.itemLimitInput, config.itemLimit);
  }
  if (config.threads) {
    dom.threadCountLabel.textContent = config.threads.label;
    configureNumberInput(dom.threadCountInput, config.threads);
  }

  dom.formatWrapper.style.display = isYtdlp && loadedInfo ? "block" : "none";
}

function getSourceInput() {
  return (dom.urlInput.value || "").trim();
}

function getDownloadSource() {
  const source = getSourceInput();
  return requiresUrl(selectedTool()) ? normalizePlayableUrl(source) : source;
}

function getItemLimit() {
  const config = selectedToolConfig();
  if (!config.itemLimit) return 0;
  return clampNumber(
    dom.itemLimitInput.value,
    config.itemLimit.defaultValue,
    config.itemLimit.min,
    config.itemLimit.max,
  );
}

function getThreadCount() {
  const config = selectedToolConfig();
  if (!config.threads) return 1;
  return clampNumber(
    dom.threadCountInput.value,
    config.threads.defaultValue,
    config.threads.min,
    config.threads.max,
  );
}

function getLoadedContext(url) {
  return {
    fallbackUrl: loadedFallbackUrl,
    pageUrl: loadedPageUrl || url,
    pageTitle: loadedPageTitle,
  };
}

async function refreshSelectedToolStatus(force = false) {
  const ready = await refreshToolStatus(
    selectedTool(),
    selectedToolNote(),
    setStatus,
    force,
  );
  renderActiveHosts();
  return ready;
}

async function verifySelectedTool(force = true) {
  const ready = await verifyTool(selectedTool(), selectedToolNote(), setStatus, force);
  renderActiveHosts();
  return ready;
}

function renderActiveHosts() {
  const labels = availableToolLabels();
  dom.activeHostDisplay.textContent = labels.length
    ? labels.join(" · ")
    : "No CLI tools detected";
}

async function fillCurrentTabUrl() {
  const tabUrl = await getCurrentTabPlayableUrl();
  if (!tabUrl) {
    setStatus("");
    return;
  }
  dom.urlInput.value = tabUrl;
  resetLoadedInfo();
  setStatus("");
}

async function pasteFromClipboard() {
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      dom.urlInput.value = text.trim();
      resetLoadedInfo();
    }
    setStatus("");
  } catch (error) {
    setStatus(`Could not read clipboard: ${error.message}`);
  }
}

async function loadFormats() {
  const isYtdlp = selectedTool() === "ytdlp";
  const source = getSourceInput();
  const url = normalizePlayableUrl(source);
  if (!isYtdlp) {
    await checkNonYtdlpSource(source);
    return;
  }
  if (!url) {
    setStatus("Enter or paste a valid video URL.");
    return;
  }

  dom.loadBtn.disabled = true;
  setStatus("Loading formats...");
  resetLoadedInfo();
  loadedPageUrl = url;

  if (!(await verifySelectedTool())) {
    dom.loadBtn.disabled = false;
    return;
  }

  await loadYtdlpFormats(url);
  dom.loadBtn.disabled = false;
}

async function checkNonYtdlpSource(source) {
  if (!source) {
    setStatus("Enter a source first.");
    return;
  }
  resetLoadedInfo();
  await refreshSelectedToolStatus(true);
}

async function loadYtdlpFormats(url) {
  setStatus("Loading formats...");
  const context = await getPopupPageContext(url);
  loadedFallbackUrl = context.fallbackUrl;
  loadedPageUrl = context.pageUrl;
  loadedPageTitle = context.pageTitle;

  const response = await sendToBackground({
    action: "get_formats",
    url,
    fallback_url: loadedFallbackUrl,
    page_url: loadedPageUrl,
    page_title: loadedPageTitle,
  });

  if (!response || !response.success) {
    setStatus(`Native Host error: ${response?.error || "No response"}`);
    return;
  }
  if (response.data?.status === "error") {
    setStatus(`yt-dlp error: ${response.data.message || "Unknown error"}`);
    return;
  }

  loadedInfo = response.data;
  renderInfo(response.data, selectedTool() === "ytdlp");
  loadedSourceUrl = url;
  setStatus(response.data.cookies_refreshed ? "Cookies updated." : "");
}

const downloads = createDownloadController({
  dom,
  setStatus,
  selectedTool,
  selectedToolConfig,
  getDownloadSource,
  getItemLimit,
  getThreadCount,
  verifySelectedTool,
  getPopupPageContext,
  getLoadedInfo: () => loadedInfo,
  getLoadedSourceUrl: () => loadedSourceUrl,
  getLoadedContext,
});

dom.pasteBtn.addEventListener("click", pasteFromClipboard);
dom.loadBtn.addEventListener("click", loadFormats);
dom.downloadBtn.addEventListener("click", downloads.startDownload);
dom.stopBtn.addEventListener("click", downloads.stopDownloads);
dom.urlInput.addEventListener("input", () => {
  resetLoadedInfo();
  setStatus("");
});
dom.urlInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") loadFormats();
});
dom.toolSelect.addEventListener("change", () => {
  applyToolControls();
  refreshSelectedToolStatus();
});

applyToolControls();
fillCurrentTabUrl().finally(() => {
  refreshSelectedToolStatus();
});

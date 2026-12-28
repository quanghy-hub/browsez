window.Reel = window.Reel || {};

Reel.downloadModalHost = null;

Reel.closeDownloadModal = function (expectedHost) {
  // Only close that exact modal session: a stale async completion must
  // not close a replacement modal for another video. A missing/null
  // expectedHost never closes anything (callers pass the current host
  // explicitly when they mean "the current modal").
  if (!expectedHost || Reel.downloadModalHost !== expectedHost) return;
  Reel.downloadModalHost?.remove();
  Reel.downloadModalHost = null;
};

Reel.normalizeDownloadInfo = function (info) {
  const source = info && typeof info === "object" && !Array.isArray(info) ? info : {};
  let thumbnail = "";
  if (typeof source.thumbnail === "string" && source.thumbnail) {
    try {
      const parsed = new URL(source.thumbnail);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        thumbnail = parsed.href;
      }
    } catch (error) {
      Reel.debugLog?.("thumbnail URL rejected", error);
      thumbnail = "";
    }
  }
  const resolutions = Array.isArray(source.resolutions)
    ? source.resolutions
        .filter((res) => res && typeof res === "object")
        .map((res) => ({
          value: res.value == null ? "best" : String(res.value),
          label: res.label == null ? String(res.value ?? "best") : String(res.label),
        }))
    : [];
  return {
    title: source.title == null ? "" : String(source.title),
    duration: source.duration == null ? "" : String(source.duration),
    thumbnail,
    resolutions: resolutions.length ? resolutions : [{ label: "Best Quality (Default)", value: "best" }],
    effective_url: typeof source.effective_url === "string" ? source.effective_url : "",
  };
};

Reel.getInputValue = function (element, fallback = "") {
  if (!element) return fallback;
  return element.value == null ? fallback : String(element.value);
};

/**
 * The modal is rendered inside a closed shadow root: page scripts can neither
 * query nor rewrite its <select>s (e.g. injecting an arbitrary save folder)
 * nor press its buttons. Buttons additionally ignore synthetic clicks.
 */
Reel.createDownloadModalRoot = function () {
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = Reel.MODAL_CSS || "";
  root.appendChild(style);
  return { host, root };
};

Reel.renderDownloadModal = function (
  url,
  info,
  mediaUrl = "",
  _mediaCandidateCount = 0,
) {
  Reel.closeDownloadModal(Reel.downloadModalHost);
  const safeInfo = Reel.normalizeDownloadInfo(info);
  const { host, root } = Reel.createDownloadModalRoot();

  // Native <dialog>: showModal() gives Esc, the focus trap and an inert page,
  // and ::backdrop replaces the hand-rolled overlay.
  const modal = Reel.createElement("dialog", {
    id: "tenzaa-download-modal",
    "aria-labelledby": "tenzaa-modal-title",
  });
  modal.appendChild(Reel.createModalHeader(safeInfo));

  const { toolSelect, resField, resSelect, toolHint } =
    Reel.createToolAndResolutionFields(safeInfo);
  modal.appendChild(toolSelect.parentElement);
  modal.appendChild(resField);
  const { saveField, saveSelect } = Reel.createSaveField();
  modal.appendChild(saveField);

  const fileNameInput = Reel.createTextField(
    modal,
    "Tên file:",
    "Tự động: tiêu đề + ID video",
    "tenzaa-filename-input",
  );
  const advanced = Reel.createAdvancedFields();
  modal.appendChild(advanced.grid);
  modal.appendChild(
    Reel.createModalButtons({
      url,
      mediaUrl,
      toolSelect,
      resSelect,
      saveSelect,
      fileNameInput,
      itemLimitInput: advanced.itemLimitInput,
      threadCountInput: advanced.threadCountInput,
    }),
  );

  toolSelect.onchange = () => {
    const isYtdlp = toolSelect.value === "ytdlp" || toolSelect.value === "auto";
    resField.style.display = isYtdlp ? "flex" : "none";
    toolHint.textContent = Reel.getDownloaderHint(toolSelect.value);
  };
  toolSelect.onchange();

  // A trusted click on the backdrop (the dialog itself, outside its content)
  // closes it; Esc and the Cancel button are handled by the dialog.
  modal.addEventListener("click", (event) => {
    if (event.isTrusted && event.target === modal) Reel.closeDownloadModal(host);
  });
  modal.addEventListener("close", () => {
    if (Reel.downloadModalHost === host) Reel.closeDownloadModal(host);
  });
  root.appendChild(modal);
  (document.body || document.documentElement).appendChild(host);
  Reel.downloadModalHost = host;
  Reel.hideActions?.();
  modal.showModal();
};

Reel.createModalHeader = function (rawInfo) {
  const info = Reel.normalizeDownloadInfo(rawInfo);
  const header = Reel.createElement("div", { className: "tenzaa-header" });
  const thumbProps = {
    className: "tenzaa-thumb",
    alt: "",
    referrerPolicy: "no-referrer",
  };
  if (info.thumbnail) thumbProps.src = info.thumbnail;
  header.appendChild(Reel.createElement("img", thumbProps));

  const meta = Reel.createElement("div", { className: "tenzaa-meta-info" });
  meta.appendChild(
    Reel.createElement("h3", {
      className: "tenzaa-title",
      id: "tenzaa-modal-title",
      textContent: info.title,
      title: info.title,
    }),
  );
  meta.appendChild(
    Reel.createElement("span", {
      className: "tenzaa-duration",
      textContent: `Thời lượng: ${info.duration || "Unknown"}`,
    }),
  );
  meta.appendChild(
    Reel.createElement("span", {
      className: "tenzaa-platform-tag",
      textContent: Reel.platform,
    }),
  );
  header.appendChild(meta);
  return header;
};

Reel.createToolAndResolutionFields = function (rawInfo) {
  const info = Reel.normalizeDownloadInfo(rawInfo);
  const toolField = Reel.createField("Công cụ tải:", "tenzaa-tool-select");
  const toolSelect = Reel.createSelect([
    ["auto", "Auto (Tự chọn)"],
    ["ytdlp", "yt-dlp (Video/Audio)"],
    ["gallery-dl", "gallery-dl (Ảnh/Manga/Mạng xã hội)"],
    ["cyberdrop-dl", "cyberdrop-dl (Album/File host)"],
    ["gopeed", "Gopeed (File trực tiếp/CDN)"],
    ["n-m3u8dl-re", "N_m3u8DL-RE (Stream .m3u8/.mpd)"],
  ], "tenzaa-tool-select");
  toolField.appendChild(toolSelect);
  const toolHint = Reel.createElement("div", {
    className: "tenzaa-media-hint",
  });
  toolField.appendChild(toolHint);

  const resField = Reel.createField("Độ phân giải:", "tenzaa-resolution-select");
  const resSelect = Reel.createSelect(
    info.resolutions.map((res) => [res.value, res.label]),
    "tenzaa-resolution-select",
  );
  const targetIndex = Array.from(resSelect.options).findIndex((option) =>
    option.textContent.includes("1080p"),
  );
  resSelect.selectedIndex = targetIndex >= 0 ? targetIndex : 0;
  resField.appendChild(resSelect);
  return { toolSelect, resField, resSelect, toolHint };
};

Reel.createSaveField = function () {
  const field = Reel.createField("Thư mục lưu video:", "tenzaa-save-select");
  const saveSelect = Reel.createSelect([
    ["Downloads", "Thư mục Downloads"],
    ["Desktop", "Màn hình Desktop"],
    ["Reel", "Thư mục Movies/Reel"],
  ], "tenzaa-save-select");
  field.appendChild(saveSelect);
  return { saveField: field, saveSelect };
};

Reel.createTextField = function (parent, label, placeholder, inputId = "tenzaa-filename-input") {
  const field = Reel.createField(label, inputId);
  const input = Reel.createElement("input", {
    className: "tenzaa-input",
    id: inputId,
    type: "text",
    placeholder,
  });
  field.appendChild(input);
  parent.appendChild(field);
  return input;
};

Reel.createAdvancedFields = function () {
  const grid = Reel.createElement("div", { className: "tenzaa-settings-grid" });
  const itemLimitInput = Reel.appendGridInput(
    grid,
    "Giới hạn số lượng:",
    "number",
    "20",
    { min: "0", max: "9999", step: "1" },
    "tenzaa-item-limit-input",
  );
  const threadCountInput = Reel.appendGridInput(
    grid,
    "Số luồng tải:",
    "number",
    "8",
    { min: "1", max: "64", step: "1" },
    "tenzaa-thread-count-input",
  );
  return { grid, itemLimitInput, threadCountInput };
};

Reel.createModalButtons = function (inputs) {
  const buttons = Reel.createElement("div", { className: "tenzaa-buttons" });
  buttons.appendChild(
    Reel.createElement("button", {
      className: "tenzaa-btn-cancel",
      textContent: "Hủy",
      onclick: Reel.trustedClick(() => Reel.closeDownloadModal(Reel.downloadModalHost)),
    }),
  );
  buttons.appendChild(
    Reel.createElement("button", {
      className: "tenzaa-btn-stop",
      textContent: "Dừng",
      onclick: Reel.trustedClick(Reel.stopDownloadsFromModal),
    }),
  );
  const downloadBtn = Reel.createElement("button", {
    className: "tenzaa-btn-download",
    textContent: "Bắt đầu tải",
    onclick: Reel.trustedClick(() => Reel.submitModalDownload(inputs)),
  });
  buttons.appendChild(downloadBtn);
  if (inputs && typeof inputs === "object") inputs.submitButton = downloadBtn;
  return buttons;
};

Reel.setModalSubmitPending = function (inputs, pending) {
  if (!inputs || typeof inputs !== "object") return;
  inputs.__downloadPending = pending;
  const btn = inputs.submitButton;
  if (btn) btn.disabled = pending;
};

Reel.openDownloadsWindow = function () {
  let settled = false;
  const done = (response) => {
    if (settled) return;
    settled = true;
    if (chrome.runtime.lastError || !response?.success) {
      const msg =
        chrome.runtime.lastError?.message ||
        response?.message ||
        response?.error ||
        "Không mở được cửa sổ tải xuống.";
      Reel.showToast(msg, "warning");
    }
  };
  try {
    const maybePromise = chrome.runtime.sendMessage(
      { action: "open_downloads_window" },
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

Reel.submitModalDownload = function (inputs) {
  inputs = inputs && typeof inputs === "object" ? inputs : {};
  if (inputs.__downloadPending) return;
  const downloader = Reel.getInputValue(inputs.toolSelect, "auto");
  if (downloader === "gallery-dl" && Reel.isFacebookReelsListing?.(inputs.url)) {
    Reel.showToast(
      "gallery-dl không hỗ trợ trang Facebook /<user>/reels/. Hãy mở một reel cụ thể để dùng yt-dlp.",
      "warning",
    );
    return;
  }

  // Session identity: the modal host at submit time. If the user cancels
  // (host cleared) or a replacement modal opens (new host) while the
  // up-to-20s checkDownloaderReady wait is in flight, abort silently
  // instead of starting a download / closing the wrong modal.
  const sessionHost = Reel.downloadModalHost || null;
  // A null sessionHost is NOT live: without a host captured at submit
  // time there is no session to complete, so async completions abort
  // instead of acting on (or closing) whatever modal is current.
  const modalStillLive = () => !!sessionHost && Reel.downloadModalHost === sessionHost;
  Reel.setModalSubmitPending(inputs, true);
  Reel.checkDownloaderReady(
    downloader,
    (ready) => {
      if (!modalStillLive()) return;
      if (!ready?.ok) {
        Reel.setModalSubmitPending(inputs, false);
        Reel.showToast(ready?.message || "Công cụ tải chưa sẵn sàng.", "warning");
        return;
      }
      const effective = ready.effective || (downloader === "auto" ? "ytdlp" : downloader);
      let settled = false;
      const onResponse = (response) => {
        if (settled) return;
        settled = true;
        // Modal was cancelled/replaced after dispatch: suppress every
        // success side effect (toast/close/auto-open) and never close a
        // replacement modal. Residual: the dispatched download itself
        // cannot be recalled once sendMessage has gone out.
        if (!modalStillLive()) return;
        if (chrome.runtime.lastError || !response?.success || response.data?.status === "error") {
          Reel.setModalSubmitPending(inputs, false);
          const msg =
            chrome.runtime.lastError?.message ||
            response?.data?.message ||
            response?.error ||
            "Không thể bắt đầu tải.";
          Reel.showToast(msg, "error");
          return;
        }
        Reel.showToast(`Đã bắt đầu tải nền (${response.data?.downloader || effective}).`, "success");
        Reel.closeDownloadModal(sessionHost);
        Reel.openDownloadsWindow();
      };
      // Detected direct media URL must reach engines that need it
      // (n-m3u8dl-re/gopeed operate on the media file, not the page);
      // the page URL rides along as fallback_url, which the host's
      // download dispatcher uses for its yt-dlp fallback candidate.
      // Other engines keep the page/media URL with mediaUrl as fallback_url.
      const detectedMediaUrl =
        typeof inputs.mediaUrl === "string" && inputs.mediaUrl &&
        (!Reel.isValidHttpUrl || Reel.isValidHttpUrl(inputs.mediaUrl))
          ? inputs.mediaUrl
          : "";
      const needsDirectMediaUrl =
        detectedMediaUrl &&
        (effective === "n-m3u8dl-re" || effective === "gopeed");
      const downloadUrl = needsDirectMediaUrl ? detectedMediaUrl : inputs.url;
      const fallbackUrl = needsDirectMediaUrl
        ? inputs.url
        : detectedMediaUrl && detectedMediaUrl !== inputs.url
          ? detectedMediaUrl
          : "";
      try {
        const maybePromise = chrome.runtime.sendMessage(
          {
            action: "download",
            downloader: effective,
            auto_fallback: ready.isAuto ? 1 : 0,
            url: downloadUrl,
            fallback_url: fallbackUrl,
            format_value: effective === "ytdlp" ? Reel.getInputValue(inputs.resSelect, "best") : "best",
            save_dir: Reel.getInputValue(inputs.saveSelect, "Downloads"),
            source_platform: Reel.platform,
            page_url: window.location.href,
            page_title: Reel.getInputValue(inputs.fileNameInput),
            item_limit: Reel.clampNumber(Reel.getInputValue(inputs.itemLimitInput, "20"), 20, 0, 9999),
            thread_count: Reel.clampNumber(Reel.getInputValue(inputs.threadCountInput, "8"), 8, 1, 64),
          },
          onResponse,
        );
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch((error) =>
            onResponse({ success: false, error: error?.message || String(error) }),
          );
        }
      } catch (error) {
        onResponse({ success: false, error: error?.message || String(error) });
      }
    },
    inputs.mediaUrl,
    inputs.url,
  );
};

Reel.stopDownloadsFromModal = function () {
  let settled = false;
  const done = (response) => {
    if (settled) return;
    settled = true;
    if (chrome.runtime.lastError || !response?.success || response.data?.status === "error") {
      const msg =
        chrome.runtime.lastError?.message ||
        response?.data?.message ||
        response?.error ||
        "Không thể dừng tiến trình tải.";
      Reel.showToast(msg, "error");
      return;
    }
    const stopped = Array.isArray(response.data?.stopped)
      ? response.data.stopped.filter((item) => typeof item === "string")
      : [];
    Reel.showToast(
      stopped.length
        ? `Đã dừng: ${stopped.join(", ")}`
        : "Không có tiến trình đang tải.",
      stopped.length ? "success" : "info",
    );
  };
  try {
    const maybePromise = chrome.runtime.sendMessage({ action: "stop_downloads" }, done);
    if (maybePromise && typeof maybePromise.catch === "function") {
      maybePromise.catch((error) =>
        done({ success: false, error: error?.message || String(error) }),
      );
    }
  } catch (error) {
    done({ success: false, error: error?.message || String(error) });
  }
};

Reel.trustedClick = function (handler) {
  return (event) => {
    if (!event?.isTrusted) return;
    handler(event);
  };
};

Reel.createField = function (labelText, controlId = "") {
  const field = Reel.createElement("div", { className: "tenzaa-field" });
  const labelProps = { textContent: labelText };
  if (controlId) {
    labelProps.htmlFor = controlId;
    labelProps.for = controlId;
  }
  field.appendChild(Reel.createElement("label", labelProps));
  return field;
};

Reel.createSelect = function (options, controlId = "") {
  const selectProps = { className: "tenzaa-select" };
  if (controlId) selectProps.id = controlId;
  const select = Reel.createElement("select", selectProps);
  for (const [value, label] of Array.isArray(options) ? options : []) {
    select.appendChild(
      Reel.createElement("option", { value, textContent: label }),
    );
  }
  return select;
};

Reel.appendGridInput = function (grid, labelText, type, value, attrs = {}, controlId = "") {
  const labelProps = { textContent: labelText };
  if (controlId) {
    labelProps.htmlFor = controlId;
    labelProps.for = controlId;
  }
  grid.appendChild(Reel.createElement("label", labelProps));
  const input = Reel.createElement("input", {
    className: "tenzaa-input",
    ...(controlId ? { id: controlId } : {}),
    type,
    value,
    ...attrs,
  });
  grid.appendChild(input);
  return input;
};

Reel.ELEMENT_STRING_PROPS = new Set([
  "className",
  "id",
  "textContent",
  "title",
  "type",
  "value",
  "placeholder",
  "min",
  "max",
  "step",
  "src",
  "alt",
  "referrerPolicy",
  "htmlFor",
]);
Reel.ELEMENT_BOOLEAN_PROPS = new Set(["disabled", "checked", "selected"]);
Reel.ELEMENT_EVENT_PROPS = new Set(["onclick", "onchange"]);
Reel.ELEMENT_ATTRIBUTES = new Set(["role", "for", "aria-labelledby", "aria-label", "aria-hidden"]);

Reel.createElement = function (tag, props = {}) {
  const element = document.createElement(tag);
  if (!props || typeof props !== "object") return element;
  for (const [key, value] of Object.entries(props)) {
    if (Reel.ELEMENT_STRING_PROPS.has(key)) {
      element[key] = value == null ? "" : String(value);
    } else if (Reel.ELEMENT_BOOLEAN_PROPS.has(key)) {
      element[key] = Boolean(value);
    } else if (Reel.ELEMENT_EVENT_PROPS.has(key)) {
      if (typeof value === "function") element[key] = value;
    } else if (Reel.ELEMENT_ATTRIBUTES.has(key)) {
      element.setAttribute?.(key, String(value ?? ""));
    }
    // All other keys (innerHTML, style sinks, arbitrary handlers, ...) are dropped.
  }
  return element;
};

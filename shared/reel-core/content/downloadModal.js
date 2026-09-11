window.Reel = window.Reel || {};

Reel.renderDownloadModal = function (
  url,
  info,
  _mediaUrl = "",
  _mediaCandidateCount = 0,
) {
  document.getElementById("tenzaa-download-modal-overlay")?.remove();

  const overlay = Reel.createElement("div", {
    id: "tenzaa-download-modal-overlay",
  });
  const modal = Reel.createElement("div", { id: "tenzaa-download-modal" });
  modal.appendChild(Reel.createModalHeader(info));

  const { toolSelect, resField, resSelect, toolHint } =
    Reel.createToolAndResolutionFields(info);
  modal.appendChild(toolSelect.parentElement);
  modal.appendChild(resField);
  const { saveField, saveSelect } = Reel.createSaveField();
  modal.appendChild(saveField);

  const fileNameInput = Reel.createTextField(
    modal,
    "Tên file:",
    "Tự động: tiêu đề + ID video",
  );
  const advanced = Reel.createAdvancedFields();
  modal.appendChild(advanced.grid);
  modal.appendChild(
    Reel.createModalButtons({
      overlay,
      url,
      toolSelect,
      resSelect,
      saveSelect,
      fileNameInput,
      itemLimitInput: advanced.itemLimitInput,
      threadCountInput: advanced.threadCountInput,
      subtitleLanguageInput: advanced.subtitleLanguageInput,
    }),
  );

  toolSelect.onchange = () => {
    const isYtdlp = toolSelect.value === "ytdlp";
    resField.style.display = isYtdlp ? "flex" : "none";
    toolHint.textContent = Reel.getDownloaderHint(toolSelect.value);
  };
  toolSelect.onchange();

  overlay.addEventListener("click", (event) => {
    if (event.target === overlay) overlay.remove();
  });
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
};

Reel.createModalHeader = function (info) {
  const header = Reel.createElement("div", { className: "tenzaa-header" });
  header.appendChild(
    Reel.createElement("img", {
      className: "tenzaa-thumb",
      src: info.thumbnail || "",
    }),
  );

  const meta = Reel.createElement("div", { className: "tenzaa-meta-info" });
  meta.appendChild(
    Reel.createElement("h3", {
      className: "tenzaa-title",
      textContent: info.title,
      title: info.title,
    }),
  );
  meta.appendChild(
    Reel.createElement("span", {
      className: "tenzaa-duration",
      textContent: `Thời lượng: ${info.duration}`,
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

Reel.createToolAndResolutionFields = function (info) {
  const toolField = Reel.createField("Công cụ tải:");
  const toolSelect = Reel.createSelect([
    ["ytdlp", "yt-dlp (Mặc định)"],
    ["gallery-dl", "gallery-dl (Ảnh/Mạng xã hội)"],
    ["aria2c", "aria2c (File trực tiếp/CDN)"],
    ["spotdl", "spotdl (Spotify)"],
    ["subliminal", "subliminal (Phụ đề)"],
  ]);
  toolField.appendChild(toolSelect);
  const toolHint = Reel.createElement("div", {
    className: "tenzaa-media-hint",
  });
  toolField.appendChild(toolHint);

  const resField = Reel.createField("Độ phân giải:");
  const resSelect = Reel.createSelect(
    (info.resolutions || []).map((res) => [res.value, res.label]),
  );
  const targetIndex = Array.from(resSelect.options).findIndex((option) =>
    option.textContent.includes("1080p"),
  );
  resSelect.selectedIndex = targetIndex >= 0 ? targetIndex : 0;
  resField.appendChild(resSelect);
  return { toolSelect, resField, resSelect, toolHint };
};

Reel.createSaveField = function () {
  const field = Reel.createField("Thư mục lưu video:");
  const saveSelect = Reel.createSelect([
    ["Downloads", "Thư mục Downloads"],
    ["Desktop", "Màn hình Desktop"],
    ["Reel", "Thư mục Reel (Dự án)"],
  ]);
  field.appendChild(saveSelect);
  return { saveField: field, saveSelect };
};

Reel.createTextField = function (parent, label, placeholder) {
  const field = Reel.createField(label);
  const input = Reel.createElement("input", {
    className: "tenzaa-input",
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
  );
  const threadCountInput = Reel.appendGridInput(
    grid,
    "Số luồng tải:",
    "number",
    "8",
    { min: "1", max: "64", step: "1" },
  );
  const subtitleLanguageInput = Reel.appendGridInput(
    grid,
    "Ngôn ngữ sub:",
    "text",
    "vi,en",
    { placeholder: "vi,en" },
  );
  return { grid, itemLimitInput, threadCountInput, subtitleLanguageInput };
};

Reel.createModalButtons = function (inputs) {
  const buttons = Reel.createElement("div", { className: "tenzaa-buttons" });
  buttons.appendChild(
    Reel.createElement("button", {
      className: "tenzaa-btn-cancel",
      textContent: "Hủy",
      onclick: () => inputs.overlay.remove(),
    }),
  );
  buttons.appendChild(
    Reel.createElement("button", {
      className: "tenzaa-btn-stop",
      textContent: "Dừng",
      onclick: Reel.stopDownloadsFromModal,
    }),
  );
  buttons.appendChild(
    Reel.createElement("button", {
      className: "tenzaa-btn-download",
      textContent: "Bắt đầu tải",
      onclick: () => Reel.submitModalDownload(inputs),
    }),
  );
  return buttons;
};

Reel.submitModalDownload = function (inputs) {
  const downloader = inputs.toolSelect.value;
  if (downloader === "gallery-dl" && Reel.isFacebookReelsListing(inputs.url)) {
    Reel.showToast(
      "gallery-dl không hỗ trợ trang Facebook /<user>/reels/. Hãy mở một reel cụ thể để dùng yt-dlp.",
      "warning",
    );
    return;
  }

  Reel.checkDownloaderReady(downloader, (ready) => {
    if (!ready.ok) {
      Reel.showToast(ready.message, "warning");
      return;
    }
    chrome.runtime.sendMessage({
      action: "download",
      downloader,
      url: inputs.url,
      format_value: downloader === "ytdlp" ? inputs.resSelect.value : "best",
      save_dir: inputs.saveSelect.value,
      source_platform: Reel.platform,
      page_url: window.location.href,
      page_title: inputs.fileNameInput.value,
      item_limit: Reel.clampNumber(inputs.itemLimitInput.value, 20, 0, 9999),
      thread_count: Reel.clampNumber(inputs.threadCountInput.value, 8, 1, 64),
      subtitle_languages: inputs.subtitleLanguageInput.value || "vi,en",
    });
    inputs.overlay.remove();
  });
};

Reel.stopDownloadsFromModal = function () {
  chrome.runtime.sendMessage({ action: "stop_downloads" }, (response) => {
    const stopped = response?.data?.stopped || [];
    Reel.showToast(
      stopped.length
        ? `Đã dừng: ${stopped.join(", ")}`
        : "Không có tiến trình đang tải.",
      stopped.length ? "success" : "info",
    );
  });
};

Reel.createField = function (labelText) {
  const field = Reel.createElement("div", { className: "tenzaa-field" });
  field.appendChild(Reel.createElement("label", { textContent: labelText }));
  return field;
};

Reel.createSelect = function (options) {
  const select = Reel.createElement("select", { className: "tenzaa-select" });
  for (const [value, label] of options) {
    select.appendChild(
      Reel.createElement("option", { value, textContent: label }),
    );
  }
  return select;
};

Reel.appendGridInput = function (grid, labelText, type, value, attrs = {}) {
  grid.appendChild(Reel.createElement("label", { textContent: labelText }));
  const input = Reel.createElement("input", {
    className: "tenzaa-input",
    type,
    value,
    ...attrs,
  });
  grid.appendChild(input);
  return input;
};

Reel.createElement = function (tag, props = {}) {
  const element = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    element[key] = value;
  }
  return element;
};

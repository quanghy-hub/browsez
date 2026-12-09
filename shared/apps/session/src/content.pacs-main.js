(function () {
  if (window.__sessionSwitcherPacsMainLoaded) {
    return;
  }
  window.__sessionSwitcherPacsMainLoaded = true;

  const CONFIG_EVENT_NAME = "session-switcher:pacs-config";
  const VIEWER_PATH = "/ris/vrViewer";
  const VIEWER_WINDOW_NAME_PREFIX = "session-switcher-pacs-viewer-";
  let viewerTabsEnabled = false;
  let viewerNameTimer = null;
  let originalOpen = null;
  let wrappedOpen = null;
  let textareaAutoSizeTimer = null;
  let textareaInputListenerRegistered = false;

  function isViewerPage() {
    try {
      return new URL(window.location.href).pathname === VIEWER_PATH;
    } catch {
      return false;
    }
  }

  window.addEventListener(CONFIG_EVENT_NAME, (event) => {
    viewerTabsEnabled = event.detail?.enabled === true;
    if (viewerTabsEnabled) {
      installOpenWrapper();
      if (isReportPage()) {
        autoSizeAllTextareas();
        registerTextareaInputListener();
        startTextareaAutoSizeTimer();
        installCopyButton();
      }
    } else {
      uninstallOpenWrapper();
      stopTextareaAutoSizeTimer();
      removeCopyButton();
    }
    syncViewerWindowName();
  });

  function isReportPage() {
    try {
      return /Report\.html$/i.test(new URL(window.location.href).pathname);
    } catch {
      return false;
    }
  }

  function getDocument() {
    try {
      if (typeof document !== "undefined" && document) {
        return document;
      }
    } catch {
      // Fall through to window.document.
    }
    try {
      return window.document || null;
    } catch {
      return null;
    }
  }

  function autoSizeTextarea(ta) {
    if (!ta || !ta.style) {
      return;
    }
    try {
      if (
        typeof ta.value === "string" &&
        ta.__ssSizedValue === ta.value &&
        ta.style &&
        ta.style.height
      ) {
        return;
      }
      let capturedScrollX;
      let capturedScrollY;
      try {
        if (typeof window !== "undefined") {
          if (typeof window.scrollX === "number") {
            capturedScrollX = window.scrollX;
          }
          if (typeof window.scrollY === "number") {
            capturedScrollY = window.scrollY;
          }
        }
      } catch {
        capturedScrollX = undefined;
        capturedScrollY = undefined;
      }
      let previousRows = null;
      let hadRows = false;
      let rowsMode = null;
      try {
        if (typeof ta.getAttribute === "function") {
          previousRows = ta.getAttribute("rows");
          hadRows = previousRows !== null && previousRows !== undefined;
        } else if ("rows" in ta) {
          previousRows = ta.rows;
          hadRows = previousRows !== null && previousRows !== undefined;
        }
        if (typeof ta.setAttribute === "function") {
          ta.setAttribute("rows", "1");
          rowsMode = "attribute";
        } else if ("rows" in ta) {
          ta.rows = 1;
          rowsMode = "property";
        }
      } catch {
        rowsMode = null;
      }
      let h;
      try {
        ta.style.height = "auto";
        h = ta.scrollHeight;
      } finally {
        if (rowsMode !== null) {
          try {
            if (rowsMode === "attribute") {
              if (hadRows) {
                ta.setAttribute("rows", previousRows);
              } else if (typeof ta.removeAttribute === "function") {
                ta.removeAttribute("rows");
              }
            } else if (hadRows) {
              ta.rows = previousRows;
            }
          } catch {
            // Ignore rows restore failures.
          }
        }
      }
      if (typeof h === "number" && h > 0) {
        ta.style.height = h + "px";
        if (typeof ta.value === "string") {
          ta.__ssSizedValue = ta.value;
        }
      }
      try {
        if (
          typeof capturedScrollX === "number" &&
          typeof capturedScrollY === "number" &&
          typeof window !== "undefined" &&
          typeof window.scrollTo === "function" &&
          (window.scrollX !== capturedScrollX ||
            window.scrollY !== capturedScrollY)
        ) {
          window.scrollTo(capturedScrollX, capturedScrollY);
        }
      } catch {
        // Ignore scroll restore failures.
      }
    } catch {
      // Ignore textareas that reject sizing.
    }
  }

  function autoSizeAllTextareas() {
    try {
      const doc = getDocument();
      if (!doc || typeof doc.querySelectorAll !== "function") {
        return;
      }
      const list = doc.querySelectorAll("textarea");
      if (!list) {
        return;
      }
      for (let i = 0; i < list.length; i++) {
        autoSizeTextarea(list[i]);
      }
    } catch {
      // Ignore absent or fake documents.
    }
  }

  function registerTextareaInputListener() {
    if (textareaInputListenerRegistered) {
      return;
    }
    try {
      const doc = getDocument();
      if (!doc || typeof doc.addEventListener !== "function") {
        return;
      }
      doc.addEventListener("input", (event) => {
        const ta = event && event.target;
        if (ta && ta.tagName === "TEXTAREA") {
          autoSizeTextarea(ta);
        }
      });
      textareaInputListenerRegistered = true;
    } catch {
      // Ignore absent or fake documents.
    }
  }

  function startTextareaAutoSizeTimer() {
    if (textareaAutoSizeTimer !== null) {
      return;
    }
    try {
      const schedule =
        typeof window.setInterval === "function"
          ? (cb, ms) => window.setInterval(cb, ms)
          : typeof setInterval === "function"
            ? (cb, ms) => setInterval(cb, ms)
            : null;
      if (!schedule) {
        return;
      }
      textareaAutoSizeTimer = schedule(() => {
        if (!viewerTabsEnabled || textareaAutoSizeTimer === null) {
          return;
        }
        autoSizeAllTextareas();
      }, 800);
    } catch {
      textareaAutoSizeTimer = null;
    }
  }

  function stopTextareaAutoSizeTimer() {
    if (textareaAutoSizeTimer !== null) {
      try {
        if (typeof window.clearInterval === "function") {
          window.clearInterval(textareaAutoSizeTimer);
        } else if (typeof clearInterval === "function") {
          clearInterval(textareaAutoSizeTimer);
        }
      } catch {
        // Ignore clear failures; the handle is dropped below.
      }
      textareaAutoSizeTimer = null;
    }
  }

  const REPORT_COPY_SECTIONS = [
    ["trieuchung", "Triệu chứng"],
    ["mota", "Mô tả"],
    ["ketluan", "Kết luận"],
    ["denghi", "Đề nghị"],
  ];
  const REPORT_COPY_BUTTON_ID = "ss-pacs-copy-report";

  function getReportCopyText() {
    try {
      const doc = getDocument();
      if (!doc || typeof doc.getElementById !== "function") {
        return "";
      }
      const parts = [];
      for (let i = 0; i < REPORT_COPY_SECTIONS.length; i++) {
        try {
          const [id, label] = REPORT_COPY_SECTIONS[i];
          const el = doc.getElementById(id);
          if (el && typeof el.value === "string") {
            const trimmed = el.value.trim();
            if (trimmed !== "") {
              parts.push(label + ": " + trimmed);
            }
          }
        } catch {
          // Skip fields that cannot be read.
        }
      }
      return parts.join("\n\n");
    } catch {
      return "";
    }
  }

  function getNavigator() {
    try {
      if (typeof navigator !== "undefined" && navigator) {
        return navigator;
      }
    } catch {
      // Fall through to window.navigator.
    }
    try {
      return window.navigator || null;
    } catch {
      return null;
    }
  }

  async function copyReportText(text) {
    try {
      const nav = getNavigator();
      try {
        if (
          nav &&
          nav.clipboard &&
          typeof nav.clipboard.writeText === "function"
        ) {
          await nav.clipboard.writeText(text);
          return true;
        }
      } catch {
        // Fall through to the execCommand fallback (non-secure contexts).
      }
      const doc = getDocument();
      if (!doc || typeof doc.createElement !== "function") {
        return false;
      }
      const parent = doc.body || doc.documentElement;
      if (!parent || typeof parent.appendChild !== "function") {
        return false;
      }
      let ta = null;
      try {
        ta = doc.createElement("textarea");
        if (!ta) {
          return false;
        }
        ta.value = text;
        if (ta.style) {
          ta.style.position = "fixed";
          ta.style.opacity = "0";
        }
        parent.appendChild(ta);
        try {
          if (typeof ta.focus === "function") {
            ta.focus();
          }
        } catch {
          // Ignore focus failures.
        }
        try {
          if (typeof ta.select === "function") {
            ta.select();
          }
        } catch {
          // Ignore select failures.
        }
        let ok = false;
        try {
          ok =
            typeof doc.execCommand === "function"
              ? !!doc.execCommand("copy")
              : false;
        } catch {
          ok = false;
        }
        return ok;
      } finally {
        if (ta) {
          try {
            if (typeof ta.remove === "function") {
              ta.remove();
            } else if (
              ta.parentNode &&
              typeof ta.parentNode.removeChild === "function"
            ) {
              ta.parentNode.removeChild(ta);
            }
          } catch {
            // Ignore removal failures.
          }
        }
      }
    } catch {
      return false;
    }
  }

  function scheduleCopyButtonRevert(button) {
    const revert = () => {
      try {
        button.textContent = "Copy báo cáo";
      } catch {
        // Ignore feedback updates on detached/fake buttons.
      }
    };
    try {
      if (
        typeof window !== "undefined" &&
        typeof window.setTimeout === "function"
      ) {
        window.setTimeout(revert, 1200);
        return;
      }
    } catch {
      // Fall through to the global timer.
    }
    try {
      if (typeof setTimeout === "function") {
        setTimeout(revert, 1200);
      }
    } catch {
      // Ignore timer failures.
    }
  }

  function installCopyButton() {
    try {
      if (!isReportPage()) {
        return;
      }
      const doc = getDocument();
      if (
        !doc ||
        typeof doc.createElement !== "function" ||
        typeof doc.getElementById !== "function"
      ) {
        return;
      }
      const parent = doc.body || doc.documentElement;
      if (!parent || typeof parent.appendChild !== "function") {
        return;
      }
      try {
        if (doc.getElementById(REPORT_COPY_BUTTON_ID)) {
          return;
        }
      } catch {
        return;
      }
      const button = doc.createElement("button");
      if (!button) {
        return;
      }
      button.id = REPORT_COPY_BUTTON_ID;
      button.type = "button";
      button.textContent = "Copy báo cáo";
      if (button.style) {
        button.style.position = "fixed";
        button.style.top = "12px";
        button.style.right = "12px";
        button.style.zIndex = "999999";
        button.style.padding = "6px 12px";
        button.style.cursor = "pointer";
      }
      if (typeof button.addEventListener === "function") {
        button.addEventListener("click", () => {
          const showFeedback = (ok) => {
            try {
              button.textContent = ok ? "✓ Đã copy" : "Lỗi copy";
            } catch {
              // Ignore feedback updates on detached/fake buttons.
            }
            scheduleCopyButtonRevert(button);
            return ok;
          };
          return copyReportText(getReportCopyText())
            .then(showFeedback)
            .catch(() => showFeedback(false));
        });
      }
      parent.appendChild(button);
    } catch {
      // Ignore absent or fake documents.
    }
  }

  function removeCopyButton() {
    try {
      const doc = getDocument();
      if (!doc || typeof doc.getElementById !== "function") {
        return;
      }
      let el = null;
      try {
        el = doc.getElementById(REPORT_COPY_BUTTON_ID);
      } catch {
        return;
      }
      if (!el) {
        return;
      }
      try {
        if (typeof el.remove === "function") {
          el.remove();
        } else if (
          el.parentNode &&
          typeof el.parentNode.removeChild === "function"
        ) {
          el.parentNode.removeChild(el);
        }
      } catch {
        // Ignore removal failures.
      }
    } catch {
      // Ignore absent or fake documents.
    }
  }

  function installOpenWrapper() {
    if (typeof window.open !== "function") {
      return;
    }
    if (window.open.__ssPacsWrapped === true) {
      return;
    }
    if (!originalOpen) {
      originalOpen = window.open;
    }
    if (!wrappedOpen) {
      wrappedOpen = function (url, target, features) {
        const t = String(target == null ? "" : target)
          .trim()
          .toLowerCase();
        if (
          typeof features === "string" &&
          features.trim() !== "" &&
          t !== "_self" &&
          t !== "_parent" &&
          t !== "_top" &&
          !namesExistingFrame(target)
        ) {
          return originalOpen.call(window, url, "_blank", "");
        }
        return originalOpen.apply(window, arguments);
      };
      wrappedOpen.__ssPacsWrapped = true;
      wrappedOpen.__ssOriginal = originalOpen;
    }
    window.open = wrappedOpen;
  }

  function uninstallOpenWrapper() {
    if (wrappedOpen && originalOpen && window.open === wrappedOpen) {
      window.open = originalOpen;
    }
  }

  function namesExistingFrame(name) {
    if (!name) {
      return false;
    }
    try {
      const w = window.top || window;
      const frames = w.frames;
      if (frames) {
        for (let i = 0; i < frames.length; i++) {
          const frame = frames[i];
          if (frame && frame.name === name) {
            return true;
          }
        }
      }
    } catch {
      // Cross-origin frame access can throw; treat as no matching frame.
    }
    return false;
  }

  function syncViewerWindowName() {
    if (!viewerTabsEnabled || !isViewerPage()) {
      stopViewerNameTimer();
      return;
    }

    neutralizeViewerWindowName();
    if (!viewerNameTimer) {
      viewerNameTimer = window.setInterval(neutralizeViewerWindowName, 500);
      window.setTimeout(stopViewerNameTimer, 10000);
    }
  }

  function neutralizeViewerWindowName() {
    if (!viewerTabsEnabled || !isViewerPage()) {
      stopViewerNameTimer();
      return;
    }
    if (!window.name || !window.name.startsWith(VIEWER_WINDOW_NAME_PREFIX)) {
      window.name = `${VIEWER_WINDOW_NAME_PREFIX}${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }
  }

  function stopViewerNameTimer() {
    if (viewerNameTimer) {
      window.clearInterval(viewerNameTimer);
      viewerNameTimer = null;
    }
  }
})();

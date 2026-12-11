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
  let reportFillStarted = false;
  let reportFillRetryScheduled = false;
  let reportFillRetryTimer = null;
  let reportFillGeneration = 0;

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
        maybeFillReportFromServer();
      }
    } else {
      uninstallOpenWrapper();
      stopTextareaAutoSizeTimer();
      removeCopyButton();
      resetReportFillGuard();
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
            const markerIndex = el.value
              .toLowerCase()
              .indexOf("<#conclude_print");
            const cleaned =
              markerIndex >= 0 ? el.value.slice(0, markerIndex) : el.value;
            const trimmed = cleaned.trim();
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

  const REPORT_TEXT_FIELD_IDS = ["trieuchung", "mota", "ketluan", "denghi"];

  function resetReportFillGuard() {
    reportFillStarted = false;
    reportFillRetryScheduled = false;
    reportFillGeneration++;
    clearReportFillRetryTimer();
  }

  function clearReportFillRetryTimer() {
    if (
      reportFillRetryTimer === null ||
      reportFillRetryTimer === undefined
    ) {
      return;
    }
    const timer = reportFillRetryTimer;
    reportFillRetryTimer = null;
    try {
      if (typeof window !== "undefined" && window && typeof window.clearTimeout === "function") {
        window.clearTimeout(timer);
        return;
      }
    } catch {
      // Fall through to the global timer.
    }
    try {
      if (typeof clearTimeout === "function") {
        clearTimeout(timer);
      }
    } catch {
      // Ignore clear failures.
    }
  }

  function getReportField(doc, id) {
    try {
      if (!doc || typeof doc.getElementById !== "function") {
        return null;
      }
      return doc.getElementById(id) || null;
    } catch {
      return null;
    }
  }

  function hasEmptyReportField(doc) {
    for (let i = 0; i < REPORT_TEXT_FIELD_IDS.length; i++) {
      try {
        const el = getReportField(doc, REPORT_TEXT_FIELD_IDS[i]);
        if (el && typeof el.value === "string" && el.value.trim() === "") {
          return true;
        }
      } catch {
        // Skip fields that cannot be read.
      }
    }
    return false;
  }

  function parseReportCookie(doc) {
    try {
      if (!doc || typeof doc.cookie !== "string" || doc.cookie === "") {
        return null;
      }
      let rawValue = null;
      const pairs = doc.cookie.split(";");
      for (let i = 0; i < pairs.length; i++) {
        const pair = pairs[i].trim();
        const eqIndex = pair.indexOf("=");
        if (eqIndex <= 0) {
          continue;
        }
        if (pair.slice(0, eqIndex).trim() === "report") {
          rawValue = pair.slice(eqIndex + 1);
          break;
        }
      }
      if (rawValue === null || rawValue === "") {
        return null;
      }
      const tryParse = (text) => {
        try {
          const parsed = JSON.parse(text);
          return parsed && typeof parsed === "object" ? parsed : null;
        } catch {
          return null;
        }
      };
      let parsed = tryParse(rawValue);
      if (parsed) {
        return parsed;
      }
      try {
        parsed = tryParse(decodeURIComponent(rawValue));
        if (parsed) {
          return parsed;
        }
      } catch {
        // Ignore decoding failures.
      }
      const unquoted = rawValue.trim().replace(/^"|"$/g, "");
      return tryParse(unquoted);
    } catch {
      return null;
    }
  }

  function reportParamString(value) {
    return value === null || value === undefined ? "" : String(value);
  }

  function getURLSearchParamsCtor() {
    try {
      if (typeof globalThis.URLSearchParams === "function") {
        return globalThis.URLSearchParams;
      }
    } catch {
      // Fall through to window.
    }
    try {
      if (typeof window !== "undefined" && window && typeof window.URLSearchParams === "function") {
        return window.URLSearchParams;
      }
    } catch {
      // Ignore absent constructors.
    }
    return null;
  }

  function buildReportBody(params) {
    const entries = [
      ["action", "get"],
      ["iuid", reportParamString(params.iuid)],
      ["pid", reportParamString(params.patId)],
      ["accNo", reportParamString(params.accNo)],
      ["shortdate", reportParamString(params.shortDate)],
    ];
    const Ctor = getURLSearchParamsCtor();
    if (Ctor) {
      try {
        const body = new Ctor();
        for (let i = 0; i < entries.length; i++) {
          body.append(entries[i][0], entries[i][1]);
        }
        return body;
      } catch {
        // Fall through to the encoded-string body.
      }
    }
    return entries
      .map((entry) => encodeURIComponent(entry[0]) + "=" + encodeURIComponent(entry[1]))
      .join("&");
  }

  function getGlobalFetch() {
    try {
      if (typeof fetch === "function") {
        return fetch;
      }
    } catch {
      // Fall through to window.fetch.
    }
    try {
      if (typeof window !== "undefined" && window && typeof window.fetch === "function") {
        return window.fetch;
      }
    } catch {
      // Ignore absent fetch.
    }
    return null;
  }

  function getXHRConstructor() {
    try {
      if (typeof globalThis.XMLHttpRequest === "function") {
        return globalThis.XMLHttpRequest;
      }
    } catch {
      // Fall through to window.
    }
    try {
      if (typeof window !== "undefined" && window && typeof window.XMLHttpRequest === "function") {
        return window.XMLHttpRequest;
      }
    } catch {
      // Ignore absent constructors.
    }
    return null;
  }

  function scheduleReportFillRetry() {
    if (reportFillRetryScheduled) {
      return;
    }
    let schedule = null;
    try {
      if (typeof window !== "undefined" && window && typeof window.setTimeout === "function") {
        schedule = (cb, ms) => window.setTimeout(cb, ms);
      }
    } catch {
      schedule = null;
    }
    if (!schedule) {
      try {
        if (typeof setTimeout === "function") {
          schedule = (cb, ms) => setTimeout(cb, ms);
        }
      } catch {
        schedule = null;
      }
    }
    if (!schedule) {
      return;
    }
    reportFillRetryScheduled = true;
    try {
      reportFillRetryTimer = schedule(() => {
        reportFillRetryScheduled = false;
        reportFillRetryTimer = null;
        try {
          if (!viewerTabsEnabled) {
            return;
          }
          attemptReportFill(true);
        } catch {
          // Ignore retry failures.
        }
      }, 800);
    } catch {
      reportFillRetryScheduled = false;
      reportFillRetryTimer = null;
    }
  }

  function maybeFillReportFromServer() {
    try {
      if (!viewerTabsEnabled || reportFillStarted || reportFillRetryScheduled) {
        return;
      }
      attemptReportFill(false);
    } catch {
      // Ignore report-fill failures.
    }
  }

  function attemptReportFill(isRetry) {
    try {
      if (!viewerTabsEnabled || reportFillStarted) {
        return;
      }
      const doc = getDocument();
      if (!doc || typeof doc.getElementById !== "function") {
        return;
      }
      if (!hasEmptyReportField(doc)) {
        return;
      }
      const params = parseReportCookie(doc);
      const accNo = params ? reportParamString(params.accNo) : "";
      if (!params || accNo.trim() === "") {
        if (!isRetry) {
          scheduleReportFillRetry();
        }
        return;
      }
      const fetchFn = getGlobalFetch();
      const XHRCtor = fetchFn ? null : getXHRConstructor();
      if (!fetchFn && !XHRCtor) {
        return;
      }
      const body = buildReportBody(params);
      reportFillStarted = true;
      const generation = reportFillGeneration;
      const handleText = (text) => {
        try {
          if (generation !== reportFillGeneration || !viewerTabsEnabled) {
            return;
          }
          applyReportPayload(doc, text);
        } catch {
          // Ignore payload failures.
        }
      };
      if (fetchFn) {
        let result;
        try {
          result = fetchFn.call(window, "Report.do", {
            method: "POST",
            credentials: "same-origin",
            body,
          });
        } catch {
          return;
        }
        Promise.resolve(result)
          .then(async (response) => {
            try {
              if (generation !== reportFillGeneration || !viewerTabsEnabled) {
                return;
              }
              let text = null;
              if (typeof response === "string") {
                text = response;
              } else if (response && typeof response.text === "function") {
                text = await response.text();
              }
              handleText(text);
            } catch {
              // Ignore response-read failures.
            }
          })
          .catch(() => {});
      } else {
        requestReportViaXhr(XHRCtor, body)
          .then((text) => handleText(text))
          .catch(() => {});
      }
    } catch {
      // Ignore report-fill failures.
    }
  }

  function requestReportViaXhr(XHRCtor, body) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(typeof value === "string" ? value : null);
      };
      try {
        const xhr = new XHRCtor();
        xhr.open("POST", "Report.do", true);
        try {
          if (typeof xhr.setRequestHeader === "function") {
            xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
          }
        } catch {
          // Ignore header failures.
        }
        const onLoad = () => {
          try {
            done(xhr.responseText);
          } catch {
            done(null);
          }
        };
        const onReadyStateChange = () => {
          try {
            if (typeof xhr.readyState === "number" && xhr.readyState !== 4) {
              return;
            }
            onLoad();
          } catch {
            done(null);
          }
        };
        try {
          xhr.onload = onLoad;
        } catch {
          // Ignore handler assignment failures.
        }
        try {
          xhr.onreadystatechange = onReadyStateChange;
        } catch {
          // Ignore handler assignment failures.
        }
        xhr.send(body);
      } catch {
        done(null);
      }
    });
  }

  function getAtobFn() {
    try {
      if (typeof atob === "function") {
        return atob;
      }
    } catch {
      // Fall through to window.
    }
    try {
      if (typeof window !== "undefined" && window && typeof window.atob === "function") {
        return window.atob;
      }
    } catch {
      // Ignore absent helpers.
    }
    return null;
  }

  function getTextDecoderCtor() {
    try {
      if (typeof TextDecoder === "function") {
        return TextDecoder;
      }
    } catch {
      // Fall through to window.
    }
    try {
      if (typeof window !== "undefined" && window && typeof window.TextDecoder === "function") {
        return window.TextDecoder;
      }
    } catch {
      // Ignore absent helpers.
    }
    return null;
  }

  function decodeReportBase64(text) {
    try {
      const atobFn = getAtobFn();
      if (!atobFn) {
        return null;
      }
      let binary;
      try {
        binary = atobFn(String(text).trim());
      } catch {
        return null;
      }
      if (typeof binary !== "string") {
        return null;
      }
      const TextDecoderCtor = getTextDecoderCtor();
      if (!TextDecoderCtor) {
        return binary;
      }
      try {
        const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
        return new TextDecoderCtor("utf-8").decode(bytes);
      } catch {
        return binary;
      }
    } catch {
      return null;
    }
  }

  function isValidSourcePart(value) {
    if (value === null || value === undefined) {
      return false;
    }
    const text = String(value);
    if (text.trim() === "" || text.trim() === "null") {
      return false;
    }
    return true;
  }

  function applyReportPayload(doc, text) {
    try {
      if (typeof text !== "string" || text === "") {
        return;
      }
      let payload = text;
      if (payload.indexOf("%p%") === -1) {
        const decoded = decodeReportBase64(payload);
        if (typeof decoded !== "string" || decoded.indexOf("%p%") === -1) {
          return;
        }
        payload = decoded;
      }
      const parts = payload.split("%p%");
      let textMap;
      let docMap;
      if (parts.length >= 15) {
        textMap = [
          ["trieuchung", 13],
          ["mota", 8],
          ["ketluan", 10],
          ["denghi", 9],
        ];
        docMap = [
          ["doccode", 11],
          ["docname", 12],
        ];
      } else if (parts.length === 11) {
        textMap = [
          ["trieuchung", 7],
          ["mota", 9],
          ["ketluan", 10],
        ];
        docMap = [
          ["doccode", 5],
          ["docname", 6],
        ];
      } else {
        return;
      }
      let filled = false;
      for (let i = 0; i < textMap.length; i++) {
        try {
          const source = parts[textMap[i][1]];
          if (!isValidSourcePart(source)) {
            continue;
          }
          const el = getReportField(doc, textMap[i][0]);
          if (!el || typeof el.value !== "string" || el.value.trim() !== "") {
            continue;
          }
          el.value = source;
          filled = true;
        } catch {
          // Skip fields that cannot be filled.
        }
      }
      for (let i = 0; i < docMap.length; i++) {
        try {
          const source = parts[docMap[i][1]];
          if (!isValidSourcePart(source)) {
            continue;
          }
          const el = getReportField(doc, docMap[i][0]);
          if (!el || typeof el.value !== "string") {
            continue;
          }
          const current = el.value.trim();
          if (current !== "" && current !== "0000" && current !== "Unknown") {
            continue;
          }
          el.value = source;
          filled = true;
        } catch {
          // Skip fields that cannot be filled.
        }
      }
      if (filled) {
        autoSizeAllTextareas();
      }
    } catch {
      // Ignore payload failures.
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

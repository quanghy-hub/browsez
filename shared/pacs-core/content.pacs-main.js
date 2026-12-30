(function () {
  if (window.__sessionSwitcherPacsMainLoaded) {
    return;
  }
  window.__sessionSwitcherPacsMainLoaded = true;

  const CONFIG_EVENT_NAME = "session-switcher:pacs-config";
  const VIEWER_PATH = "/ris/vrViewer";
  const TOUCH_VIEWER_PATH_RE = /(?:^|\/)(?:vrviewer|viewer\.html)$/i;
  const VIEWER_WINDOW_NAME_PREFIX = "session-switcher-pacs-viewer-";
  let viewerTabsEnabled = false;
  let touchScrollSpeed = 1;
  let viewerNameTimer = null;
  let viewerNameStopTimer = null;
  let originalOpen = null;
  let wrappedOpen = null;
  let textareaAutoSizeTimer = null;
  let textareaInputListenerRegistered = false;
  let reportFillStarted = false;
  let reportFillRetryScheduled = false;
  let reportFillRetryTimer = null;
  let reportFillGeneration = 0;

  function isViewerUrl(href) {
    try {
      const path = new URL(href).pathname.replace(/\/+$/, "").toLowerCase();
      return path === VIEWER_PATH.toLowerCase();
    } catch {
      return false;
    }
  }

  function isTouchViewerUrl(href) {
    try {
      const path = new URL(href).pathname.replace(/\/+$/, "");
      return TOUCH_VIEWER_PATH_RE.test(path);
    } catch {
      return false;
    }
  }

  function isViewerPage() {
    return isViewerUrl(window.location.href);
  }

  function isTouchViewerPage() {
    if (isTouchViewerUrl(window.location.href)) return true;
    try {
      if (window.top && window.top !== window && isTouchViewerUrl(window.top.location.href)) {
        return true;
      }
    } catch {
      // Cross-origin top frame: ignore.
    }
    return false;
  }

  window.addEventListener(CONFIG_EVENT_NAME, (event) => {
    viewerTabsEnabled = event.detail?.enabled === true;
    touchScrollSpeed = normalizeTouchScrollSpeed(event.detail?.touchScrollSpeed);
    if (viewerTabsEnabled) {
      installOpenWrapper();
      if (isTouchViewerPage()) {
        installTouchSliceScroll();
      } else {
        uninstallTouchSliceScroll();
      }
      if (isReportPage()) {
        autoSizeAllTextareas();
        registerTextareaInputListener();
        startTextareaAutoSizeTimer();
        installCopyButton();
        maybeFillReportFromServer();
      }
    } else {
      uninstallOpenWrapper();
      uninstallTouchSliceScroll();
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
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        const timer = controller && typeof window.setTimeout === "function"
          ? window.setTimeout(() => controller.abort(), 15000)
          : null;
        try {
          result = fetchFn.call(window, "Report.do", {
            method: "POST",
            credentials: "same-origin",
            redirect: "manual",
            body,
            ...(controller ? { signal: controller.signal } : {}),
          });
        } catch {
          if (timer !== null && typeof window.clearTimeout === "function") window.clearTimeout(timer);
          return;
        }
        Promise.resolve(result)
          .then(async (response) => {
            try {
              if (generation !== reportFillGeneration || !viewerTabsEnabled) {
                return;
              }
              if (response && typeof response === "object" && response.ok === false) {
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
            } finally {
              if (timer !== null && typeof window.clearTimeout === "function") window.clearTimeout(timer);
            }
          })
          .catch(() => {
            if (timer !== null && typeof window.clearTimeout === "function") window.clearTimeout(timer);
          });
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
          xhr.timeout = 15000;
        } catch {
          // Ignore timeout assignment failures.
        }
        try {
          if (typeof xhr.setRequestHeader === "function") {
            xhr.setRequestHeader("Content-Type", "application/x-www-form-urlencoded");
          }
        } catch {
          // Ignore header failures.
        }
        const onLoad = () => {
          try {
            if (typeof xhr.status === "number" && xhr.status !== 0 && (xhr.status < 200 || xhr.status >= 300)) {
              done(null);
              return;
            }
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
        const onFail = () => done(null);
        try {
          xhr.onload = onLoad;
          xhr.onerror = onFail;
          xhr.onabort = onFail;
          xhr.ontimeout = onFail;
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
          const preserved = [];
          const tokens = features.toLowerCase().split(/[\s,]+/);
          if (tokens.includes("noopener")) preserved.push("noopener");
          if (tokens.includes("noreferrer")) preserved.push("noreferrer");
          return originalOpen.call(window, url, "_blank", preserved.join(","));
        }
        return originalOpen.apply(window, arguments);
      };
      wrappedOpen.__ssPacsWrapped = true;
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
          try {
            const frame = frames[i];
            if (frame && frame.name === name) {
              return true;
            }
          } catch {
            // Skip cross-origin frame and continue checking remaining frames.
          }
        }
      }
    } catch {
      // Cross-origin top access can throw; treat as no matching frame.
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
      viewerNameStopTimer = window.setTimeout(stopViewerNameTimer, 10000);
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
    if (viewerNameStopTimer) {
      if (typeof window.clearTimeout === "function") {
        window.clearTimeout(viewerNameStopTimer);
      }
      viewerNameStopTimer = null;
    }
  }

  // ===== Touch-to-Wheel CT Slice Scroll (mobile / touch devices on /ris/vrViewer) =====
  const TOUCH_STYLE_ID = "ss-pacs-touch-style";
  const TOUCH_INTERACTIVE_SELECTOR =
    "button, a, input, select, textarea, label, [role='button'], [role='slider'], [role='menuitem'], [contenteditable='true']";
  const TOUCH_SLICE_STEP_PX = 14;
  const TOUCH_DEADZONE_PX = 6;
  const TOUCH_MIN_IMAGE_SIDE = 120;
  const TOUCH_MIN_CANVAS_SIDE = 40;
  const TOUCH_WHEEL_DELTA = 100;
  const TOUCH_MAX_STEPS_PER_FRAME = 1;
  const TOUCH_SPEED_OPTIONS = [1, 2, 3, 4, 5, 6];
  // Android overlay scrollbars are OS-drawn, fade out, and cannot be grabbed
  // by touch or a Bluetooth mouse, so the viewer gets its own draggable thumb.
  const VSB_WIDTH_PX = 16;
  const VSB_MIN_THUMB_PX = 28;
  const VSB_MIN_SIDE_PX = 80;
  const VSB_SCAN_MS = 1000;

  let touchSliceInstalled = false;
  let touchDrag = null;
  let touchStepRaf = 0;
  let touchPendingDeltaY = 0;
  let touchLastClientX = 0;
  let touchLastClientY = 0;
  let touchActiveTarget = null;
  const virtualScrollbars = new Map();
  let vsbInstalled = false;
  let vsbScanTimer = 0;
  let vsbDrag = null;

  function normalizeTouchScrollSpeed(value) {
    const speed = Number(value);
    return TOUCH_SPEED_OPTIONS.includes(speed) ? speed : 1;
  }

  function isTouchCapable() {
    try {
      if ("ontouchstart" in window) return true;
    } catch {
      // Ignore restricted globals.
    }
    try {
      const nav = getNavigator();
      return Boolean(nav && Number(nav.maxTouchPoints) > 0);
    } catch {
      return false;
    }
  }

  function installTouchStyles() {
    const doc = getDocument();
    if (!doc || typeof doc.createElement !== "function" || typeof doc.getElementById !== "function") {
      return;
    }
    if (doc.getElementById(TOUCH_STYLE_ID)) return;
    const parent = doc.head || doc.documentElement;
    if (!parent || typeof parent.appendChild !== "function") return;
    const style = doc.createElement("style");
    style.id = TOUCH_STYLE_ID;
    style.textContent =
      "canvas{touch-action:none!important}html,body{overscroll-behavior-y:none!important}";
    parent.appendChild(style);
  }

  function removeTouchStyles() {
    const doc = getDocument();
    if (!doc || typeof doc.getElementById !== "function") return;
    const style = doc.getElementById(TOUCH_STYLE_ID);
    if (!style) return;
    try {
      if (typeof style.remove === "function") style.remove();
      else style.parentNode?.removeChild?.(style);
    } catch {
      // Ignore removal failures.
    }
  }

  function isCoarsePointer() {
    try {
      const view = window;
      if (view && typeof view.matchMedia === "function") {
        const mq = view.matchMedia("(pointer: coarse)");
        if (mq) return mq.matches === true;
      }
    } catch {
      // Fall through: assume coarse so touch devices still get a thumb.
    }
    return true;
  }

  function isVirtualScrollable(el) {
    if (!el || el.isConnected === false) return false;
    if (!((el.scrollHeight || 0) > (el.clientHeight || 0) + 8)) return false;
    if (!((el.clientHeight || 0) >= VSB_MIN_SIDE_PX)) return false;
    if (!((el.clientWidth || 0) >= VSB_MIN_SIDE_PX)) return false;
    const doc = getDocument();
    // Root scrollers report visible overflow but still scroll the viewport.
    if (doc && (el === doc.documentElement || el === doc.body)) return true;
    try {
      const view = el.ownerDocument?.defaultView || window;
      const cs =
        view && typeof view.getComputedStyle === "function" ? view.getComputedStyle(el) : null;
      if (cs && cs.overflowY) {
        return cs.overflowY === "auto" || cs.overflowY === "scroll" || cs.overflowY === "overlay";
      }
    } catch {
      // Fall through: treat a tall scrollable box as a scroll container.
    }
    return true;
  }

  function removeVirtualThumb(entry) {
    const thumb = entry?.thumb;
    if (!thumb) return;
    try {
      if (typeof thumb.remove === "function") thumb.remove();
      else if (thumb.parentNode && typeof thumb.parentNode.removeChild === "function") {
        thumb.parentNode.removeChild(thumb);
      }
    } catch {
      // Ignore removal failures.
    }
  }

  function updateVirtualThumb(entry) {
    const { el, thumb } = entry;
    if (typeof el.getBoundingClientRect !== "function") {
      thumb.style.display = "none";
      return;
    }
    let rect;
    try {
      rect = el.getBoundingClientRect();
    } catch {
      rect = null;
    }
    const max = (el.scrollHeight || 0) - (el.clientHeight || 0);
    if (!rect || !(rect.height > 0) || !(max > 8)) {
      thumb.style.display = "none";
      return;
    }
    const thumbH = Math.max(VSB_MIN_THUMB_PX, (rect.height * el.clientHeight) / el.scrollHeight);
    const travel = Math.max(0, rect.height - thumbH);
    const ratio = max > 0 ? (el.scrollTop || 0) / max : 0;
    thumb.style.display = "";
    thumb.style.height = `${thumbH}px`;
    thumb.style.width = `${VSB_WIDTH_PX}px`;
    thumb.style.left = `${Math.max(rect.left || 0, (rect.right || 0) - VSB_WIDTH_PX - 2)}px`;
    thumb.style.top = `${(rect.top || 0) + travel * ratio}px`;
  }

  function createVirtualThumb(doc, el) {
    const thumb = doc.createElement("div");
    if (!thumb || typeof thumb.style !== "object" || thumb.style === null) return null;
    thumb.className = "ss-pacs-vsb-thumb";
    if (typeof thumb.setAttribute === "function") thumb.setAttribute("aria-hidden", "true");
    thumb.style.position = "fixed";
    thumb.style.margin = "0";
    thumb.style.padding = "0";
    thumb.style.border = "1px solid rgba(0,0,0,0.4)";
    thumb.style.borderRadius = "8px";
    thumb.style.background = "rgba(255,255,255,0.5)";
    thumb.style.boxSizing = "border-box";
    thumb.style.zIndex = "2147483647";
    thumb.style.touchAction = "none";
    thumb.style.cursor = "pointer";
    if (typeof thumb.addEventListener === "function") {
      thumb.addEventListener("pointerdown", (event) => onVirtualThumbDown(el, event));
    }
    return thumb;
  }

  function refreshVirtualScrollbars() {
    const doc = getDocument();
    if (!doc || typeof doc.querySelectorAll !== "function") return;
    // Hidden tab/frame: skip the full-tree scan entirely. The 1s interval
    // keeps ticking as a cheap no-op and resumes on visibility return.
    if (doc.hidden) return;
    let els;
    try {
      els = Array.from(doc.querySelectorAll("*")).slice(0, 6000);
    } catch {
      return;
    }
    const parent = doc.body || doc.documentElement;
    const seen = new Set();
    for (const el of els) {
      if (!isVirtualScrollable(el)) continue;
      seen.add(el);
      let entry = virtualScrollbars.get(el);
      if (!entry) {
        if (!parent || typeof parent.appendChild !== "function") continue;
        const thumb = createVirtualThumb(doc, el);
        if (!thumb) continue;
        parent.appendChild(thumb);
        entry = { el, thumb };
        virtualScrollbars.set(el, entry);
      }
      updateVirtualThumb(entry);
    }
    for (const [el, entry] of Array.from(virtualScrollbars.entries())) {
      if (seen.has(el)) continue;
      removeVirtualThumb(entry);
      virtualScrollbars.delete(el);
      if (vsbDrag?.el === el) vsbDrag = null;
    }
  }

  function onVirtualThumbDown(el, event) {
    if (!el || !event || typeof event.clientY !== "number") return;
    if (typeof event.preventDefault === "function") event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    vsbDrag = { el, startY: event.clientY, startTop: el.scrollTop || 0 };
  }

  function onVirtualPointerMove(event) {
    if (!vsbDrag || !event || typeof event.clientY !== "number") return;
    const { el } = vsbDrag;
    if (typeof el.getBoundingClientRect !== "function") return;
    let rect;
    try {
      rect = el.getBoundingClientRect();
    } catch {
      return;
    }
    const max = (el.scrollHeight || 0) - (el.clientHeight || 0);
    if (!rect || !(rect.height > 0) || !(max > 0)) return;
    const thumbH = Math.max(VSB_MIN_THUMB_PX, (rect.height * el.clientHeight) / el.scrollHeight);
    const travel = Math.max(1, rect.height - thumbH);
    el.scrollTop = vsbDrag.startTop + ((event.clientY - vsbDrag.startY) / travel) * max;
    const entry = virtualScrollbars.get(el);
    if (entry) updateVirtualThumb(entry);
    if (typeof event.preventDefault === "function") event.preventDefault();
  }

  function onVirtualPointerUp() {
    vsbDrag = null;
  }

  function onVirtualScroll(event) {
    const doc = getDocument();
    let target = event?.target;
    if (doc && target === doc) target = doc.documentElement;
    const entry = target ? virtualScrollbars.get(target) : null;
    if (entry) updateVirtualThumb(entry);
  }

  let vsbResizeRaf = 0;

  // Resize fires in storms (rotation, URL-bar show/hide); coalesce to one
  // full-tree refresh per frame instead of scanning per event.
  function onVirtualResize() {
    if (vsbResizeRaf) return;
    const raf =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame.bind(window)
        : null;
    if (!raf) {
      refreshVirtualScrollbars();
      return;
    }
    vsbResizeRaf = raf(() => {
      vsbResizeRaf = 0;
      refreshVirtualScrollbars();
    });
  }

  function installVirtualScrollbars() {
    if (vsbInstalled) return;
    if (!isCoarsePointer()) return;
    const doc = getDocument();
    if (!doc || typeof doc.querySelectorAll !== "function") return;
    if (typeof doc.addEventListener !== "function") return;
    const parent = doc.body || doc.documentElement;
    if (!parent || typeof parent.appendChild !== "function") return;
    vsbInstalled = true;
    doc.addEventListener("pointermove", onVirtualPointerMove, { capture: true, passive: false });
    doc.addEventListener("pointerup", onVirtualPointerUp, { capture: true });
    doc.addEventListener("pointercancel", onVirtualPointerUp, { capture: true });
    doc.addEventListener("scroll", onVirtualScroll, { capture: true, passive: true });
    try {
      if (typeof window.addEventListener === "function") {
        window.addEventListener("resize", onVirtualResize);
      }
    } catch {
      // Ignore listener failures.
    }
    refreshVirtualScrollbars();
    try {
      vsbScanTimer = window.setInterval(refreshVirtualScrollbars, VSB_SCAN_MS);
    } catch {
      vsbScanTimer = 0;
    }
  }

  function uninstallVirtualScrollbars() {
    vsbDrag = null;
    if (vsbInstalled) {
      const doc = getDocument();
      if (doc && typeof doc.removeEventListener === "function") {
        doc.removeEventListener("pointermove", onVirtualPointerMove, { capture: true });
        doc.removeEventListener("pointerup", onVirtualPointerUp, { capture: true });
        doc.removeEventListener("pointercancel", onVirtualPointerUp, { capture: true });
        doc.removeEventListener("scroll", onVirtualScroll, { capture: true });
      }
      try {
        if (typeof window.removeEventListener === "function") {
          window.removeEventListener("resize", onVirtualResize);
        }
      } catch {
        // Ignore listener failures.
      }
    }
    if (vsbResizeRaf) {
      try {
        window.cancelAnimationFrame?.(vsbResizeRaf);
      } catch {
        // Ignore cancel failures.
      }
      vsbResizeRaf = 0;
    }
    if (vsbScanTimer) {
      try {
        window.clearInterval(vsbScanTimer);
      } catch {
        // Ignore clear failures.
      }
      vsbScanTimer = 0;
    }
    for (const entry of virtualScrollbars.values()) removeVirtualThumb(entry);
    virtualScrollbars.clear();
    vsbInstalled = false;
  }

  function isInteractiveTouchNode(node) {
    if (!node || typeof node.closest !== "function") return false;
    try {
      return Boolean(node.closest(TOUCH_INTERACTIVE_SELECTOR));
    } catch {
      return false;
    }
  }

  function isLargeViewerMedia(node, minSide) {
    if (!node || typeof node.getBoundingClientRect !== "function") return true;
    try {
      const rect = node.getBoundingClientRect();
      return rect && rect.width >= minSide && rect.height >= minSide;
    } catch {
      return false;
    }
  }

  function findSliceScrollTarget(event, touch) {
    const rawTarget = event?.target;
    if (!rawTarget || isInteractiveTouchNode(rawTarget)) return null;
    if (typeof rawTarget.closest === "function") {
      try {
        const directCanvas = rawTarget.closest("canvas");
        if (directCanvas && isLargeViewerMedia(directCanvas, TOUCH_MIN_CANVAS_SIDE)) {
          return directCanvas;
        }
      } catch {
        // Fall through to hit testing.
      }
    }
    const tag = String(rawTarget.tagName || "").toUpperCase();
    if (tag === "CANVAS" && isLargeViewerMedia(rawTarget, TOUCH_MIN_CANVAS_SIDE)) {
      return rawTarget;
    }
    if (tag === "IMG" && isLargeViewerMedia(rawTarget, TOUCH_MIN_IMAGE_SIDE)) {
      return rawTarget;
    }
    const doc = getDocument();
    if (doc && typeof doc.elementsFromPoint === "function" && touch) {
      let layers = [];
      try {
        layers = doc.elementsFromPoint(touch.clientX, touch.clientY) || [];
      } catch {
        layers = [];
      }
      for (let i = 0; i < layers.length; i++) {
        const el = layers[i];
        if (!el) continue;
        if (isInteractiveTouchNode(el)) return null;
        const elTag = String(el.tagName || "").toUpperCase();
        if (elTag === "CANVAS" && isLargeViewerMedia(el, TOUCH_MIN_CANVAS_SIDE)) return el;
        if (elTag === "IMG" && isLargeViewerMedia(el, TOUCH_MIN_IMAGE_SIDE)) return el;
      }
    }
    return null;
  }

  function scheduleTouchRaf(cb) {
    try {
      if (typeof window.requestAnimationFrame === "function") {
        return window.requestAnimationFrame(cb);
      }
    } catch {
      // Fall through to setTimeout.
    }
    return window.setTimeout(() => cb(Date.now()), 16);
  }

  function cancelTouchRaf(id) {
    if (!id) return;
    try {
      if (typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(id);
        return;
      }
    } catch {
      // Fall through to clearTimeout.
    }
    try {
      window.clearTimeout(id);
    } catch {
      // Ignore clear failures.
    }
  }

  function dispatchWheelStep(target, deltaY, clientX, clientY) {
    if (!target || target.isConnected === false || typeof target.dispatchEvent !== "function") {
      return false;
    }
    const init = {
      deltaY,
      deltaX: 0,
      deltaZ: 0,
      deltaMode: 0,
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
    };
    let ev;
    try {
      const WheelCtor =
        typeof globalThis.WheelEvent === "function"
          ? globalThis.WheelEvent
          : typeof window.WheelEvent === "function"
            ? window.WheelEvent
            : null;
      ev = WheelCtor ? new WheelCtor("wheel", init) : Object.assign(new Event("wheel", init), init);
    } catch {
      ev = { type: "wheel", ...init };
    }
    try {
      target.dispatchEvent(ev);
      // Legacy RIS/DICOM viewers listen to `mousewheel` instead of `wheel`.
      // Only fall back when no `wheel` listener prevented default, so modern
      // viewers never double-scroll.
      if (!ev.defaultPrevented && typeof window.Event === "function") {
        const legacyWheelDelta = deltaY > 0 ? -120 : 120;
        const mw = new window.Event("mousewheel", { bubbles: true, cancelable: true });
        Object.defineProperty(mw, "wheelDelta", { value: legacyWheelDelta });
        Object.defineProperty(mw, "wheelDeltaY", { value: legacyWheelDelta });
        Object.defineProperty(mw, "clientX", { value: clientX });
        Object.defineProperty(mw, "clientY", { value: clientY });
        target.dispatchEvent(mw);
      }
      return true;
    } catch {
      return false;
    }
  }

  function flushPendingWheelSteps() {
    // Direct calls (lift-off, momentum) can run while a step RAF is still
    // queued; cancel it so its id is not orphaned past stopTouchSliceScroll().
    if (touchStepRaf) cancelTouchRaf(touchStepRaf);
    touchStepRaf = 0;
    if (!touchActiveTarget || touchActiveTarget.isConnected === false) {
      touchPendingDeltaY = 0;
      return;
    }
    const stepPx = TOUCH_SLICE_STEP_PX / touchScrollSpeed;
    // A small epsilon keeps a fractional step (14/3 px at 3x) from losing a
    // slice to floating-point rounding.
    const thresholdPx = stepPx - 1e-6;
    let steps = 0;
    // One slice per frame regardless of speed: a multi-slice step (a 3x
    // wheel notch, a swipe) plays out slice by slice across frames instead
    // of landing as one jump in a single tick. Leftover steps are flushed
    // on the next frame by the reschedule below.
    while (
      Math.abs(touchPendingDeltaY) >= thresholdPx &&
      steps < TOUCH_MAX_STEPS_PER_FRAME
    ) {
      const dir = touchPendingDeltaY > 0 ? 1 : -1;
      touchPendingDeltaY -= dir * stepPx;
      if (!dispatchWheelStep(touchActiveTarget, dir * TOUCH_WHEEL_DELTA, touchLastClientX, touchLastClientY)) {
        touchPendingDeltaY = 0;
        return;
      }
      steps += 1;
    }
    if (Math.abs(touchPendingDeltaY) >= thresholdPx && !touchStepRaf) {
      touchStepRaf = scheduleTouchRaf(flushPendingWheelSteps);
    }
  }

  // Finger lift ends scrolling exactly there: no flick momentum, no queued
  // slice tail continuing after the touch is gone.
  function stopTouchSliceScroll() {
    if (touchStepRaf) {
      cancelTouchRaf(touchStepRaf);
      touchStepRaf = 0;
    }
    touchPendingDeltaY = 0;
  }

  function onTouchStart(event) {
    if (!viewerTabsEnabled || !isTouchViewerPage()) return;
    stopTouchSliceScroll();
    if (!event.touches || event.touches.length !== 1) {
      touchDrag = null;
      return;
    }
    const touch = event.touches[0];
    const target = findSliceScrollTarget(event, touch);
    if (!target) {
      touchDrag = null;
      return;
    }
    touchActiveTarget = target;
    touchLastClientX = touch.clientX;
    touchLastClientY = touch.clientY;
    touchDrag = {
      identifier: touch.identifier,
      startX: touch.clientX,
      startY: touch.clientY,
      lastX: touch.clientX,
      lastY: touch.clientY,
      lock: null,
      target,
    };
  }

  function onTouchMove(event) {
    if (!touchDrag || !viewerTabsEnabled) return;
    if (!event.touches || event.touches.length !== 1) {
      touchDrag = null;
      stopTouchSliceScroll();
      return;
    }
    const touch = event.touches[0];
    if (touchDrag.identifier !== undefined && touch.identifier !== touchDrag.identifier) {
      return;
    }
    const totalX = touch.clientX - touchDrag.startX;
    const totalY = touch.clientY - touchDrag.startY;
    if (!touchDrag.lock) {
      if (Math.abs(totalX) < TOUCH_DEADZONE_PX && Math.abs(totalY) < TOUCH_DEADZONE_PX) {
        return;
      }
      touchDrag.lock = Math.abs(totalY) >= Math.abs(totalX) * 0.9 ? "y" : "x";
      if (touchDrag.lock === "y") {
        touchDrag.lastY = touchDrag.startY;
      } else {
        touchDrag.lastX = touchDrag.startX;
      }
    }

    if (event.cancelable) event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();

    // Both axes walk the slice stack: dragging down/right walks forward.
    // (The viewer's wheel direction is inverted relative to the natural
    // content-scroll feel on touch screens, and a horizontal swipe would
    // otherwise do nothing at all — the viewer has no horizontal handler.)
    let delta;
    if (touchDrag.lock === "x") {
      delta = touch.clientX - touchDrag.lastX;
      touchDrag.lastX = touch.clientX;
    } else {
      delta = touch.clientY - touchDrag.lastY;
      touchDrag.lastY = touch.clientY;
    }
    touchLastClientX = touch.clientX;
    touchLastClientY = touch.clientY;
    touchPendingDeltaY += delta;

    if (!touchStepRaf) {
      touchStepRaf = scheduleTouchRaf(flushPendingWheelSteps);
    }
  }

  function onTouchEnd(event) {
    if (!touchDrag) return;
    const drag = touchDrag;
    touchDrag = null;
    if ((drag.lock !== "y" && drag.lock !== "x") || !viewerTabsEnabled) return;
    if (event?.cancelable) event.preventDefault();
    stopTouchSliceScroll();
  }

  function onTouchCancel() {
    touchDrag = null;
    stopTouchSliceScroll();
  }

  // Trackpads and tilt-wheel mice emit a dominant deltaX that the viewer
  // ignores (it only binds vertical mousewheel, sign-only). Map it onto the
  // same slice-step queue as a touch swipe: scrolling right walks forward.
  function onWheel(event) {
    if (!viewerTabsEnabled || event.ctrlKey) return;
    const deltaX = Number(event.deltaX) || 0;
    const deltaY = Number(event.deltaY) || 0;
    if (!deltaX || Math.abs(deltaX) <= Math.abs(deltaY)) return;
    const target = findSliceScrollTarget(event, event);
    if (!target) return;
    if (event.cancelable) event.preventDefault();
    if (typeof event.stopPropagation === "function") event.stopPropagation();
    stopTouchSliceScroll();
    let scale = 1;
    if (event.deltaMode === 1) scale = 16;
    else if (event.deltaMode === 2) scale = 400;
    touchActiveTarget = target;
    touchLastClientX = event.clientX || 0;
    touchLastClientY = event.clientY || 0;
    // Clamp one wheel event to a single notch of travel: a tilt-wheel notch
    // reports ~100px, which at 14px per step (fewer at 2x/3x) would jump
    // dozens of slices in one click. Trackpad deltas are small, pass under
    // the clamp, and still accumulate across events.
    const added = Math.max(
      -TOUCH_SLICE_STEP_PX,
      Math.min(TOUCH_SLICE_STEP_PX, deltaX * scale),
    );
    touchPendingDeltaY += added;
    if (!touchStepRaf) {
      touchStepRaf = scheduleTouchRaf(flushPendingWheelSteps);
    }
  }

  function installTouchSliceScroll() {
    if (touchSliceInstalled) return;
    const doc = getDocument();
    if (!doc || typeof doc.addEventListener !== "function") return;
    if (isTouchCapable()) {
      installTouchStyles();
      installVirtualScrollbars();
      doc.addEventListener("touchstart", onTouchStart, { capture: true, passive: true });
      doc.addEventListener("touchmove", onTouchMove, { capture: true, passive: false });
      doc.addEventListener("touchend", onTouchEnd, { capture: true, passive: false });
      doc.addEventListener("touchcancel", onTouchCancel, { capture: true, passive: true });
    }
    doc.addEventListener("wheel", onWheel, { capture: true, passive: false });
    touchSliceInstalled = true;
  }

  function uninstallTouchSliceScroll() {
    touchDrag = null;
    stopTouchSliceScroll();
    touchActiveTarget = null;
    uninstallVirtualScrollbars();
    if (!touchSliceInstalled) return;
    const doc = getDocument();
    if (doc && typeof doc.removeEventListener === "function") {
      doc.removeEventListener("touchstart", onTouchStart, { capture: true });
      doc.removeEventListener("touchmove", onTouchMove, { capture: true });
      doc.removeEventListener("touchend", onTouchEnd, { capture: true });
      doc.removeEventListener("touchcancel", onTouchCancel, { capture: true });
      doc.removeEventListener("wheel", onWheel, { capture: true });
    }
    removeTouchStyles();
    touchSliceInstalled = false;
  }
})();

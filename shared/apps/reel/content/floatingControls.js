window.Reel = window.Reel || {};

Reel.initUi = function () {
  Reel.container = document.createElement("div");
  Reel.container.id = "tenzaa-aio-container";
  Reel.downloadBtn = Reel.createActionButton(
    "Tải Video (yt-dlp)",
    "M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z",
    "tenzaa-download-btn",
  );
  Reel.mpvBtn = Reel.createActionButton(
    "Xem bằng MPV",
    "M8 5v14l11-7z",
    "tenzaa-mpv-btn",
  );
  // Real click handlers: the mouse path is intercepted in index.js (the
  // buttons are click-through), but a keyboard Enter/Space activates the
  // focused <button> directly.
  Reel.downloadBtn.addEventListener("click", () => Reel.triggerDownload());
  Reel.mpvBtn.addEventListener("click", () => Reel.triggerPlayMpv());
  Reel.svgIcon = Reel.downloadBtn.querySelector("svg");
  Reel.mpvIcon = Reel.mpvBtn.querySelector("svg");
  Reel.container.appendChild(Reel.downloadBtn);
  Reel.container.appendChild(Reel.mpvBtn);
  document.body.appendChild(Reel.container);
};

Reel.createActionButton = function (title, pathData, className) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `tenzaa-action-btn ${className}`;
  button.title = title;
  button.setAttribute("aria-label", title);

  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", pathData);
  svg.appendChild(path);
  button.appendChild(svg);
  return button;
};

Reel.updateBtnPos = function () {
  if (!Reel.activeVideo || Reel.container.style.display === "none") return;
  if (!Reel.activeVideo.isConnected) {
    Reel.hideActions();
    return;
  }

  const rect = Reel.getActionAnchorRect(Reel.activeVideo);
  const containerWidth = Reel.container.offsetWidth || 56;

  let top;
  let left;
  if (globalThis.BrowsezMedia?.calculateAnchorPosition) {
    const pos = globalThis.BrowsezMedia.calculateAnchorPosition(rect, containerWidth, 32, { offsetY: 8 });
    top = pos.top;
    left = pos.left;
  } else {
    top = rect.top + 8 + window.scrollY;
    left = rect.left + rect.width / 2 - containerWidth / 2 + window.scrollX;
  }

  const clamped = Reel.clampActionPosition(top, left);
  Reel.container.style.top = clamped.top + "px";
  Reel.container.style.left = clamped.left + "px";
};

// A full-screen video can have rect.top < 0 (or sit above the viewport), which
// put the buttons off-screen. Keep them inside the visible viewport, with an
// 8px margin, in document coordinates.
Reel.clampActionPosition = function (top, left) {
  const width = Reel.container?.offsetWidth || 56;
  const height = Reel.container?.offsetHeight || 24;
  const margin = 8;
  const scrollX = globalThis.scrollX || 0;
  const scrollY = globalThis.scrollY || 0;
  const viewportWidth = globalThis.innerWidth || 0;
  const viewportHeight = globalThis.innerHeight || 0;

  return {
    top: Math.max(scrollY + margin, Math.min(top, scrollY + viewportHeight - height - margin)),
    left: Math.max(scrollX + margin, Math.min(left, scrollX + viewportWidth - width - margin)),
  };
};

Reel.hideActions = function () {
  Reel.container.style.display = "none";
  Reel.activeVideo = null;
};

Reel.checkHover = function () {
  if (Reel.mouseX < 0 || Reel.mouseY < 0) return;
  if (Reel.updateActionHoverState()) return;

  const found = Reel.findHoveredMediaElement();
  if (found) {
    Reel.activeVideo = found;
    Reel.container.style.display = "flex";
    Reel.updateBtnPos();
  } else {
    Reel.hideActions();
  }
};

Reel.updateActionHoverState = function () {
  const hoveringDownload = Reel.isMouseInside(Reel.downloadBtn);
  const hoveringMpv = Reel.isMouseInside(Reel.mpvBtn);
  Reel.downloadBtn.classList.toggle("tenzaa-hover-download", hoveringDownload);
  Reel.mpvBtn.classList.toggle("tenzaa-hover-mpv", hoveringMpv);
  return hoveringDownload || hoveringMpv;
};

Reel.findHoveredMediaElement = function () {
  if (Reel.platform === "youtube") {
    const thumbnail = Reel.findHoveredYoutubeThumbnail();
    if (thumbnail) return thumbnail;
  }

  for (const video of document.querySelectorAll("video")) {
    if (Reel.isVisibleMediaUnderMouse(video)) return video;
  }
  return null;
};

Reel.findHoveredYoutubeThumbnail = function () {
  const pointTarget = Reel.findYoutubeThumbnailFromPoint();
  if (pointTarget) return pointTarget;

  const selector = [
    "a.ytp-videowall-still",
    "a#thumbnail",
    "a.yt-lockup-view-model-wiz__content-image",
    "ytd-thumbnail",
    "ytm-shorts-lockup-view-model",
    "ytm-shorts-lockup-view-model-v2",
    "ytd-compact-video-renderer",
    "ytd-video-renderer",
    "ytd-playlist-panel-video-renderer",
    "ytd-reel-item-renderer",
    "ytd-rich-item-renderer",
    "ytd-grid-video-renderer",
  ].join(", ");
  // One hit test at the pointer instead of measuring every thumbnail on the
  // page each frame. elementsFromPoint also returns what lies under an
  // inline preview player covering the thumbnail.
  for (const element of document.elementsFromPoint(Reel.mouseX, Reel.mouseY)) {
    const wrapper = element.closest?.(selector);
    if (wrapper && Reel.isContentElementUnderMouse(wrapper)) return wrapper;
  }
  return null;
};

Reel.findYoutubeThumbnailFromPoint = function () {
  const element =
    Reel.lastPointerTarget ||
    document.elementFromPoint(Reel.mouseX, Reel.mouseY);
  if (!element) return null;

  const link = element.closest?.(
    'a[href*="/watch?v="], a[href*="/shorts/"], a.ytp-videowall-still[href]',
  );
  if (!link || !Reel.isYoutubeVideoLink(link)) return null;

  return (
    link.closest(
      "ytd-compact-video-renderer, ytd-video-renderer, ytd-rich-item-renderer, ytd-grid-video-renderer, ytd-reel-item-renderer, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, ytd-playlist-panel-video-renderer, ytd-thumbnail",
    ) || link
  );
};

Reel.isYoutubeVideoLink = function (link) {
  const href = link.getAttribute("href") || "";
  return href.includes("/watch?v=") || href.includes("/shorts/");
};

Reel.getActionAnchorRect = function (element) {
  const anchor = Reel.getYoutubeThumbnailAnchor(element) || element;
  return anchor.getBoundingClientRect();
};

Reel.getYoutubeThumbnailAnchor = function (element) {
  if (Reel.platform !== "youtube" || !element?.isConnected) return null;
  if (globalThis.BrowsezMedia?.getYoutubeThumbnailAnchor) {
    const anchor = globalThis.BrowsezMedia.getYoutubeThumbnailAnchor(element);
    if (anchor) return anchor;
  }
  if (element.matches?.("a.ytp-videowall-still, a#thumbnail, ytd-thumbnail"))
    return element;

  return (
    element.querySelector?.(
      'a#thumbnail, ytd-thumbnail, a.ytp-videowall-still, a[href*="/watch?v="] img, a[href*="/shorts/"] img',
    ) || null
  );
};

Reel.isContentElementUnderMouse = function (element) {
  const rect = element.getBoundingClientRect();
  if (!Reel.isMouseInsideRect(rect)) return false;
  return globalThis.BrowsezFoundation?.hasVisibleSize
    ? globalThis.BrowsezFoundation.hasVisibleSize(element, 50, 40)
    : rect.width > 50 && rect.height > 40;
};

Reel.isVisibleMediaUnderMouse = function (element) {
  const rect = element.getBoundingClientRect();
  if (!Reel.isMouseInsideRect(rect)) return false;
  return globalThis.BrowsezFoundation?.hasVisibleSize
    ? globalThis.BrowsezFoundation.hasVisibleSize(element, 50, 50)
    : rect.width > 50 && rect.height > 50;
};

Reel.isMouseInside = function (element) {
  return (
    Reel.container.style.display === "flex" &&
    Reel.isMouseInsideRect(element.getBoundingClientRect())
  );
};

Reel.isMouseInsideRect = function (rect) {
  if (globalThis.BrowsezMedia?.isPointInsideRect) {
    return globalThis.BrowsezMedia.isPointInsideRect(Reel.mouseX, Reel.mouseY, rect);
  }
  return (
    Reel.mouseX >= rect.left &&
    Reel.mouseX <= rect.right &&
    Reel.mouseY >= rect.top &&
    Reel.mouseY <= rect.bottom
  );
};

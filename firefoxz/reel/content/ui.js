window.Reel = window.Reel || {};

Reel.activeVideo = null;
Reel.mouseX = -100;
Reel.mouseY = -100;
Reel.lastPointerTarget = null;
Reel.container = null;
Reel.downloadBtn = null;
Reel.mpvBtn = null;
Reel.svgIcon = null;
Reel.mpvIcon = null;

Reel.showToast = function (message, type = "info", duration = 4000) {
  if (globalThis.BrowsezToast?.showToast) {
    return globalThis.BrowsezToast.showToast(message, {
      type,
      duration,
      mode: "corner",
      position: "bottom-right"
    });
  }
};

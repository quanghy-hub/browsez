window.Reel = window.Reel || {};

(function () {
  "use strict";

  if (window.__reelContentInitialized) return;
  window.__reelContentInitialized = true;

  // Initialize UI elements and style injection
  Reel.initUi();

  let rafId = null;
  function scheduleCheckHover() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      Reel.checkHover();
    });
  }

  // Page scripts can synthesize mouse/pointer events; only real user input
  // may move the hover target or press the Reel buttons.
  function trackPointer(e) {
    if (!e.isTrusted) return;
    Reel.mouseX = e.clientX;
    Reel.mouseY = e.clientY;
    Reel.lastPointerTarget = e.target;
    scheduleCheckHover();
  }

  window.addEventListener("mousemove", trackPointer, {
    passive: true,
    capture: true,
  });
  window.addEventListener("pointermove", trackPointer, {
    passive: true,
    capture: true,
  });
  window.addEventListener("mouseover", trackPointer, {
    passive: true,
    capture: true,
  });

  function rectContains(rect, clientX, clientY) {
    return (
      rect &&
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    );
  }

  function isOverButtons(clientX, clientY) {
    if (!Reel.container || Reel.container.style?.display !== "flex") return null;

    if (Reel.downloadBtn?.getBoundingClientRect) {
      const downloadRect = Reel.downloadBtn.getBoundingClientRect();
      if (rectContains(downloadRect, clientX, clientY)) return "download";
    }
    if (Reel.mpvBtn?.getBoundingClientRect) {
      const mpvRect = Reel.mpvBtn.getBoundingClientRect();
      if (rectContains(mpvRect, clientX, clientY)) return "mpv";
    }
    return null;
  }

  const lastTriggerByButton = { download: 0, mpv: 0 };
  function triggerAction(buttonType) {
    const now = Date.now();
    if (now - (lastTriggerByButton[buttonType] || 0) < 300) return;
    lastTriggerByButton[buttonType] = now;
    if (buttonType === "download") {
      Reel.triggerDownload();
    } else if (buttonType === "mpv") {
      Reel.triggerPlayMpv();
    }
  }

  // Intercept all interactive mouse and pointer events to prevent "click-through" (penetration) on YouTube/etc.
  // The action fires on pointerup/mouseup/click while still over the button,
  // so dragging off the button after pressing cancels it.
  const interceptEvents = [
    "mousedown",
    "mouseup",
    "click",
    "pointerdown",
    "pointerup",
  ];
  const triggerEvents = new Set(["pointerup", "mouseup", "click"]);
  interceptEvents.forEach((eventType) => {
    window.addEventListener(
      eventType,
      (e) => {
        if (!e.isTrusted) return;
        const buttonType = isOverButtons(e.clientX, e.clientY);
        if (buttonType) {
          e.preventDefault();
          e.stopPropagation();

          if (triggerEvents.has(eventType)) {
            triggerAction(buttonType);
          }
        }
      },
      true,
    );
  });

  window.addEventListener(
    "scroll",
    () => {
      if (Reel.activeVideo && Reel.container?.style?.display === "flex") {
        Reel.updateBtnPos();
      }
    },
    { passive: true, capture: true },
  );

  window.addEventListener(
    "resize",
    () => {
      if (Reel.activeVideo && Reel.container?.style?.display === "flex") {
        Reel.updateBtnPos();
      }
    },
    { passive: true },
  );
})();

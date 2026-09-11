(function () {
  "use strict";

  // Initialize UI elements and style injection
  Reel.initUi();

  let rafId = null;
  function scheduleCheckHover() {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = null;
      Reel.checkHover();
    });
  }

  function trackPointer(e) {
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

  function isOverButtons(clientX, clientY) {
    if (Reel.container && Reel.container.style.display === "flex") {
      const downloadRect = Reel.downloadBtn.getBoundingClientRect();
      const mpvRect = Reel.mpvBtn.getBoundingClientRect();

      if (
        clientX >= downloadRect.left &&
        clientX <= downloadRect.right &&
        clientY >= downloadRect.top &&
        clientY <= downloadRect.bottom
      ) {
        return "download";
      }
      if (
        clientX >= mpvRect.left &&
        clientX <= mpvRect.right &&
        clientY >= mpvRect.top &&
        clientY <= mpvRect.bottom
      ) {
        return "mpv";
      }
    }
    return null;
  }

  let lastTriggerTime = 0;
  function triggerAction(buttonType) {
    const now = Date.now();
    if (now - lastTriggerTime < 150) return; // Prevent double triggering
    lastTriggerTime = now;
    if (buttonType === "download") {
      Reel.triggerDownload();
    } else if (buttonType === "mpv") {
      Reel.triggerPlayMpv();
    }
  }

  // Intercept all interactive mouse and pointer events to prevent "click-through" (penetration) on YouTube/etc.
  const interceptEvents = [
    "mousedown",
    "mouseup",
    "click",
    "pointerdown",
    "pointerup",
  ];
  interceptEvents.forEach((eventType) => {
    window.addEventListener(
      eventType,
      (e) => {
        const buttonType = isOverButtons(e.clientX, e.clientY);
        if (buttonType) {
          e.preventDefault();
          e.stopPropagation();

          if (eventType === "mousedown" || eventType === "pointerdown") {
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
      if (Reel.activeVideo && Reel.container.style.display === "flex") {
        Reel.updateBtnPos();
      }
    },
    { passive: true, capture: true },
  );

  window.addEventListener(
    "resize",
    () => {
      if (Reel.activeVideo && Reel.container.style.display === "flex") {
        Reel.updateBtnPos();
      }
    },
    { passive: true },
  );
})();

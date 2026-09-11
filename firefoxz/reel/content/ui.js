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
  let container = document.getElementById("tenzaa-toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "tenzaa-toast-container";
    document.body.appendChild(container);
  }

  const toast = document.createElement("div");
  toast.className = `tenzaa-toast tenzaa-toast-${type}`;

  const msgEl = document.createElement("div");
  msgEl.className = "tenzaa-toast-message";
  msgEl.textContent = message;
  toast.appendChild(msgEl);

  const closeBtn = document.createElement("span");
  closeBtn.className = "tenzaa-toast-close";
  closeBtn.textContent = "✕";
  closeBtn.onclick = () => dismiss();
  toast.appendChild(closeBtn);

  container.appendChild(toast);

  let timer = null;
  function dismiss() {
    if (timer) clearTimeout(timer);
    toast.classList.add("tenzaa-toast-exit");
    setTimeout(() => toast.remove(), 200);
  }

  if (duration > 0) {
    timer = setTimeout(dismiss, duration);
  }
};

(function () {
  if (window.__sessionSwitcherContentLoaded) {
    return;
  }
  window.__sessionSwitcherContentLoaded = true;

  const AUDIO_CONTENT_TARGET = "audio-content";
  const trackedMedia = new WeakSet();
  const changingMedia = new WeakSet();

  let contentVolume = 100;

  chrome.runtime.onMessage.addListener((message, sender) => {
    const runtimeId = chrome.runtime?.id;
    if (runtimeId && (sender?.id !== runtimeId || sender?.tab)) {
      return false;
    }
    if (
      message?.target !== AUDIO_CONTENT_TARGET ||
      message.type !== "audio.apply"
    ) {
      return false;
    }
    applyContentAudioState(message.state);
    return false;
  });

  initializeContentAudio();

  async function initializeContentAudio() {
    observeMediaElements();
    try {
      const response = await chrome.runtime.sendMessage({
        type: "getPageAudioState",
      });
      if (response?.ok) {
        applyContentAudioState(response.data);
      }
    } catch {
      // The extension can be reloaded while this page is still open.
    }
  }

  function applyContentAudioState(state) {
    contentVolume = normalizeContentVolume(state?.contentVolume);
    scanMediaElements(document);
  }

  function observeMediaElements() {
    scanMediaElements(document);
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach(scanMediaElements);
      });
    });
    observer.observe(document, { childList: true, subtree: true });
  }

  function scanMediaElements(root) {
    if (!root) {
      return;
    }
    if (root.matches?.("audio, video")) {
      trackMediaElement(root);
    }
    root.querySelectorAll?.("audio, video").forEach(trackMediaElement);
  }

  function trackMediaElement(media) {
    if (!trackedMedia.has(media)) {
      trackedMedia.add(media);
      media.addEventListener("volumechange", () => enforceMediaVolume(media));
      media.addEventListener("loadedmetadata", () => enforceMediaVolume(media));
    }
    enforceMediaVolume(media);
  }

  function enforceMediaVolume(media) {
    if (changingMedia.has(media)) {
      return;
    }
    const target = contentVolume / 100;
    if (Math.abs(media.volume - target) < 0.001) {
      return;
    }
    changingMedia.add(media);
    try {
      media.volume = target;
    } finally {
      changingMedia.delete(media);
    }
  }

  function normalizeContentVolume(value) {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) {
      return 100;
    }
    return Math.min(100, Math.max(0, numeric));
  }
})();

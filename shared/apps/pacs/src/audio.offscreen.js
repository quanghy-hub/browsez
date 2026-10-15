const audioProcessors = new Map();

// Keep the offscreen document around briefly after the last processor is
// released so slider tweaks around 100% do not thrash document creation,
// then close it so no hidden document lingers for the browser session.
const AUDIO_IDLE_CLOSE_MS = 60000;
const idleCloser = globalThis.BrowsezOffscreen?.createIdleCloser
  ? globalThis.BrowsezOffscreen.createIdleCloser({
      onIdleClose: async () => {
        try {
          await chrome.offscreen.closeDocument();
        } catch {}
      },
      timeoutMs: AUDIO_IDLE_CLOSE_MS,
      hasActiveWork: () => audioProcessors.size > 0
    })
  : null;

let idleCloseTimer = null;

function scheduleIdleClose() {
  if (idleCloser) {
    idleCloser.schedule();
    return;
  }
  if (audioProcessors.size > 0 || typeof setTimeout !== "function") {
    return;
  }
  clearTimeout(idleCloseTimer);
  idleCloseTimer = setTimeout(async () => {
    idleCloseTimer = null;
    if (audioProcessors.size > 0) {
      return;
    }
    try {
      await chrome.offscreen.closeDocument();
    } catch {
      // Already closed or closing; nothing to do.
    }
  }, AUDIO_IDLE_CLOSE_MS);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.target !== AUDIO_OFFSCREEN_TARGET) {
    return false;
  }

  handleAudioMessage(message)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) =>
      sendResponse({ ok: false, error: error.message || String(error) }),
    );
  return true;
});

async function handleAudioMessage(message) {
  switch (message.type) {
    case "audio.ensure":
      return ensureAudioProcessor(
        message.tabId,
        message.streamId,
        message.volume,
      );
    case "audio.set":
      return setAudioProcessorVolume(message.tabId, message.volume);
    case "audio.stop":
      return stopAudioProcessor(message.tabId);
    default:
      throw new Error("Unknown audio processor command.");
  }
}

async function ensureAudioProcessor(tabId, streamId, volume) {
  const existing = audioProcessors.get(tabId);
  if (existing) {
    setGain(existing.gain, volume, existing.context);
    return { active: true, reused: true };
  }
  if (idleCloser) {
    idleCloser.cancel();
  } else if (typeof clearTimeout === "function") {
    clearTimeout(idleCloseTimer);
  }
  idleCloseTimer = null;

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    },
    video: false,
  });
  const context = new AudioContext();
  const source = context.createMediaStreamSource(stream);
  const gain = context.createGain();
  setGain(gain, volume, context);
  source.connect(gain).connect(context.destination);
  await context.resume();

  const processor = { context, gain, source, stream };
  audioProcessors.set(tabId, processor);
  stream.getTracks().forEach((track) => {
    track.addEventListener("ended", () => disposeAudioProcessor(tabId, false), {
      once: true,
    });
  });
  return { active: true, reused: false };
}

function setAudioProcessorVolume(tabId, volume) {
  const processor = audioProcessors.get(tabId);
  if (!processor) {
    return { active: false };
  }
  setGain(processor.gain, volume, processor.context);
  return { active: true };
}

async function stopAudioProcessor(tabId) {
  const active = audioProcessors.has(tabId);
  await disposeAudioProcessor(tabId, true);
  return { active: false, stopped: active };
}

async function disposeAudioProcessor(tabId, stopTracks) {
  const processor = audioProcessors.get(tabId);
  if (!processor) {
    return;
  }
  audioProcessors.delete(tabId);
  if (stopTracks) {
    processor.stream.getTracks().forEach((track) => track.stop());
  }
  processor.source.disconnect();
  processor.gain.disconnect();
  await processor.context.close();
  scheduleIdleClose();
}

function setGain(gainNode, volume, context) {
  const target = Number(volume) / 100;
  const now = context.currentTime;
  gainNode.gain.cancelScheduledValues(now);
  gainNode.gain.setTargetAtTime(target, now, 0.015);
}

const audioProcessors = new Map();
const audioEnsuring = new Map();
const AUDIO_MIN_VOLUME = 0;
const AUDIO_MAX_VOLUME = 400;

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
  const runtimeId = chrome.runtime?.id;
  if (!runtimeId || !sender || sender.id !== runtimeId || sender.tab) {
    sendResponse({ ok: false, error: "Unauthorized sender." });
    return false;
  }

  handleAudioMessage(message)
    .then((data) => sendResponse({ ok: true, data }))
    .catch((error) => {
      console.error("Audio offscreen error:", error);
      sendResponse({ ok: false, error: "Audio processor command failed." });
    });
  return true;
});

function assertValidTabId(tabId) {
  if (!Number.isInteger(tabId) || tabId < 0) {
    throw new Error("Invalid tabId.");
  }
  return tabId;
}

function normalizeAudioVolume(volume) {
  const numeric = Number(volume);
  if (!Number.isFinite(numeric)) {
    throw new Error("Invalid audio volume.");
  }
  return Math.min(AUDIO_MAX_VOLUME, Math.max(AUDIO_MIN_VOLUME, numeric));
}

async function handleAudioMessage(message) {
  switch (message.type) {
    case "audio.ensure":
      return ensureAudioProcessor(
        assertValidTabId(message.tabId),
        message.streamId,
        normalizeAudioVolume(message.volume),
      );
    case "audio.set":
      return setAudioProcessorVolume(
        assertValidTabId(message.tabId),
        normalizeAudioVolume(message.volume),
      );
    case "audio.stop":
      return stopAudioProcessor(assertValidTabId(message.tabId));
    default:
      throw new Error("Unknown audio processor command.");
  }
}

async function ensureAudioProcessor(tabId, streamId, volume) {
  if (typeof streamId !== "string" || !streamId.trim()) {
    throw new Error("Invalid streamId.");
  }
  const existing = audioProcessors.get(tabId);
  if (existing) {
    setGain(existing.gain, volume, existing.context);
    return { active: true, reused: true };
  }
  const inFlight = audioEnsuring.get(tabId);
  if (inFlight) {
    await inFlight;
    const settled = audioProcessors.get(tabId);
    if (settled) {
      setGain(settled.gain, volume, settled.context);
      return { active: true, reused: true };
    }
  }
  if (idleCloser) {
    idleCloser.cancel();
  } else if (typeof clearTimeout === "function") {
    clearTimeout(idleCloseTimer);
  }
  idleCloseTimer = null;

  const task = (async () => {
    let stream = null;
    let context = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: "tab",
            chromeMediaSourceId: streamId,
          },
        },
        video: false,
      });
      context = new AudioContext();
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
    } catch (error) {
      try {
        stream?.getTracks?.().forEach((track) => track.stop());
      } catch {}
      try {
        await context?.close?.();
      } catch {}
      if (audioProcessors.size === 0) {
        scheduleIdleClose();
      }
      throw error;
    }
  })();

  audioEnsuring.set(tabId, task);
  try {
    return await task;
  } finally {
    if (audioEnsuring.get(tabId) === task) {
      audioEnsuring.delete(tabId);
    }
  }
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
  const clamped = normalizeAudioVolume(volume);
  const target = clamped / 100;
  const now = context.currentTime;
  gainNode.gain.cancelScheduledValues(now);
  gainNode.gain.setTargetAtTime(target, now, 0.015);
}

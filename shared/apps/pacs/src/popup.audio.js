const audioVolumePanel = document.getElementById("audioVolumePanel");
const audioVolumeHost = document.getElementById("audioVolumeHost");
const audioVolumeStatus = document.getElementById("audioVolumeStatus");

const audioControls = {
  tab: createAudioControl("tab", "Current tab"),
  domain: createAudioControl("domain", "Domain"),
};

let audioVolumeState = null;
let audioUpdateRunning = false;
const pendingAudioUpdates = new Map();

function createAudioControl(scope, label) {
  return {
    scope,
    label,
    slider: document.getElementById(`${scope}Volume`),
    output: document.getElementById(`${scope}VolumeValue`),
    resetButton: document.getElementById(`reset${capitalize(scope)}Volume`),
    muteButton: document.getElementById(`mute${capitalize(scope)}Volume`),
    previousVolume: 100,
    debounceTimer: null,
  };
}

function bindAudioVolumeEvents() {
  Object.values(audioControls).forEach((control) => {
    control.slider.addEventListener("input", () => {
      updateAudioControlDisplay(control);
      rememberAudibleVolume(control);
      // Debounce drags: display updates instantly, but a storage write +
      // message round-trip per input event flooded the background. The
      // trailing edge (or `change`, below) sends the settled value.
      if (control.debounceTimer) clearTimeout(control.debounceTimer);
      control.debounceTimer = setTimeout(() => {
        control.debounceTimer = null;
        queueAudioVolumeUpdate(control.scope, control.slider.value);
      }, 120);
    });
    control.slider.addEventListener("change", () => {
      if (control.debounceTimer) {
        clearTimeout(control.debounceTimer);
        control.debounceTimer = null;
      }
      queueAudioVolumeUpdate(control.scope, control.slider.value);
    });
    control.resetButton.addEventListener("click", () =>
      setAudioControlVolume(control, 100),
    );
    control.muteButton.addEventListener("click", () =>
      toggleAudioMute(control),
    );
  });
}

async function refreshAudioVolume() {
  setAudioVolumeBusy(true, "Activating audio controls...");
  try {
    audioVolumeState = await send("getAudioVolumeState");
    renderAudioVolume();
  } catch (error) {
    renderAudioVolumeError(error.message);
  }
}

function renderAudioVolume(preservedScopes = new Set()) {
  const state = audioVolumeState;
  audioVolumePanel.classList.toggle("unsupported", !state?.supported);
  audioVolumeHost.textContent = state?.host || "This page is not supported";

  syncAudioControl(audioControls.tab, state?.tabVolume ?? 100, preservedScopes);
  syncAudioControl(
    audioControls.domain,
    state?.domainVolume ?? 100,
    preservedScopes,
  );

  const enabled = Boolean(state?.supported);
  setAudioVolumeDisabled(!enabled);
  if (!enabled || state.error) {
    audioVolumeStatus.textContent =
      state?.error || "Audio controls are unavailable on this page.";
    audioVolumeStatus.className = "audio-volume-status error";
  } else if (state.hasTabOverride) {
    audioVolumeStatus.textContent = `Effective ${state.effectiveVolume}% = domain ${state.domainVolume}% × tab ${state.tabVolume}%.`;
    audioVolumeStatus.className = "muted audio-volume-status";
  } else {
    audioVolumeStatus.textContent =
      "Domain volume applies automatically. Tab adjustment is 100%.";
    audioVolumeStatus.className = "muted audio-volume-status";
  }
}

function syncAudioControl(control, volume, preservedScopes) {
  if (!preservedScopes.has(control.scope)) {
    control.slider.value = String(volume);
  }
  updateAudioControlDisplay(control);
  rememberAudibleVolume(control);
}

function updateAudioControlDisplay(control) {
  const volume = Number(control.slider.value);
  control.output.value = formatAudioVolume(volume);
  control.slider.style.setProperty("--volume-progress", `${volume / 2}%`);
  control.muteButton.classList.toggle("active", volume === 0);
  control.muteButton.title =
    volume === 0
      ? `Restore ${control.label.toLowerCase()} volume`
      : `Mute ${control.label.toLowerCase()}`;
  control.muteButton.setAttribute("aria-label", control.muteButton.title);
}

function rememberAudibleVolume(control) {
  const volume = Number(control.slider.value);
  if (volume > 0) {
    control.previousVolume = volume;
  }
}

function setAudioControlVolume(control, volume) {
  control.slider.value = String(volume);
  updateAudioControlDisplay(control);
  rememberAudibleVolume(control);
  queueAudioVolumeUpdate(control.scope, volume);
}

function toggleAudioMute(control) {
  const currentVolume = Number(control.slider.value);
  if (currentVolume > 0) {
    control.previousVolume = currentVolume;
    setAudioControlVolume(control, 0);
    return;
  }
  setAudioControlVolume(control, control.previousVolume || 100);
}

function queueAudioVolumeUpdate(scope, volume) {
  pendingAudioUpdates.set(scope, Number(volume));
  processAudioVolumeUpdates();
}

async function processAudioVolumeUpdates() {
  if (audioUpdateRunning) {
    return;
  }
  audioUpdateRunning = true;
  while (pendingAudioUpdates.size > 0) {
    const [scope, volume] = pendingAudioUpdates.entries().next().value;
    pendingAudioUpdates.delete(scope);
    try {
      const type = scope === "tab" ? "setTabVolume" : "setDomainVolume";
      audioVolumeState = await send(type, { volume });
      renderAudioVolume(new Set(pendingAudioUpdates.keys()));
    } catch (error) {
      renderAudioVolumeError(error.message);
    }
  }
  audioUpdateRunning = false;
}

function setAudioVolumeBusy(isBusy, message = "") {
  setAudioVolumeDisabled(isBusy);
  if (message) {
    audioVolumeStatus.textContent = message;
    audioVolumeStatus.className = "muted audio-volume-status";
  }
}

function setAudioVolumeDisabled(isDisabled) {
  Object.values(audioControls).forEach((control) => {
    control.slider.disabled = isDisabled;
    control.resetButton.disabled = isDisabled;
    control.muteButton.disabled = isDisabled;
  });
}

function renderAudioVolumeError(message) {
  // Mirror renderAudioVolume's enabled contract: controls are usable only
  // when the last known state says the page is supported. A failed initial
  // load (no state yet) or an unsupported page keeps them disabled instead
  // of blanket re-enabling every control.
  setAudioVolumeDisabled(!audioVolumeState?.supported);
  audioVolumeStatus.textContent = message || "Audio controls are unavailable.";
  audioVolumeStatus.className = "audio-volume-status error";
}

function formatAudioVolume(value) {
  return `${Math.round(Number(value) || 0)}%`;
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

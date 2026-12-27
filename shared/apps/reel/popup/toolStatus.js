import { sendToBackground } from "./utils.js";
import { TOOL_LABELS } from "./toolConfig.js";

let toolStatus = null;
let toolStatusPromise = null;
let toolStatusGeneration = 0;

function formatToolStatus(tool) {
  const label = TOOL_LABELS[tool] || tool;
  const data = toolStatus?.tools?.[tool];
  if (!data) return "";
  if (!data.available) {
    return `${label} is not ready: ${data.error || "CLI not found"}`;
  }
  return `${label} is ready${data.version ? ` (${data.version})` : ""}.`;
}

export function availableToolLabels() {
  const tools = toolStatus?.tools || {};
  return Object.entries(tools)
    .filter(([, data]) => data?.available)
    .map(([tool]) => TOOL_LABELS[tool] || tool);
}

export function getToolStatusMap() {
  return toolStatus?.tools || null;
}

export async function refreshToolStatus(tool, note, setStatus, force = false) {
  if (!toolStatus) setStatus(note || "Checking CLI...");
  const data = await ensureToolStatus(force);
  if (data?.status === "error") {
    setStatus(`Native Host error: ${data.message || "could not check CLI"}`);
    return false;
  }

  // N_m3u8DL-RE is optional and falls back to yt-dlp when missing.
  const toolData = data?.tools?.[tool];
  if (tool === "n-m3u8dl-re" && !toolData?.available && data?.tools?.ytdlp?.available) {
    setStatus(["N_m3u8DL-RE not installed; using yt-dlp fallback.", note].filter(Boolean).join(" "));
    return true;
  }

  const toolMessage = formatToolStatus(tool);
  setStatus([toolMessage, note].filter(Boolean).join(" "));
  return toolData?.available === true;
}

export async function verifyTool(tool, note, setStatus, force = true) {
  const ready = await refreshToolStatus(tool, note, setStatus, force);
  if (!ready) {
    const label = TOOL_LABELS[tool] || tool;
    setStatus(formatToolStatus(tool) || `Could not check ${label}.`);
  }
  return ready;
}

async function ensureToolStatus(force = false) {
  if (!force && toolStatus && toolStatus.status !== "error") return toolStatus;
  if (!force && toolStatusPromise) return toolStatusPromise;

  // A forced refresh supersedes any in-flight call: the generation token
  // stops the older response from overwriting the newer one, and the
  // finally below only clears the promise slot if it is still ours.
  const generation = ++toolStatusGeneration;
  const promise = (async () => {
    try {
      const response = await sendToBackground({ action: "check_tools" });
      if (generation !== toolStatusGeneration) {
        // Superseded by a newer forced call; hand back its result instead.
        return toolStatusPromise && toolStatusPromise !== promise
          ? toolStatusPromise
          : toolStatus || { status: "error", message: "superseded", tools: {} };
      }
      if (!response || !response.success) {
        // Do not permanently cache errors: the next call must retry.
        toolStatus = null;
        return {
          status: "error",
          message: response?.error || "No response from Native Host",
          tools: {},
        };
      }
      const data = response.data || {
        status: "error",
        message: "Native Host returned no data",
        tools: {},
      };
      if (data.status === "error") {
        toolStatus = null;
        return data;
      }
      toolStatus = data;
      return toolStatus;
    } catch (error) {
      if (generation !== toolStatusGeneration) {
        return toolStatusPromise && toolStatusPromise !== promise
          ? toolStatusPromise
          : toolStatus || { status: "error", message: error?.message || "check failed", tools: {} };
      }
      toolStatus = null;
      return {
        status: "error",
        message: error?.message || "No response from Native Host",
        tools: {},
      };
    } finally {
      if (generation === toolStatusGeneration) toolStatusPromise = null;
    }
  })();
  toolStatusPromise = promise;
  return promise;
}

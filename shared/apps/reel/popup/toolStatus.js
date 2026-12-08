import { sendToBackground } from "./utils.js";
import { TOOL_LABELS } from "./toolConfig.js";

let toolStatus = null;
let toolStatusPromise = null;

export function formatToolStatus(tool) {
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

export async function refreshToolStatus(tool, note, setStatus, force = false) {
  if (!toolStatus) setStatus(note || "Checking CLI...");
  const data = await ensureToolStatus(force);
  if (data.status === "error") {
    setStatus(`Native Host error: ${data.message || "could not check CLI"}`);
    return false;
  }

  const toolMessage = formatToolStatus(tool);
  setStatus([toolMessage, note].filter(Boolean).join(" "));
  return toolStatus?.tools?.[tool]?.available === true;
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
  if (!force && toolStatus) return toolStatus;
  if (!force && toolStatusPromise) return toolStatusPromise;

  toolStatusPromise = sendToBackground({ action: "check_tools" }).then(
    (response) => {
      toolStatusPromise = null;
      if (!response || !response.success) {
        toolStatus = {
          status: "error",
          message: response?.error || "No response from Native Host",
          tools: {},
        };
        return toolStatus;
      }

      toolStatus = response.data || {
        status: "error",
        message: "Native Host returned no data",
        tools: {},
      };
      return toolStatus;
    },
  );

  return toolStatusPromise;
}

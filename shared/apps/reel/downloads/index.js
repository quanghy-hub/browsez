import { TOOL_LABELS } from "../popup/toolConfig.js";
import { sendToBackground } from "../popup/utils.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const SWITCHABLE_ENGINES = [
  "ytdlp",
  "gallery-dl",
  "cyberdrop-dl",
  "gopeed",
  "n-m3u8dl-re",
];

const ICONS = {
  video: [
    ["rect", { x: 3, y: 5, width: 18, height: 14, rx: 2.5 }],
    ["path", { d: "m10 9.5 5 2.5-5 2.5v-5Z" }],
  ],
  gallery: [
    ["rect", { x: 3, y: 4, width: 18, height: 16, rx: 2.5 }],
    ["circle", { cx: 9, cy: 10, r: 1.5 }],
    ["path", { d: "m21 16-5-5-6 6-2-2-5 5" }],
  ],
  archive: [
    ["path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" }],
    ["path", { d: "M12 11v5" }],
    ["path", { d: "m9.5 13.5 2.5 2.5 2.5-2.5" }],
  ],
  file: [
    ["path", { d: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" }],
    ["path", { d: "M14 3v5h5" }],
    ["path", { d: "M12 12v5" }],
    ["path", { d: "m9.5 14.5 2.5 2.5 2.5-2.5" }],
  ],
  pause: [
    ["rect", { x: 6.5, y: 5.5, width: 3.5, height: 13, rx: 1, fill: "currentColor", stroke: "none" }],
    ["rect", { x: 14, y: 5.5, width: 3.5, height: 13, rx: 1, fill: "currentColor", stroke: "none" }],
  ],
  resume: [["path", { d: "m8 5.5 11 6.5-11 6.5V5.5Z", fill: "currentColor", stroke: "none" }]],
  retry: [
    ["path", { d: "M20 11a8 8 0 1 0 2 5.3" }],
    ["path", { d: "M20 4v7h-7" }],
  ],
  log: [
    ["polyline", { points: "4 17 10 11 4 5" }],
    ["line", { x1: 12, y1: 19, x2: 20, y2: 19 }],
  ],
  switchEngine: [
    ["path", { d: "m16 3 4 4-4 4" }],
    ["path", { d: "M20 7H4" }],
    ["path", { d: "m8 21-4-4 4-4" }],
    ["path", { d: "M4 17h16" }],
  ],
  folder: [
    ["path", { d: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z" }],
  ],
  trash: [
    ["path", { d: "M18 6 6 18" }],
    ["path", { d: "m6 6 12 12" }],
  ],
};

const summaryText = document.getElementById("summaryText");
const errorBanner = document.getElementById("errorBanner");
const emptyState = document.getElementById("emptyState");
const emptyTitle = document.getElementById("emptyTitle");
const emptyBody = document.getElementById("emptyBody");
const jobList = document.getElementById("jobList");
const openFolderBtn = document.getElementById("openFolderBtn");
const clearFinishedBtn = document.getElementById("clearFinishedBtn");
const filterTabs = Array.from(document.querySelectorAll(".dl-tab"));
const countBadges = {
  all: document.querySelector('[data-count="all"]'),
  active: document.querySelector('[data-count="active"]'),
  done: document.querySelector('[data-count="done"]'),
  failed: document.querySelector('[data-count="failed"]'),
};

const expandedLogs = new Set();
const expandedSwitchers = new Set();
const VALID_JOB_STATUSES = new Set(["running", "queued", "paused", "stopped", "done", "failed"]);
let availableTools = null;
let activeFilter = "all";
let lastJobs = [];
let pollTimer = null;
let stopped = false;
let refreshSequence = 0;
let pollFailureCount = 0;

function safeStatus(job) {
  return VALID_JOB_STATUSES.has(job?.status) ? job.status : "failed";
}

function responseErrorMessage(response, fallback) {
  if (!response || !response.success) return response?.error || fallback;
  if (response.data?.status === "error") return response.data.message || fallback;
  return "";
}

async function sendJobAction(message, fallback) {
  try {
    const response = await sendToBackground(message);
    const error = responseErrorMessage(response, fallback);
    if (error) {
      showError(error);
      return false;
    }
    return true;
  } catch (error) {
    showError(error?.message || fallback);
    return false;
  }
}
// job_id -> { row, signature }: rows are updated in place, never rebuilt wholesale.
const renderedRows = new Map();

function svgIcon(name) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  for (const [tag, attrs] of ICONS[name] || ICONS.file) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
    svg.appendChild(node);
  }
  return svg;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function engineLabel(engine) {
  return TOOL_LABELS[engine] || engine || "unknown";
}

function engineIconName(engine) {
  if (engine === "gallery-dl") return "gallery";
  if (engine === "cyberdrop-dl") return "archive";
  if (engine === "gopeed") return "file";
  return "video";
}

function isJobActive(job) {
  return job.status === "running" || job.status === "queued";
}

function isJobPaused(job) {
  return job.status === "paused" || job.status === "stopped";
}

function humanTitle(job) {
  if (job.title && job.title.trim()) return job.title.trim();
  const raw = String(job.url || "").trim();
  if (!raw) return job.job_id;
  if (/^magnet:/i.test(raw)) {
    const dn = new URLSearchParams(raw.slice(8)).get("dn");
    return dn ? dn : "Magnet torrent";
  }
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^www\./, "");
    if (host === "youtube.com" || host === "m.youtube.com") {
      const id = parsed.searchParams.get("v");
      if (id) return `YouTube · ${id}`;
      const parts = parsed.pathname.split("/").filter(Boolean);
      if (parts[0] === "shorts" && parts[1]) return `YouTube Short · ${parts[1]}`;
    }
    if (host === "youtu.be") {
      const id = parsed.pathname.replace(/^\//, "");
      if (id) return `YouTube · ${id}`;
    }
    const base = parsed.pathname.split("/").filter(Boolean).pop();
    if (base && base !== "watch") return `${host} · ${decodeURIComponent(base)}`;
    return host;
  } catch {
    return raw;
  }
}

function formatRelativeTime(timestampSeconds) {
  if (!timestampSeconds) return "";
  const delta = Math.max(0, Math.floor(Date.now() / 1000 - timestampSeconds));
  if (delta < 10) return "vừa xong";
  if (delta < 60) return `${delta} giây trước`;
  if (delta < 3600) return `${Math.floor(delta / 60)} phút trước`;
  if (delta < 86400) return `${Math.floor(delta / 3600)} giờ trước`;
  return `${Math.floor(delta / 86400)} ngày trước`;
}

function showError(message) {
  errorBanner.hidden = !message;
  errorBanner.textContent = message || "";
}

function iconButton(iconName, label, handler, extraClass = "", attributes = {}) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.dataset.variant = "icon";
  btn.title = label;
  btn.setAttribute("aria-label", label);
  for (const [name, value] of Object.entries(attributes)) {
    btn.setAttribute(name, String(value));
  }
  if (extraClass) btn.className = extraClass;
  btn.dataset.action = iconName;
  btn.appendChild(svgIcon(iconName));
  btn.addEventListener("click", () => {
    btn.disabled = true;
    let result;
    try {
      result = handler();
    } catch (error) {
      result = Promise.reject(error);
    }
    Promise.resolve(result)
      .catch((error) => showError(error?.message || "Thao tác thất bại"))
      .finally(() => {
        btn.disabled = false;
      });
  });
  return btn;
}

function appendSep(container) {
  container.appendChild(el("span", "job-sep", "·"));
}

function buildSubtitle(job) {
  const sub = el("div", "job-sub");
  const status = safeStatus(job);
  sub.appendChild(el("span", `job-dot is-${status}`));

  if (status === "running") {
    const hasPct = typeof job.progress === "number" && Number.isFinite(job.progress);
    const label = hasPct ? `${job.progress.toFixed(1)}%` : "Đang xử lý…";
    sub.appendChild(el("span", "", label));
    if (job.size) {
      appendSep(sub);
      sub.appendChild(el("span", "", job.size));
    }
    if (job.speed) {
      appendSep(sub);
      sub.appendChild(el("span", "", job.speed));
    }
    if (job.eta) {
      appendSep(sub);
      sub.appendChild(el("span", "", `ETA ${job.eta}`));
    }
  } else if (status === "done") {
    sub.appendChild(el("span", "", "Hoàn tất"));
    if (job.size) {
      appendSep(sub);
      sub.appendChild(el("span", "", job.size));
    }
    const when = formatRelativeTime(job.finished_at || job.updated_at);
    if (when) {
      appendSep(sub);
      sub.appendChild(el("span", "", when));
    }
  } else if (status === "paused" || status === "stopped") {
    const hasPct = typeof job.progress === "number" && Number.isFinite(job.progress);
    sub.appendChild(el("span", "", hasPct ? `${job.progress.toFixed(1)}%` : "Tạm dừng"));
    if (job.size) {
      appendSep(sub);
      sub.appendChild(el("span", "", job.size));
    }
    appendSep(sub);
    sub.appendChild(el("span", "", "Đã tạm dừng"));
  } else {
    sub.appendChild(el("span", "job-error-text", job.error || "Tải thất bại"));
  }

  appendSep(sub);
  sub.appendChild(el("span", "job-engine-tag", engineLabel(job.engine)));

  if (Array.isArray(job.attempts) && job.attempts.length > 1) {
    const chain = job.attempts.map((a) => engineLabel(a.engine)).join(" → ");
    sub.appendChild(el("span", "job-fallback-tag", chain));
  }
  return sub;
}

function buildRow(job) {
  const statusClass = safeStatus(job);
  const row = el("article", `job-row is-${statusClass}`);
  row.dataset.jobId = job.job_id;

  const main = el("div", "job-main");
  const iconBox = el("div", `job-icon is-${statusClass}`);
  iconBox.appendChild(svgIcon(engineIconName(job.engine)));

  const body = el("div", "job-body");
  const titleText = humanTitle(job);
  const title = el("h2", "job-title", titleText);
  title.title = job.url || titleText;
  body.append(title, buildSubtitle(job));

  if (isJobActive(job) || isJobPaused(job)) {
    const track = el("div", "job-progress");
    track.setAttribute("role", "progressbar");
    track.setAttribute("aria-valuemin", "0");
    track.setAttribute("aria-valuemax", "100");
    const hasPct = typeof job.progress === "number" && Number.isFinite(job.progress);
    if (hasPct) {
      track.setAttribute("aria-valuenow", String(Math.round(Math.max(0, Math.min(100, job.progress)))));
    }
    const fill = el("div", "job-progress-fill");
    if (isJobPaused(job)) fill.classList.add("is-paused");
    if (hasPct) {
      fill.style.width = `${Math.max(2, Math.min(100, job.progress))}%`;
    } else if (isJobActive(job)) {
      fill.classList.add("indeterminate");
    } else {
      // Paused without a known percentage: no indeterminate animation,
      // just a clean empty bar.
      fill.classList.remove("indeterminate");
      fill.style.width = "0%";
    }
    track.appendChild(fill);
    body.appendChild(track);
  }

  const actions = el("div", "job-actions");
  if (isJobActive(job)) {
    actions.appendChild(
      iconButton("pause", "Tạm dừng (có thể tiếp tục)", async () => {
        const ok = await sendJobAction(
          { action: "stop_job", job_id: job.job_id },
          "Không tạm dừng được tiến trình này",
        );
        await refreshJobs(ok ? {} : { preserveError: true });
      }, "is-stop"),
    );
  } else if (isJobPaused(job)) {
    actions.appendChild(
      iconButton("resume", "Tiếp tục tải", async () => {
        const ok = await sendJobAction(
          { action: "resume_job", job_id: job.job_id },
          "Không tiếp tục tải được tiến trình này",
        );
        await refreshJobs(ok ? {} : { preserveError: true });
      }, "is-retry"),
    );
  } else if (safeStatus(job) === "failed") {
    actions.appendChild(
      iconButton("retry", "Thử lại", async () => {
        const ok = await sendJobAction(
          { action: "retry_job", job_id: job.job_id },
          "Không thử lại được tiến trình này",
        );
        await refreshJobs(ok ? {} : { preserveError: true });
      }, "is-retry"),
    );
  }

  const isSwitcherOpen = expandedSwitchers.has(job.job_id);
  actions.appendChild(
    iconButton("switchEngine", "Đổi engine & tải lại", async () => {
      if (expandedSwitchers.has(job.job_id)) {
        expandedSwitchers.delete(job.job_id);
      } else {
        expandedSwitchers.add(job.job_id);
        // Always re-check tools when the picker opens so a freshly
        // installed/removed CLI is reflected instead of a stale snapshot.
        try {
          const toolRes = await sendToBackground({ action: "check_tools" });
          if (toolRes?.success && toolRes.data?.tools) {
            availableTools = toolRes.data.tools;
          }
        } catch (toolError) {
          // Keep the previous snapshot; the picker still renders.
          console.warn("check_tools for engine picker failed", toolError);
        }
      }
      renderView();
    }, isSwitcherOpen ? "is-active" : "", { "aria-expanded": String(isSwitcherOpen) }),
  );

  const isLogOpen = expandedLogs.has(job.job_id);
  actions.appendChild(
    iconButton("log", isLogOpen ? "Ẩn log" : "Xem log", () => {
      if (expandedLogs.has(job.job_id)) expandedLogs.delete(job.job_id);
      else expandedLogs.add(job.job_id);
      renderView();
    }, isLogOpen ? "is-active" : "", { "aria-expanded": String(isLogOpen) }),
  );
  actions.appendChild(
    iconButton("folder", `Mở ${job.save_dir_label || "Downloads"}`, async () => {
      await sendJobAction(
        {
          action: "open_folder",
          save_dir: job.save_dir_label || "Downloads",
        },
        "Không mở được thư mục chứa file",
      );
    }),
  );
  if (!isJobActive(job)) {
    actions.appendChild(
      iconButton("trash", "Xóa khỏi danh sách", async () => {
        expandedLogs.delete(job.job_id);
        expandedSwitchers.delete(job.job_id);
        const ok = await sendJobAction(
          { action: "remove_job", job_id: job.job_id },
          "Không xóa được tiến trình này",
        );
        await refreshJobs(ok ? {} : { preserveError: true });
      }),
    );
  }

  main.append(iconBox, body, actions);
  row.appendChild(main);

  if (isSwitcherOpen) {
    const picker = el("div", "job-engine-picker");
    picker.appendChild(el("span", "job-engine-picker-label", "Chạy bằng:"));
    for (const engine of SWITCHABLE_ENGINES) {
      const isCurrent = engine === job.engine;
      const toolInfo = availableTools?.[engine];
      // Unknown/failed availability (null map or missing entry) must not
      // enable engines that may be uninstalled — only a positively
      // available tool is switchable.
      const unknown = !availableTools || !toolInfo;
      const missing = Boolean(toolInfo && !toolInfo.available);
      const isMagnet = /^magnet:/i.test(job.url || "");
      const magnetBlocked = isMagnet && engine !== "gopeed";
      const btn = el(
        "button",
        `job-engine-choice${isCurrent ? " is-current" : ""}`,
        engineLabel(engine),
      );
      btn.type = "button";
      btn.dataset.engine = engine;
      btn.disabled = unknown || missing || magnetBlocked;
      if (unknown) btn.title = "Chưa kiểm tra được tình trạng công cụ";
      else if (missing) btn.title = `${engineLabel(engine)} chưa cài trên máy`;
      else if (magnetBlocked) btn.title = "Link magnet chỉ chạy bằng Gopeed";
      else if (isCurrent) btn.title = `Đang dùng ${engineLabel(engine)} (bấm để chạy lại không fallback)`;
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          expandedSwitchers.delete(job.job_id);
          const res = await sendToBackground({
            action: "retry_job",
            job_id: job.job_id,
            downloader: engine,
            auto_fallback: 0,
          });
          const error = responseErrorMessage(res, `Không đổi được sang ${engineLabel(engine)}`);
          if (error) showError(error);
          // preserveError: a successful list refresh right after this must
          // not wipe the switch error the user needs to see.
          await refreshJobs(error ? { preserveError: true } : {});
        } catch (switchError) {
          showError(switchError?.message || `Không đổi được sang ${engineLabel(engine)}`);
          await refreshJobs({ preserveError: true }).catch((refreshError) => {
            console.warn("refreshJobs after engine switch failed", refreshError);
          });
        } finally {
          btn.disabled = false;
        }
      });
      picker.appendChild(btn);
    }
    row.appendChild(picker);
  }

  if (isLogOpen) {
    const log = el("pre", "job-log", job.log_tail || "(chưa có log)");
    row.appendChild(log);
  }
  return row;
}

function matchesFilter(job) {
  if (activeFilter === "active") return isJobActive(job) || isJobPaused(job);
  if (activeFilter === "done") return job.status === "done";
  if (activeFilter === "failed") return job.status === "failed";
  return true;
}

// Signature of the structural parts of buildRow() (status, engine, expanded
// controls, tool availability). Live text (progress, speed, log tail, title)
// is patched into the existing row, so a running job keeps its DOM and focus.
function rowSignature(job) {
  return JSON.stringify([
    job.status,
    job.engine,
    job.attempts,
    job.error,
    job.save_dir_label,
    job.url || "",
    expandedLogs.has(job.job_id),
    expandedSwitchers.has(job.job_id),
    expandedSwitchers.has(job.job_id) ? availableTools : null,
  ]);
}

function updateRowLive(row, job) {
  const title = row.querySelector(".job-title");
  if (title) {
    const titleText = humanTitle(job);
    if (title.textContent !== titleText) {
      title.textContent = titleText;
      title.title = job.url || titleText;
    }
  }
  const sub = row.querySelector(".job-sub");
  if (sub) sub.replaceWith(buildSubtitle(job));

  const fill = row.querySelector(".job-progress-fill");
  if (fill) {
    const hasPct = typeof job.progress === "number" && Number.isFinite(job.progress);
    const track = fill.parentNode;
    if (track && typeof track.setAttribute === "function") {
      track.setAttribute("role", "progressbar");
      track.setAttribute("aria-valuemin", "0");
      track.setAttribute("aria-valuemax", "100");
      if (hasPct) {
        track.setAttribute("aria-valuenow", String(Math.round(Math.max(0, Math.min(100, job.progress)))));
      } else if (typeof track.removeAttribute === "function") {
        track.removeAttribute("aria-valuenow");
      }
    }
    if (hasPct) {
      fill.classList.remove("indeterminate");
      fill.style.width = `${Math.max(2, Math.min(100, job.progress))}%`;
    } else if (isJobActive(job)) {
      fill.classList.add("indeterminate");
    } else {
      fill.classList.remove("indeterminate");
      fill.style.width = "0%";
    }
  }

  if (expandedLogs.has(job.job_id)) {
    const log = row.querySelector(".job-log");
    const text = job.log_tail || "(chưa có log)";
    if (log && log.textContent !== text) {
      const scrollTop = log.scrollTop;
      log.textContent = text;
      log.scrollTop = scrollTop;
    }
  }
}

function pruneExpandedState() {
  const currentIds = new Set(lastJobs.map((job) => job.job_id));
  for (const jobId of [...expandedLogs]) {
    if (!currentIds.has(jobId)) expandedLogs.delete(jobId);
  }
  for (const jobId of [...expandedSwitchers]) {
    if (!currentIds.has(jobId)) expandedSwitchers.delete(jobId);
  }
}

function captureRowFocus(row) {
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (!active || !row || typeof row.contains !== "function" || !row.contains(active)) return null;
  if (active.dataset?.engine) return { engine: active.dataset.engine };
  if (active.dataset?.action) return { action: active.dataset.action };
  return null;
}

function restoreRowFocus(row, focusInfo) {
  if (!row || !focusInfo || typeof row.querySelector !== "function") return;
  const selector = focusInfo.engine
    ? `[data-engine="${focusInfo.engine}"]`
    : `[data-action="${focusInfo.action}"]`;
  const target = row.querySelector(selector);
  if (target && typeof target.focus === "function") target.focus();
}

function renderView() {
  pruneExpandedState();
  const counts = {
    all: lastJobs.length,
    active: lastJobs.filter((j) => isJobActive(j) || isJobPaused(j)).length,
    done: lastJobs.filter((j) => j.status === "done").length,
    failed: lastJobs.filter((j) => j.status === "failed").length,
  };
  for (const [key, badge] of Object.entries(countBadges)) {
    if (badge) badge.textContent = String(counts[key]);
  }

  const runningCount = lastJobs.filter(isJobActive).length;
  const pausedCount = lastJobs.filter(isJobPaused).length;
  const summaryParts = [];
  if (runningCount) summaryParts.push(`${runningCount} đang tải`);
  if (pausedCount) summaryParts.push(`${pausedCount} tạm dừng`);
  if (!summaryParts.length && counts.all) summaryParts.push(`${counts.all} mục đã lưu`);
  const summary = summaryParts.length ? summaryParts.join(" · ") : "Sẵn sàng";
  if (summaryText.textContent !== summary) summaryText.textContent = summary;
  clearFinishedBtn.disabled = counts.done + counts.failed === 0;

  const filtered = lastJobs.filter(matchesFilter);
  if (filtered.length === 0) {
    emptyState.hidden = false;
    jobList.hidden = true;
    jobList.textContent = "";
    renderedRows.clear();
    if (lastJobs.length === 0) {
      emptyTitle.textContent = "Chưa có tiến trình tải nào";
      emptyBody.textContent = "Gửi link từ popup Reel hoặc nút tải trên video — mọi thứ chạy nền gọn gàng tại đây.";
    } else {
      emptyTitle.textContent = "Không có mục nào trong bộ lọc này";
      emptyBody.textContent = "Chọn tab Tất cả để xem toàn bộ danh sách tải.";
    }
    return;
  }

  emptyState.hidden = true;
  jobList.hidden = false;

  // Keyed update: reuse each job's row (and its button focus, picker, open
  // log) and only rebuild a row when its non-progress signature changed.
  const visibleIds = new Set(filtered.map((job) => job.job_id));
  for (const jobId of renderedRows.keys()) {
    if (visibleIds.has(jobId)) continue;
    renderedRows.get(jobId).row.remove();
    renderedRows.delete(jobId);
  }

  filtered.forEach((job, index) => {
    let entry = renderedRows.get(job.job_id);
    if (entry) {
      const signature = rowSignature(job);
      if (signature !== entry.signature) {
        const logScroll = entry.row.querySelector(".job-log")?.scrollTop;
        const focusInfo = captureRowFocus(entry.row);
        const fresh = buildRow(job);
        if (logScroll != null) {
          const pre = fresh.querySelector(".job-log");
          if (pre) pre.scrollTop = logScroll;
        }
        entry.row.replaceWith(fresh);
        entry = { row: fresh, signature };
        renderedRows.set(job.job_id, entry);
        restoreRowFocus(fresh, focusInfo);
      } else {
        updateRowLive(entry.row, job);
      }
    } else {
      entry = { row: buildRow(job), signature: rowSignature(job) };
      renderedRows.set(job.job_id, entry);
    }

    const currentAtIndex = jobList.children[index];
    if (currentAtIndex !== entry.row) {
      jobList.insertBefore(entry.row, currentAtIndex || null);
    }
  });
}

function scheduleNextPoll(hasActive, delayOverride) {
  if (stopped) return;
  clearTimeout(pollTimer);
  pollTimer = null;
  if (document.hidden) return;
  const baseDelay = hasActive ? 1000 : 4000;
  const delay =
    delayOverride != null
      ? Math.min(30000, Math.max(baseDelay, delayOverride))
      : baseDelay;
  pollTimer = setTimeout(refreshJobs, delay);
}

async function refreshJobs(options = {}) {
  const sequence = ++refreshSequence;
  try {
    const response = await sendToBackground({ action: "list_jobs" });
    if (sequence !== refreshSequence) return; // stale: a newer poll owns the UI
    if (!response?.success || response.data?.status === "error") {
      pollFailureCount += 1;
      summaryText.textContent = "Lỗi kết nối";
      showError(
        `Không đọc được danh sách tiến trình: ${response?.error || response?.data?.message || "No response"}`,
      );
      return;
    }
    pollFailureCount = 0;
    if (!options.preserveError) showError("");
    lastJobs = Array.isArray(response.data?.jobs) ? response.data.jobs : [];
    pruneExpandedState();
    if (!document.hidden) renderView();
  } catch (error) {
    if (sequence !== refreshSequence) return;
    pollFailureCount += 1;
    summaryText.textContent = "Lỗi kết nối";
    showError(
      `Không đọc được danh sách tiến trình: ${error?.message || "No response"}`,
    );
  } finally {
    // Polling must never die: every exit path reschedules, with capped
    // exponential backoff while the background keeps failing.
    if (sequence === refreshSequence) {
      const backoff =
        pollFailureCount > 0
          ? Math.min(30000, 1000 * 2 ** pollFailureCount)
          : undefined;
      scheduleNextPoll(lastJobs.some(isJobActive), backoff);
    }
  }
}

for (const tab of filterTabs) {
  tab.setAttribute("aria-pressed", String(tab.dataset.filter === activeFilter || (tab.classList.contains("is-active") && !tab.dataset.filter)));
  tab.addEventListener("click", () => {
    activeFilter = tab.dataset.filter || "all";
    for (const item of filterTabs) {
      item.classList.toggle("is-active", item === tab);
      item.setAttribute("aria-pressed", String(item === tab));
    }
    renderView();
  });
}

openFolderBtn.addEventListener("click", async () => {
  openFolderBtn.disabled = true;
  try {
    await sendJobAction(
      { action: "open_folder", save_dir: "Downloads" },
      "Không mở được thư mục Downloads",
    );
  } finally {
    openFolderBtn.disabled = false;
  }
});

clearFinishedBtn.addEventListener("click", async () => {
  clearFinishedBtn.disabled = true;
  try {
    const ok = await sendJobAction(
      { action: "clear_finished_jobs" },
      "Không xóa được các tiến trình đã xong",
    );
    await refreshJobs(ok ? {} : { preserveError: true });
  } catch (error) {
    showError(error?.message || "Không xóa được các tiến trình đã xong");
  } finally {
    clearFinishedBtn.disabled = !lastJobs.some(
      (job) => job.status === "done" || job.status === "failed",
    );
  }
});

window.addEventListener("beforeunload", () => {
  stopped = true;
  clearTimeout(pollTimer);
});

// Hidden windows do not poll; showing the window refreshes immediately.
document.addEventListener("visibilitychange", () => {
  if (stopped) return;
  if (document.hidden) {
    clearTimeout(pollTimer);
    pollTimer = null;
    return;
  }
  refreshJobs();
});

refreshJobs();

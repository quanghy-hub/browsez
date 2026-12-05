/**
 * Zero-dependency end-to-end driver for a real Helium (Chromium) browser.
 *
 * Only Node built-ins are used: `node:child_process` to launch Helium,
 * `node:fs`/`node:os` for the throw-away profile, global `fetch` for the
 * DevTools HTTP endpoints and the global `WebSocket` for the CDP protocol.
 *
 * Typical use:
 *
 *   const browser = await launchHelium({ extensionDir: 'dist/chromez/homepage' });
 *   try {
 *     const page = await browser.openExtensionPage('src/newtab/index.html');
 *     await page.click('#add-current-btn');
 *     await page.waitForSelector('#modal-overlay:not(.hidden)');
 *   } finally {
 *     await browser.close();
 *   }
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

const DEFAULT_HELIUM_BIN = '/Applications/Helium.app/Contents/MacOS/Helium';
const START_TIMEOUT_MS = 40000;
const REPLY_TIMEOUT_MS = 30000;
const DEFAULT_WAIT_MS = 15000;

/** Browsers launched through this module, killed by killAllBrowsers() on a crash path. */
const liveBrowsers = new Set();

export function resolveHeliumBin() {
  const fromEnv = process.env.HELIUM_BIN?.trim();
  return fromEnv || DEFAULT_HELIUM_BIN;
}

/** `{ ok, bin, reason }` — never throws, so the runner can print a SKIP line. */
export async function heliumStatus() {
  const bin = resolveHeliumBin();
  try {
    await fs.access(bin, fsConstants.X_OK);
    return { ok: true, bin };
  } catch {
    return { ok: false, bin, reason: `Helium binary not found or not executable: ${bin}` };
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Polls `probe()` until it returns a truthy value. Every wait in the harness goes
 * through here instead of a fixed sleep: the tests stay fast when the browser is
 * quick and do not flake when it is slow.
 */
export async function waitFor(probe, { timeoutMs = DEFAULT_WAIT_MS, intervalMs = 100, label = 'condition' } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let lastValue;
  for (;;) {
    try {
      const value = await probe();
      if (value) return value;
      lastValue = value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() >= deadline) {
      const detail = lastError ? ` (last error: ${firstLine(lastError.message || lastError)})` : '';
      throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}${detail}`);
    }
    await sleep(intervalMs);
  }
}

/**
 * Chrome derives the id of an *unpacked* extension from the absolute path of its
 * directory: sha256(path) in hex, first 32 nibbles, each nibble mapped to a-p.
 * Verified against the ids Helium reports in /json/list on this machine.
 */
export function extensionIdForDir(dir) {
  const hex = createHash('sha256').update(path.resolve(dir)).digest('hex').slice(0, 32);
  return [...hex].map((nibble) => 'abcdefghijklmnop'[Number.parseInt(nibble, 16)]).join('');
}

/** One CDP connection (a page target, or the browser endpoint). */
export function attach(wsUrl, { label = 'page', connectTimeoutMs = REPLY_TIMEOUT_MS } = {}) {
  const socket = new WebSocket(wsUrl);
  const pending = new Map();
  const logs = [];
  const exceptions = [];
  let seq = 0;
  let closedReason = null;
  let runtimeReady = null;
  let clickSeq = 0;

  const opened = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`[${label}] timed out opening CDP socket ${wsUrl}`)),
      connectTimeoutMs
    );
    socket.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true }
    );
    socket.addEventListener(
      'error',
      (event) => {
        clearTimeout(timer);
        const extra = event?.message ? `: ${event.message}` : '';
        reject(new Error(`[${label}] cannot open CDP socket ${wsUrl}${extra}`));
      },
      { once: true }
    );
  });
  opened.catch(() => {});

  const recordEvent = (method, params) => {
    if (method === 'Runtime.consoleAPICalled') {
      const text = (params.args || [])
        .map((arg) => (arg.value !== undefined ? String(arg.value) : arg.description || arg.type))
        .join(' ');
      logs.push({ source: `console.${params.type || 'log'}`, text });
      return;
    }
    if (method === 'Runtime.exceptionThrown') {
      const details = params.exceptionDetails || {};
      const text = details.exception?.description || details.text || 'uncaught exception';
      exceptions.push({ text, url: details.url, lineNumber: details.lineNumber });
      logs.push({ source: 'exception', text });
      return;
    }
    if (method === 'Log.entryAdded') {
      const entry = params.entry || {};
      logs.push({ source: `log.${entry.level || 'info'}`, text: entry.text || '' });
    }
  };

  socket.addEventListener('message', (event) => {
    let message;
    try {
      message = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
    } catch {
      return;
    }
    if (message.id !== undefined) {
      const slot = pending.get(message.id);
      if (!slot) return;
      pending.delete(message.id);
      if (message.error) {
        const data = message.error.data ? ` (${message.error.data})` : '';
        slot.reject(new Error(`[${label}] CDP ${message.error.message}${data}`));
      } else {
        slot.resolve(message.result);
      }
      return;
    }
    if (message.method) recordEvent(message.method, message.params);
  });

  socket.addEventListener('close', () => {
    closedReason = closedReason || 'socket closed by the browser';
    for (const slot of pending.values()) {
      slot.reject(new Error(`[${label}] ${closedReason} before the CDP reply arrived`));
    }
    pending.clear();
  });

  async function send(method, params = {}) {
    await opened;
    if (closedReason) throw new Error(`[${label}] cannot send ${method}: ${closedReason}`);
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`[${label}] ${method} timed out after ${REPLY_TIMEOUT_MS}ms`));
      }, REPLY_TIMEOUT_MS);
      pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        }
      });
      try {
        socket.send(JSON.stringify({ id, method, params }));
      } catch (error) {
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      }
    });
  }

  /** Runtime + Log enabled once; a target that refuses Log.enable still works. */
  function ready() {
    if (!runtimeReady) {
      runtimeReady = (async () => {
        await send('Runtime.enable');
        await send('Log.enable').catch(() => {});
      })();
      runtimeReady.catch(() => {
        runtimeReady = null;
      });
    }
    return runtimeReady;
  }

  function toExpression(expr, args) {
    if (typeof expr === 'function') {
      const params = args.map((arg) => JSON.stringify(arg)).join(', ');
      return `(${expr.toString()})(${params})`;
    }
    return String(expr);
  }

  /**
   * Runs `expr` in the page. Accepts a string or a function (serialised and called
   * with `args`). Returns the JSON value; throws on an in-page exception.
   */
  async function evaluate(expr, { args = [], userGesture = true, timeoutMs = REPLY_TIMEOUT_MS } = {}) {
    await ready();
    const expression = toExpression(expr, args);
    const reply = await Promise.race([
      send('Runtime.evaluate', {
        expression,
        returnByValue: true,
        awaitPromise: true,
        userGesture
      }),
      sleep(timeoutMs).then(() => {
        throw new Error(`[${label}] Runtime.evaluate timed out after ${timeoutMs}ms`);
      })
    ]);
    if (reply?.exceptionDetails) {
      const details = reply.exceptionDetails;
      const description = details.exception?.description || details.text || 'evaluation failed';
      throw new Error(`[${label}] evaluate threw: ${description}\n  expression: ${truncate(expression)}`);
    }
    return reply?.result?.value;
  }

  /**
   * Polls an expression (or a function, serialised and run *in the page*) until it
   * is truthy. Node-side polling of several CDP calls uses `waitFor` instead.
   */
  function waitForPage(probe, { timeoutMs = DEFAULT_WAIT_MS, intervalMs = 100, label: probeLabel = 'page condition', args = [] } = {}) {
    return waitFor(() => evaluate(probe, { args }), { timeoutMs, intervalMs, label: probeLabel });
  }

  function waitForSelector(selector, opts = {}) {
    return waitForPage(
      `document.querySelector(${JSON.stringify(selector)}) ? true : false`,
      { label: `selector ${selector}`, ...opts }
    );
  }

  function waitForReady({ timeoutMs = 25000 } = {}) {
    return waitForPage(`document.readyState === 'complete' ? 'complete' : ''`, {
      timeoutMs,
      label: 'document.readyState === "complete"'
    });
  }

  /**
   * A real trusted click: scroll the element into view, hit-test it, then send mouse
   * events through CDP (never `element.click()`), so the page sees what a user
   * produces. The page records which element actually received the click, so a
   * layout shift between measuring and dispatching is retried instead of silently
   * clicking the wrong thing.
   */
  async function click(selector, { timeoutMs = 15000, attempts = 8 } = {}) {
    const marker = `e2e-click-${++clickSeq}`;
    const deadline = Date.now() + timeoutMs;
    let problem = 'element never became clickable';
    try {
      for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const info = await waitForPage(
          ({ targetSelector, clickMarker }) => {
            const el = document.querySelector(targetSelector);
            if (!el) return { ok: false, reason: `no element matches ${targetSelector}` };
            if (el.disabled) return { ok: false, reason: 'element is disabled' };
            el.scrollIntoView({ block: 'center', inline: 'center' });
            const box = el.getBoundingClientRect();
            if (!box.width || !box.height) return { ok: false, reason: 'element has no layout box' };
            el.setAttribute('data-e2e-click-target', clickMarker);
            if (!window.__e2eClickHook) {
              window.__e2eClickHook = true;
              window.__e2eClicks = window.__e2eClicks || {};
              document.addEventListener(
                'click',
                (event) => {
                  const holder = event.target?.closest?.('[data-e2e-click-target]');
                  const key = holder?.getAttribute('data-e2e-click-target');
                  if (key) window.__e2eClicks[key] = (window.__e2eClicks[key] || 0) + 1;
                },
                true
              );
            }
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            const hit = document.elementFromPoint(x, y);
            if (!hit || !(hit === el || el.contains(hit) || hit.contains(el))) {
              const name = hit ? `${hit.tagName.toLowerCase()}${hit.id ? `#${hit.id}` : ''}` : 'nothing';
              return { ok: false, reason: `point is covered by ${name}` };
            }
            return { ok: true, x, y };
          },
          {
            args: [{ targetSelector: selector, clickMarker: marker }],
            timeoutMs: Math.max(500, Math.min(5000, deadline - Date.now())),
            label: `clickable element ${selector}`
          }
        );

        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y, button: 'none', clickCount: 0 });
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });

        const landed = await waitFor(
          () => evaluate(({ clickMarker }) => (window.__e2eClicks?.[clickMarker] || 0) > 0, { args: [{ clickMarker: marker }] }),
          { timeoutMs: 1500, intervalMs: 50, label: `click on ${selector} to reach the page` }
        ).catch(() => null);
        if (landed) return;
        problem = 'mouse events were dispatched but no click reached the element';
        await sleep(150);
      }
      throw new Error(`[${label}] click(${selector}) failed after ${attempts} attempts: ${problem}`);
    } finally {
      await evaluate(
        ({ clickMarker }) => {
          document.querySelectorAll(`[data-e2e-click-target="${clickMarker}"]`).forEach((el) => {
            el.removeAttribute('data-e2e-click-target');
          });
          return true;
        },
        { args: [{ clickMarker: marker }] }
      ).catch(() => {});
    }
  }

  const nativeSetValue = (selector, value) => `(() => {
        const el = document.querySelector(${JSON.stringify(selector)});
        if (!el) return null;
        const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, ${JSON.stringify(value)});
        else el.value = ${JSON.stringify(value)};
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        return el.value;
      })()`;

  /**
   * Types into an input like a user: focus + select all, then CDP `Input.insertText`
   * (which produces a real `input` event). Falls back to the native value setter if
   * the browser refuses the synthetic text insertion.
   */
  async function type(selector, text, { timeoutMs = 10000 } = {}) {
    await waitForSelector(selector, { timeoutMs });
    await evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      el.focus();
      if (typeof el.select === 'function') el.select();
      return true;
    })()`);
    await send('Input.insertText', { text });
    let value = await evaluate(`document.querySelector(${JSON.stringify(selector)}).value`);
    if (value !== text) {
      value = await evaluate(nativeSetValue(selector, text));
    }
    if (value !== text) {
      throw new Error(`[page] could not type into ${selector}: value is ${JSON.stringify(value)}`);
    }
    return value;
  }

  function exists(selector) {
    return evaluate(`document.querySelector(${JSON.stringify(selector)}) ? true : false`);
  }

  function close() {
    closedReason = closedReason || 'closed by the harness';
    try {
      socket.close();
    } catch {
      /* already closed */
    }
  }

  const page = {
    label,
    wsUrl,
    logs,
    exceptions,
    send,
    evaluate,
    waitFor: waitForPage,
    waitForSelector,
    waitForReady,
    click,
    type,
    exists,
    close
  };
  return page;
}

/**
 * Launches Helium with one or more unpacked extensions and a fresh profile.
 *
 * @param {{ extensionDir?: string, extensionDirs?: string[], headless?: boolean, extraArgs?: string[] }} options
 */
export async function launchHelium({ extensionDir, extensionDirs = [], headless = true, extraArgs = [] } = {}) {
  const dirs = [...extensionDirs, ...(extensionDir ? [extensionDir] : [])].map((dir) => path.resolve(dir));
  if (!dirs.length) throw new Error('launchHelium: pass extensionDir (or extensionDirs)');
  for (const dir of dirs) {
    try {
      const stat = await fs.stat(dir);
      if (!stat.isDirectory()) throw new Error('not a directory');
    } catch {
      throw new Error(`Extension directory is missing: ${dir}\nRun \`npm run build:all\` first.`);
    }
  }

  const status = await heliumStatus();
  if (!status.ok) throw new Error(`${status.reason}\nSet HELIUM_BIN to a Helium/Chromium binary to run this suite.`);

  const profileDir = await fs.mkdtemp(path.join(os.tmpdir(), 'browsez-e2e-'));
  const args = [
    ...(headless ? ['--headless=new', '--disable-gpu'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    `--user-data-dir=${profileDir}`,
    `--load-extension=${dirs.join(',')}`,
    '--remote-debugging-port=0',
    ...extraArgs,
    'about:blank'
  ];

  const proc = spawn(status.bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const stderrLines = [];
  let exited = null;
  const collect = (chunk) => {
    for (const line of String(chunk).split('\n')) {
      if (!line.trim()) continue;
      stderrLines.push(line);
      if (stderrLines.length > 200) stderrLines.shift();
    }
  };
  proc.stdout.on('data', collect);
  proc.stderr.on('data', collect);
  proc.on('exit', (code, signal) => {
    exited = { code, signal };
  });

  const portFile = path.join(profileDir, 'DevToolsActivePort');
  let portInfo;
  try {
    portInfo = await waitFor(
      async () => {
        if (exited) {
          throw new Error(
            `Helium exited before the DevTools endpoint came up (code ${exited.code}${exited.signal ? `, signal ${exited.signal}` : ''}).\n${tail(stderrLines, 15)}`
          );
        }
        let raw = '';
        try {
          raw = await fs.readFile(portFile, 'utf8');
        } catch {
          return null;
        }
        const [port, wsPath] = raw.trim().split('\n');
        if (!port || !wsPath) return null;
        return { port: Number(port), wsPath };
      },
      { timeoutMs: START_TIMEOUT_MS, label: `Helium DevToolsActivePort in ${profileDir}` }
    );
  } catch (error) {
    proc.kill('SIGKILL');
    await removeProfile(profileDir);
    throw error;
  }

  const baseUrl = `http://127.0.0.1:${portInfo.port}`;
  let browserConn = null;
  let closing = false;

  const httpJson = async (pathname) => {
    const response = await fetch(`${baseUrl}${pathname}`);
    if (!response.ok) throw new Error(`GET ${baseUrl}${pathname} -> HTTP ${response.status}`);
    return response.json();
  };

  const connectBrowser = async () => {
    if (!browserConn) browserConn = attach(`ws://127.0.0.1:${portInfo.port}${portInfo.wsPath}`, { label: 'browser' });
    return browserConn;
  };

  /**
   * Creates a tab with browser-level `Target.createTarget` (the only way that
   * chrome-extension:// URLs navigate properly in headless) and attaches to it.
   */
  async function newPage(url) {
    const conn = await connectBrowser();
    const { targetId } = await conn.send('Target.createTarget', { url });
    const target = await waitFor(
      async () => {
        const targets = await httpJson('/json/list');
        return targets.find((entry) => entry.id === targetId && entry.webSocketDebuggerUrl) || null;
      },
      { timeoutMs: DEFAULT_WAIT_MS, label: `page target for ${url} (is the extension loaded?)` }
    );
    const page = attach(target.webSocketDebuggerUrl, { label: url });
    page.targetId = targetId;
    page.closeTarget = async () => {
      await conn.send('Target.closeTarget', { targetId }).catch(() => {});
    };
    const pageClose = page.close;
    page.close = async () => {
      pageClose();
      await page.closeTarget();
    };
    await page.waitForReady().catch(() => {});
    return page;
  }

  const browser = {
    port: portInfo.port,
    profileDir,
    extensionDirs: dirs,
    stderr: stderrLines,
    async version() {
      const info = await httpJson('/json/version');
      return info.Browser || 'unknown';
    },
    async targets() {
      return httpJson('/json/list');
    },
    extensionId() {
      if (dirs.length !== 1) {
        throw new Error(`extensionId() needs exactly one loaded extension, got ${dirs.length}`);
      }
      return extensionIdForDir(dirs[0]);
    },
    extensionUrl(relativePath) {
      return `chrome-extension://${browser.extensionId()}/${String(relativePath).replace(/^\/+/, '')}`;
    },
    /**
     * Opens an extension page and verifies the browser really served it (a missing
     * or broken extension gives chrome-error:// instead of a clear failure).
     */
    async openExtensionPage(relativePath) {
      const url = browser.extensionUrl(relativePath);
      const page = await newPage(url);
      await page.waitForReady();
      const landed = await page.evaluate('location.href').catch(() => '');
      if (!landed.startsWith(`chrome-extension://${browser.extensionId()}/`)) {
        throw new Error(
          `Extension page did not load.\n  wanted: ${url}\n  landed: ${landed || '(no location)'}\n` +
            `Is ${dirs[0]} a valid unpacked extension for Chromium? Try \`npm run build:all\`.`
        );
      }
      return page;
    },
    newPage,
    async close() {
      if (closing) return;
      closing = true;
      liveBrowsers.delete(browser);
      try {
        browserConn?.close();
      } catch {
        /* ignore */
      }
      await stopProcess(proc, exited);
      await removeProfile(profileDir);
    },
    kill() {
      stopProcessSync(proc);
    }
  };

  liveBrowsers.add(browser);
  return browser;
}

/** Kills every browser started by this module (sync: usable from a signal handler). */
export function killAllBrowsers() {
  for (const browser of liveBrowsers) {
    try {
      browser.kill();
    } catch {
      /* ignore */
    }
  }
  liveBrowsers.clear();
}

/**
 * Kills anything still running and removes the temporary profiles. Used between
 * tests and after a failure, so a crashed test never leaks a 50MB profile dir.
 */
export async function cleanupBrowsers() {
  const browsers = [...liveBrowsers];
  liveBrowsers.clear();
  for (const browser of browsers) {
    try {
      browser.kill();
    } catch {
      /* ignore */
    }
    await removeProfile(browser.profileDir);
  }
}

async function stopProcess(proc, exited) {
  if (!exited && proc.exitCode === null && proc.signalCode === null) {
    proc.kill('SIGTERM');
    const gone = await waitFor(() => (proc.exitCode !== null || proc.signalCode !== null ? true : null), {
      timeoutMs: 5000,
      label: 'Helium to exit'
    }).catch(() => null);
    if (!gone) stopProcessSync(proc);
    // Let Chrome release the profile directory before it is removed.
    await sleep(200);
  }
}

function stopProcessSync(proc) {
  if (proc.exitCode !== null || proc.signalCode !== null) return;
  try {
    proc.kill('SIGKILL');
  } catch {
    /* already gone */
  }
}

/** Removes the throw-away profile; the browser may still be releasing files. */
async function removeProfile(dir) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 3 });
      return true;
    } catch {
      await sleep(200);
    }
  }
  // Never silent: a leftover profile is 50MB in the temp dir.
  console.warn(`[e2e] warning: could not remove temporary profile ${dir}`);
  return false;
}

function firstLine(value) {
  return String(value ?? '').split('\n')[0];
}

function tail(lines, count) {
  return lines.slice(-count).join('\n');
}

function truncate(text, max = 300) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

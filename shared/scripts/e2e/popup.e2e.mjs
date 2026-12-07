/**
 * E2E: the extension popups really render in the browser.
 *
 * The session popup is the full popup (session switcher + audio + cloud sync); the
 * pacs popup is the Firefox-only audio/PACS build of the same UI and must NOT show
 * the session-only controls. Both are opened as normal tabs
 * (chrome-extension://<id>/src/popup.html), because a real action popup cannot be
 * opened through CDP.
 */

import path from 'node:path';
import { launchHelium, REPO_ROOT } from './cdp.mjs';

const SESSION_EXTENSION = path.join(REPO_ROOT, 'dist', 'chromez', 'session');
const PACS_EXTENSION = path.join(REPO_ROOT, 'dist', 'firefoxz', 'pacs');
const POPUP_PAGE = 'src/popup.html';

const GESTURE_DESKTOP_EXTENSION = path.join(REPO_ROOT, 'dist', 'chromez', 'gesture');
const GESTURE_MOBILE_EXTENSION = path.join(REPO_ROOT, 'dist', 'mobile', 'gesture');
const GESTURE_POPUP_PAGE = 'ui/popup/popup.html';

// Controls that exist in the session build only: the "previous login backup" row
// and the "restore from cloud slot A" button.
const SESSION_ONLY_CONTROLS = ['#switchBackupRow', '#restoreSwitchBackup', '#syncRestoreA'];

async function assertPopupRenders(page, { name, controls, log }) {
  await page.waitForReady();
  const readyState = await page.evaluate('document.readyState');
  if (readyState !== 'complete') throw new Error(`${name}: document.readyState is ${readyState}`);

  const presence = await page.evaluate(
    (selectors) => selectors.map((selector) => [selector, !!document.querySelector(selector)]),
    { args: [controls] }
  );
  const missing = presence.filter(([, found]) => !found).map(([selector]) => selector);
  if (missing.length) throw new Error(`${name}: missing controls ${missing.join(', ')}`);
  log(`${name}: controls present ${controls.join(', ')}`);

  // A real click on the settings toggle proves popup.js ran and wired the DOM,
  // not just that the HTML parsed.
  await page.click('#toggleSettings');
  await page.waitFor(() => document.getElementById('settingsView')?.hidden === false, {
    label: `${name}: settings view to open`,
    timeoutMs: 10000
  });
  log(`${name}: settings toggle works`);

  if (page.exceptions.length) {
    throw new Error(`${name}: uncaught exception: ${page.exceptions[0].text}`);
  }
}

async function sessionPopupTest({ log }) {
  const browser = await launchHelium({ extensionDir: SESSION_EXTENSION });
  try {
    const page = await browser.openExtensionPage(POPUP_PAGE);
    await assertPopupRenders(page, {
      name: 'session popup',
      controls: ['#syncWorkerUrl', '#syncPull', '#syncPush', ...SESSION_ONLY_CONTROLS],
      log
    });
    await page.close();
  } finally {
    await browser.close();
  }
}

async function pacsPopupTest({ log }) {
  const browser = await launchHelium({ extensionDir: PACS_EXTENSION });
  try {
    const page = await browser.openExtensionPage(POPUP_PAGE);
    await assertPopupRenders(page, {
      name: 'pacs popup',
      controls: ['#syncWorkerUrl', '#syncPull', '#syncPush'],
      log
    });

    const leaked = await page.evaluate(
      (selectors) => selectors.filter((selector) => !!document.querySelector(selector)),
      { args: [SESSION_ONLY_CONTROLS] }
    );
    if (leaked.length) {
      throw new Error(`pacs popup shows session-only controls: ${leaked.join(', ')}`);
    }
    log(`pacs popup: session-only controls absent ${SESSION_ONLY_CONTROLS.join(', ')}`);

    if (page.exceptions.length) {
      throw new Error(`pacs popup: uncaught exception: ${page.exceptions[0].text}`);
    }
    await page.close();
  } finally {
    await browser.close();
  }
}

async function gesturePopupTest({ log }) {
  const open = async (extensionDir, name) => {
    const browser = await launchHelium({ extensionDir });
    try {
      const page = await browser.openExtensionPage(GESTURE_POPUP_PAGE);
      await page.waitForReady();
      const check = (selectors) =>
        page.evaluate((list) => list.map((selector) => [selector, !!document.querySelector(selector)]), { args: [selectors] });
      const present = ['#youtube-subtitles-tts-enabled', '[data-panel-id="forum"]'];
      const found = await check(present);
      const missing = found.filter(([, ok]) => !ok).map(([selector]) => selector);
      if (missing.length) throw new Error(`${name}: missing ${missing.join(', ')}`);
      const mobileOnly = await check(['#profile-mobile']);
      if (!mobileOnly.every(([, ok]) => ok)) throw new Error(`${name}: missing #profile-mobile`);
      log(`${name}: TTS + forum markup present`);
      if (page.exceptions.length) throw new Error(`${name}: uncaught exception: ${page.exceptions[0].text}`);
      await page.close();
    } finally {
      await browser.close();
    }
  };

  await open(GESTURE_DESKTOP_EXTENSION, 'gesture desktop popup');

  const browser = await launchHelium({ extensionDir: GESTURE_MOBILE_EXTENSION });
  try {
    const page = await browser.openExtensionPage(GESTURE_POPUP_PAGE);
    await page.waitForReady();
    const leaked = await page.evaluate(
      (selectors) => selectors.filter((selector) => !!document.querySelector(selector)),
      { args: [['#youtube-subtitles-tts-enabled', '[data-panel-id="forum"]']] }
    );
    if (leaked.length) throw new Error(`gesture mobile popup shows desktop-only markup: ${leaked.join(', ')}`);
    const mobileCss = await page.evaluate(
      () => [...document.querySelectorAll('link[rel="stylesheet"]')].some((link) => link.href.endsWith('popup-mobile.css'))
    );
    if (!mobileCss) throw new Error('gesture mobile popup did not load popup-mobile.css');
    log('gesture mobile popup: no TTS/forum markup, mobile stylesheet loaded');
    if (page.exceptions.length) throw new Error(`gesture mobile popup: uncaught exception: ${page.exceptions[0].text}`);
    await page.close();
  } finally {
    await browser.close();
  }
}

export const tests = [
  {
    name: 'session popup: renders, sync controls exist, settings toggle works',
    run: sessionPopupTest
  },
  {
    name: 'pacs popup: renders without the session-only controls',
    run: pacsPopupTest
  },
  {
    name: 'gesture popup: desktop shows TTS + forum, mobile shell drops them',
    run: gesturePopupTest
  }
];

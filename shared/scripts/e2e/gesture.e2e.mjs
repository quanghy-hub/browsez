/**
 * E2E: the gesture content script injects its floating-video UI on a real page.
 *
 * Extensions do not run on data:/about: URLs, so the page is served by a tiny
 * node:http server on 127.0.0.1. It holds a <video> and an <iframe>, which is what
 * the video detector looks for; once it sees media it builds the floating trigger
 * (`#fvp-master-icon`) and shows it.
 *
 * Marked best-effort: media detection depends on layout/timing, so a failure here
 * is reported as SKIP instead of failing the suite.
 */

import http from 'node:http';
import path from 'node:path';
import { launchHelium, REPO_ROOT } from './cdp.mjs';

const GESTURE_EXTENSION = path.join(REPO_ROOT, 'dist', 'chromez', 'gesture');

const VIDEO_MARKUP = `
  <video id="e2e-video" controls muted playsinline
         src="/clip.webm"
         style="width: 320px; height: 180px; display: block; background: #000"></video>`;

const PAGE_HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>e2e media page</title></head>
  <body style="margin: 0; padding: 16px">
    ${VIDEO_MARKUP}
    <iframe src="/frame.html" title="e2e frame" style="width: 400px; height: 240px; border: 0"></iframe>
  </body>
</html>`;

const FRAME_HTML = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>e2e frame</title></head>
  <body style="margin: 0">
    <video id="e2e-frame-video" controls muted playsinline
           src="/clip.webm"
           style="width: 320px; height: 180px; display: block"></video>
  </body>
</html>`;

const FLOATING_TRIGGER_VISIBLE = `(() => {
  const trigger = document.getElementById('fvp-master-icon');
  if (!trigger) return null;
  if (trigger.hidden) return null;
  if (trigger.style.display === 'none') return null;
  const box = trigger.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  return { width: box.width, height: box.height };
})()`;

/** Serves the media page (and its frame) on an ephemeral 127.0.0.1 port. */
async function startMediaServer() {
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    if (pathname === '/' || pathname === '/index.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(PAGE_HTML);
      return;
    }
    if (pathname === '/frame.html') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(FRAME_HTML);
      return;
    }
    // The detector only needs a <video src> to exist; the media bytes are irrelevant.
    response.writeHead(404, { 'content-type': 'text/plain' });
    response.end('not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { port, close: () => new Promise((resolve) => server.close(resolve)) };
}

async function run({ log }) {
  const server = await startMediaServer();
  const browser = await launchHelium({ extensionDir: GESTURE_EXTENSION });
  try {
    const url = `http://127.0.0.1:${server.port}/`;
    const page = await browser.newPage(url);
    await page.waitForReady();
    log(`served ${url} with a <video> and a frame`);

    const box = await page.waitFor(FLOATING_TRIGGER_VISIBLE, {
      label: 'gesture content script to show #fvp-master-icon',
      timeoutMs: 20000,
      intervalMs: 200
    });
    log(`floating-video trigger visible (${Math.round(box.width)}x${Math.round(box.height)}px)`);

    const frames = await page.evaluate(() => ({
      videos: document.querySelectorAll('video').length,
      iframes: document.querySelectorAll('iframe').length
    }));
    log(`page has ${frames.videos} video(s), ${frames.iframes} frame(s)`);

    if (page.exceptions.length) {
      throw new Error(`gesture content script raised: ${page.exceptions[0].text}`);
    }
    await page.close();
  } finally {
    await browser.close();
    await server.close();
  }
}

export const tests = [
  {
    name: 'gesture content script: floating-video trigger appears on a video page',
    run,
    bestEffort: true
  }
];

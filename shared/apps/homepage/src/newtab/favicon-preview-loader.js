import {
  FAVICON_SOURCES,
  getFaviconCandidates,
  getFaviconUrl,
  normalizeFaviconSource,
  supportsChromeFavicon
} from '../shared/utils/link-utils.js';
import { fetchFaviconDataUrl } from './favicon-fetch.js';

function isAllowedPreviewUrl(url) {
  if (typeof url !== 'string' || !url) return false;
  if (url.startsWith('data:image/')) return true;
  // The browser-local `_favicon/` endpoint is produced only by getFaviconUrl
  // for the chrome source on Chromium; it is never a remote fetch target here.
  if (url.startsWith('chrome-extension://')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function requestFaviconDataUrl(urls) {
  const allowedUrls = (urls || []).filter(isAllowedPreviewUrl);
  if (!allowedUrls.length) return Promise.resolve('');
  // When the bytes cannot be read (Firefox without the optional host permission, offline), the
  // preview still shows the remote icon URL directly.
  return fetchFaviconDataUrl(allowedUrls)
    .then(({ dataUrl }) => (isAllowedPreviewUrl(dataUrl) ? dataUrl : ''))
    .catch(() => allowedUrls[0] || '');
}

export function loadFaviconPreview(
  { pageUrl, source },
  { requestDataUrl = requestFaviconDataUrl } = {}
) {
  const selectedSource = normalizeFaviconSource(source);
  if (selectedSource === FAVICON_SOURCES.chrome && supportsChromeFavicon()) {
    const chromeUrl = getFaviconUrl(pageUrl, selectedSource);
    return Promise.resolve(isAllowedPreviewUrl(chromeUrl) ? chromeUrl : '');
  }
  // Without the `_favicon/` endpoint (Firefox) the chrome preview follows the
  // same candidate chain as the tiles: the site's own icon, then icon.horse.
  const candidates = getFaviconCandidates(pageUrl, selectedSource).filter(isAllowedPreviewUrl);
  return Promise.resolve(requestDataUrl(candidates)).then((url) =>
    isAllowedPreviewUrl(url) ? url : ''
  );
}

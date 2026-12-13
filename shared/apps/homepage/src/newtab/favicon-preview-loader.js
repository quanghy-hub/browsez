import {
  FAVICON_SOURCES,
  getFaviconCandidates,
  getFaviconUrl,
  normalizeFaviconSource,
  supportsChromeFavicon
} from '../shared/utils/link-utils.js';
import { fetchFaviconDataUrl } from './favicon-fetch.js';

function requestFaviconDataUrl(urls) {
  if (!urls.length) return Promise.resolve('');
  // When the bytes cannot be read (Firefox without the optional host permission, offline), the
  // preview still shows the remote icon URL directly.
  return fetchFaviconDataUrl(urls)
    .then(({ dataUrl }) => dataUrl)
    .catch(() => urls[0] || '');
}

export function loadFaviconPreview(
  { pageUrl, source },
  { requestDataUrl = requestFaviconDataUrl } = {}
) {
  const selectedSource = normalizeFaviconSource(source);
  if (selectedSource === FAVICON_SOURCES.chrome && supportsChromeFavicon()) {
    return Promise.resolve(getFaviconUrl(pageUrl, selectedSource));
  }
  // Without the `_favicon/` endpoint (Firefox) the chrome preview follows the
  // same candidate chain as the tiles: the site's own icon, then icon.horse.
  return requestDataUrl(getFaviconCandidates(pageUrl, selectedSource));
}

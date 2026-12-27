import { normalizeFaviconSource } from '../shared/utils/link-utils.js';
import { loadFaviconPreview } from './favicon-preview-loader.js';

export function createFaviconSourcePicker({ inputs, previews }) {
  let requestId = 0;

  function getSelected() {
    return normalizeFaviconSource(inputs.find((input) => input.checked)?.value);
  }

  function setSelected(source) {
    const selectedSource = normalizeFaviconSource(source);
    inputs.forEach((input) => {
      input.checked = input.value === selectedSource;
    });
  }

  async function refresh(pageUrl) {
    const currentRequestId = ++requestId;
    // Keep the previous preview visible until its replacement resolves, so a
    // slow/failed lookup never blanks the other (or this) preview. Snapshot
    // then restore synchronously: removeAttribute signals a fresh lookup
    // without an observable blank frame.
    previews.forEach(({ element }) => {
      if (!element) return;
      const previousSrc = element.src;
      element.removeAttribute?.('src');
      if (previousSrc) element.src = previousSrc;
    });

    const settled = await Promise.allSettled(
      previews.map(async ({ element, source }) => ({
        element,
        source,
        url: await loadFaviconPreview({ pageUrl, source })
      }))
    );
    if (currentRequestId !== requestId) return;

    settled.forEach((result) => {
      if (result.status !== 'fulfilled') return;
      const { element, url } = result.value;
      if (element.isConnected === false) return;
      if (url) element.src = url;
      else element.removeAttribute?.('src');
    });
  }

  return {
    getSelected,
    refresh,
    setSelected
  };
}

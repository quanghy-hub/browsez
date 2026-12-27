(() => {
    const ext = globalThis.GestureExtension;
    const videoScreenshot = (ext.videoScreenshot = ext.videoScreenshot || {});
    const floating = ext.shared.floatingCore;

    videoScreenshot.CONFIG = Object.freeze({
        minVideoWidth: 200,
        minVideoHeight: 150,
        shortcutKey: 's',
        regionShortcutCode: 'F4',
        recordShortcutCode: 'F8',
        triggerSize: 46,
        triggerMargin: 12,
        minRegionSize: 8,
        minRecordWidth: 48,
        minRecordHeight: 48,
        recordControlGap: 8,
        recordControlSize: 34,
        recordLabelWidth: 112
    });

    videoScreenshot.ICON = floating.icons.camera;

    videoScreenshot.getDefaultTriggerPosition = () => ({
        left: Math.max(videoScreenshot.CONFIG.triggerMargin, window.innerWidth - videoScreenshot.CONFIG.triggerSize - 18),
        top: Math.max(videoScreenshot.CONFIG.triggerMargin, window.innerHeight - videoScreenshot.CONFIG.triggerSize - 96)
    });

    videoScreenshot.buildFilename = () => {
        const base = ext.shared.domUtils.sanitizeFilename(document.title || 'screenshot') || 'screenshot';
        return `${base}_${Date.now()}.png`;
    };

    // Accepts a MIME type ('video/mp4;codecs=...') or a bare extension ('mp4');
    // defaults to webm so existing callers without an argument keep .webm names.
    videoScreenshot.buildRecordingFilename = (mimeTypeOrExtension = '') => {
        const base = ext.shared.domUtils.sanitizeFilename(document.title || 'screen-recording') || 'screen-recording';
        const raw = String(mimeTypeOrExtension || '').toLowerCase();
        let extension = 'webm';
        if (raw.startsWith('video/mp4') || raw === 'mp4') {
            extension = 'mp4';
        } else if (raw.startsWith('video/quicktime') || raw === 'mov') {
            extension = 'mov';
        } else if (raw.startsWith('video/webm') || raw === 'webm') {
            extension = 'webm';
        } else if (raw && !raw.includes('/')) {
            extension = raw.replace(/[^a-z0-9]/g, '') || 'webm';
        }
        return `${base}_${Date.now()}.${extension}`;
    };

    videoScreenshot.fallbackDownload = (url, filename) => {
        const parent = document.body || document.documentElement;
        if (!parent) return false;
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        link.rel = 'noopener';
        parent.appendChild(link);
        try {
            link.click();
        } finally {
            link.remove();
        }
        return true;
    };
})();

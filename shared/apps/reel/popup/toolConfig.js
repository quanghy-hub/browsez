export const TOOL_LABELS = {
  auto: "Auto",
  ytdlp: "yt-dlp",
  "gallery-dl": "gallery-dl",
  "cyberdrop-dl": "cyberdrop-dl",
  gopeed: "Gopeed",
  "n-m3u8dl-re": "N_m3u8DL-RE",
};

const PLAYLIST_ITEM_LIMIT = {
  label: "Playlist/item limit",
  defaultValue: 20,
  min: 0,
  max: 9999,
};
const DOWNLOAD_THREADS = { label: "Download threads", defaultValue: 8, min: 1, max: 64 };

const TOOL_CONFIG = {
  auto: {
    sourceLabel: "URL / magnet link",
    sourcePlaceholder: "https://... or magnet:?xt=urn:btih:...",
    loadLabel: "Get formats",
    note: "Smart auto-routing picks the best engine for each link.",
    fileName: true,
    itemLimit: PLAYLIST_ITEM_LIMIT,
    threads: DOWNLOAD_THREADS,
  },
  ytdlp: {
    sourceLabel: "Video URL",
    sourcePlaceholder:
      "https://youtube.com/watch?v=... or any supported video URL",
    loadLabel: "Get formats",
    note: "Best for video pages and playlists. Uses item limit for playlists and threads for yt-dlp fragments.",
    fileName: true,
    itemLimit: PLAYLIST_ITEM_LIMIT,
    threads: DOWNLOAD_THREADS,
  },
  "gallery-dl": {
    sourceLabel: "Gallery/post URL",
    sourcePlaceholder:
      "https://instagram.com/... or another gallery/social post URL",
    loadLabel: "Check CLI",
    note: "Best for image galleries, albums, manga, booru, and social posts.",
    fileName: false,
    itemLimit: { label: "Item limit", defaultValue: 20, min: 0, max: 9999 },
    threads: null,
  },
  "cyberdrop-dl": {
    sourceLabel: "Album / file-host URL",
    sourcePlaceholder: "https://bunkr..., gofile.io/d/..., mediafire.com/...",
    loadLabel: "Check CLI",
    note: "Best for bulk albums and file hosts (Bunkr, GoFile, MediaFire, MEGA, 1fichier, Pixeldrain).",
    fileName: false,
    itemLimit: null,
    threads: null,
  },
  gopeed: {
    sourceLabel: "Direct file URL / magnet",
    sourcePlaceholder:
      "https://cdn.example.com/file.zip or magnet:?xt=urn:btih:...",
    loadLabel: "Check CLI",
    note: "Multi-connection HTTP downloader with BitTorrent/magnet support.",
    fileName: false,
    itemLimit: null,
    threads: { label: "Connections", defaultValue: 16, min: 1, max: 64 },
  },
  "n-m3u8dl-re": {
    sourceLabel: "Stream URL (.m3u8 / .mpd)",
    sourcePlaceholder: "https://cdn.example.com/master.m3u8",
    loadLabel: "Check CLI",
    note: "Optional fast HLS/DASH stream downloader. Requires N_m3u8DL-RE installed; use Auto or yt-dlp otherwise.",
    fileName: true,
    itemLimit: null,
    threads: { label: "Threads", defaultValue: 16, min: 1, max: 64 },
  },
};

export function getToolConfig(tool) {
  return TOOL_CONFIG[tool] || TOOL_CONFIG.ytdlp;
}

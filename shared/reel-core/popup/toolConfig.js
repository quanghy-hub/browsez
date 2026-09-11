export const TOOL_LABELS = {
  ytdlp: "yt-dlp",
  "gallery-dl": "gallery-dl",
  aria2c: "aria2c",
  spotdl: "spotdl",
  subliminal: "subliminal",
};

export const TOOL_CONFIG = {
  ytdlp: {
    sourceLabel: "Video URL",
    sourcePlaceholder:
      "https://youtube.com/watch?v=... or any supported video URL",
    loadLabel: "Get formats",
    note: "Best for video pages and playlists. Uses item limit for playlists and threads for yt-dlp fragments.",
    fileName: true,
    itemLimit: {
      label: "Playlist/item limit",
      defaultValue: 20,
      min: 0,
      max: 9999,
    },
    threads: { label: "Download threads", defaultValue: 8, min: 1, max: 64 },
    subtitles: false,
  },
  "gallery-dl": {
    sourceLabel: "Gallery/post URL",
    sourcePlaceholder:
      "https://instagram.com/... or another gallery/social post URL",
    loadLabel: "Check CLI",
    note: "Best for image galleries, albums, and social posts. Item limit works; threads are not supported by this command.",
    fileName: false,
    itemLimit: { label: "Item limit", defaultValue: 20, min: 0, max: 9999 },
    threads: null,
    subtitles: false,
  },
  aria2c: {
    sourceLabel: "Direct file URL",
    sourcePlaceholder:
      "https://cdn.example.com/video.mp4, file.zip, ubuntu.iso...",
    loadLabel: "Check CLI",
    note: "Only for direct file/CDN URLs such as .mp4, .zip, .iso. It does not extract video pages from YouTube/TikTok/Facebook.",
    fileName: false,
    itemLimit: null,
    threads: { label: "Connections", defaultValue: 8, min: 1, max: 32 },
    subtitles: false,
  },
  spotdl: {
    sourceLabel: "Spotify URL or search",
    sourcePlaceholder:
      "Spotify URL or search text, e.g. Daft Punk One More Time",
    loadLabel: "Check CLI",
    note: "For Spotify URLs or music search queries. Threads are passed to spotdl; item limit is not used.",
    fileName: false,
    itemLimit: null,
    threads: { label: "Threads", defaultValue: 4, min: 1, max: 64 },
    subtitles: false,
  },
  subliminal: {
    sourceLabel: "Local video path",
    sourcePlaceholder: "/Users/you/Movies/Movie.mkv or a folder path",
    loadLabel: "Check CLI",
    note: "For local video files or folders. Workers and subtitle languages apply; item limit is not used.",
    fileName: false,
    itemLimit: null,
    threads: { label: "Subtitle workers", defaultValue: 8, min: 1, max: 50 },
    subtitles: true,
  },
};

export function getToolConfig(tool) {
  return TOOL_CONFIG[tool] || TOOL_CONFIG.ytdlp;
}

# Gesture Extension — Architecture & Invariants Reference

> **Canonical Living Tree Note**: `/Users/huy/data/note/concepts/gesture-extension-master-tree.md`  
> **Verified Commit**: `0b843304843f1297cd0044a0a0cd51aec62fd146`  
> **Status**: `ACTIVE` (Synced with current verified baseline)  

This file serves as the portable in-repo anchor for AI agents and maintainers across different environments (local, remote CI, container).

---

## 1. System Topology
- **Isolated World** (`dist/content-bundle.js`): Content script, gestures, text selection, subtitle controller.
- **Main World** (`dist/page-api-bundle.js`): Page-level DOM hooks, YouTube `#movie_player` and VideoJS integration.
- **IPC Bridge**: Bi-directional communication via `window.postMessage` validated with `fvp-page-bridge` source token.

## 2. Core Architectural Invariants (Non-Negotiable)
1. **Subtitles & ASR Streaming**:
   - Prefer Timedtext full transcript (`timedtext-source.js`) over HTML5 streaming `track.cues`.
   - Never mutate `track.mode` in `video.textTracks` (breaks native ASR pacing).
   - Always retain fallback to `video.textTracks` if Timedtext fails.
2. **Audio & TTS Pre-Buffering**:
   - Synthesize audio ahead of playback (30s-60s) into memory buffer (FIFO queue).
   - Immediately flush and invalidate pending audio buffers on `seeked` or `playbackRate` change.
3. **Zero Runtime Dependencies**:
   - All content bundles must remain standalone without runtime external npm modules.

---

*For detailed historical rationale, decision memory, and future roadmap, refer to the canonical Living Tree Note at `/Users/huy/data/note/concepts/gesture-extension-master-tree.md`.*

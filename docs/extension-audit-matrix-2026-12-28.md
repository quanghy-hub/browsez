# Ma trận Audit theo chuẩn — browsez (2026-12-28)

Tài liệu đối chiếu tổng thể theo [extension-audit-checklist-asvs-l2.md](extension-audit-checklist-asvs-l2.md) (OWASP ASVS 5.0.0 Level 2 + OWASP Browser Extension Cheat Sheet `EXT-1..13` + `BZ-1..7`).

- Nền tảng đã phủ: `gesture`, `homepage`, `reel`, `session`, `pacs`, `shared/pacs-core`, `shared/sync-core`, kits dùng chung (`foundation-kit`, `url-kit`, `storage-kit`, `popup-kit`, `toast-kit`, `offscreen-runtime`, `media-detector`), `shared/worker`, `shared/native-host-reel`.
- Nền commit trước đợt bổ sung: `b896c80` (đã phủ `gesture`, `homepage`, `reel`, `native-host-reel`, `media-detector`, `worker/favicon.js`).
- Đợt bổ sung (working tree, chưa commit): đồng bộ overlay Firefox `gesture`, audit & vá `session`, `pacs`, `shared/pacs-core`, `shared/sync-core`, kits và `shared/worker` (ngoài `favicon.js`), vá 3 điểm nhỏ của delta-fix (`onRestoreClick` `opEpoch`, `job_runner._save_state` fail-closed, test legacy provider secret).

## Phần A — OWASP ASVS 5.0 L2 (tóm tắt theo chương)

| Chapter | Trạng thái | Ghi chú / bằng chứng |
|---|---|---|
| V1 Encoding & Sanitization | Fixed | Không `eval`/`new Function`/`innerHTML` dữ liệu untrusted trên source & `dist/`. `cookieDomainOf`/`cookieUrl` (`session/src/background.cookies.js`) chặn URL parser-confusion; `siteCookieDomains` trim trailing dot; `restoreSite` chuẩn hoá URL/host; `sanitizeFilename` lọc C0/DEL/BiDi, `.`/`..`, tên reserved Windows, cap 200 ký tự; `popup.js` bỏ nội suy selector `querySelector`. |
| V2 Validation & Business Logic | Fixed | `worker/src/index.js` validate body là plain object, `baseRevision`/`profileId`/`groups` (`storage.js`), cap profiles/groups/tombstones/state bytes (`models.js`, `storage.js`), O(N) `Set` cho `pinned`; `sync-core` chặn `force=true` xuyên `409`, giới hạn tổng iteration PBKDF2 khi adopt, validate salt/iv/iterations; `audio.offscreen.js` validate `tabId`/`streamId`/clamp `[0,400]` + single-flight; `homepage` `onRestoreClick` chụp/check `opEpoch` trước fetch; `job_runner._save_state` fail-closed. |
| V3 Web Frontend Security | Pass | MV3 CSP mặc định `script-src 'self'; object-src 'self'` cho `homepage`, `reel`, `session`, `pacs`; `gesture` dùng `script-src 'self' 'wasm-unsafe-eval'; object-src 'self'` (bắt buộc cho Bergamot WASM). |
| V4 API & Web Service | Fixed | `worker/src/index.js` auth trước rate limit; validate method trước khi trừ bucket (`405` không tốn write/app budget); thêm `read:${ip}` budget; `RateLimiter` DO không push/persist khi đã `>= max`; `isRateLimited` cap/FIFO eviction; `429` có `Cache-Control: no-store`. Residual: `auth-fail` `peek→hit` vẫn còn cửa sổ TOCTOU burst; CORS `*` do extension đa-origin/`moz-extension://` UUID. |
| V5 File Handling | Fixed | `worker/src/index.js` `readJsonBody` stream-count qua `getReader()` và cancel ngay khi vượt 2MB; `gesture` `fetchImage` stream cap + magic/MIME; `worker/src/favicon.js` sniff bytes v5 + CSP SVG; `native-host-reel` `resolve_save_dir` + output cap. |
| V6 Authentication | Fixed | `isAuthorized` hash SHA-256 trước `timingSafeEqual` và dùng `env?.SYNC_API_KEY`; `DEFAULT_WORKER_URL = ""` ở `session`/`pacs`; `apiCode` trim check; 401 latch ở `gesture`. |
| V7 Session Management | Fixed | Passphrase raw lưu `chrome.storage.session`; `switchBackups` & `audioTabOverrides` lưu `chrome.storage.session`; `removeSite` dọn `switchBackups[siteId]`; `createSessionTab("incognito")` fail-closed; `switchTabSession` kiểm `tab.incognito === true` và re-check origin trước khi ghi web storage; `pacs/src/background.storage.js` chuyển `world: "ISOLATED"`. |
| V8 Authorization | Fixed | `session/src/background.js` & `pacs/src/background.js`: `isAuthorizedSender` fail-closed (`sender.id`, extension origin cho lệnh đặc quyền, numeric `tab.id`+`frameId` cho content script, `frameId === 0` cho `getPageAudioState`); `getPacsViewerConfig` bỏ tin `message.pageUrl` từ content script; `chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" })`; `audio.offscreen.js` & `content.pacs.js` & `content.audio.js` check `sender`; `platforms/firefoxz/gesture/files/background/service-worker.js` đồng bộ `isOffscreenEngineSender`; `gesture` relay first-contact + ownership theo `frameId` (giữ ngoại lệ harness cho `handleFvpRelay` không truyền `frameId`, không broadcast). |
| V9 Self-contained Tokens | N/A | Không dùng JWT/OAuth token tự chứa; dùng Bearer API code tĩnh. |
| V10 OAuth & OIDC | N/A | Không tích hợp OAuth/OIDC. |
| V11 Cryptography | Fixed | AES-GCM 256-bit, IV 12B, salt 16B, PBKDF2-HMAC-SHA256 600k (legacy 310k đọc tương thích), AAD v4 gắn `appId`/`profileId`/`syncSeq`. `hasSyncEncryptionKey` gồm cả passphrase pending/cached; `decryptCloudProfile` truyền `syncSeq` (chỉ bỏ qua khi user `force=true` hoặc `cloudflareRestoreBackup`); `storedKeyCandidates` check `Object.hasOwn` + `iterations`; `gesture` strip secret cả 2 shape (thêm regression test `pushConfig`). Bergamot WASM/model có SHA-256 pin trong `offline-translation.js`. |
| V12 Secure Communication | Fixed | `sync-core/client.js` `normalizeWorkerUrl` chỉ cho `https://` (hoặc loopback `http://`), từ chối credentials/query/hash/scheme lạ; `getEndpoints` validate + encode segments; `sanitizeHeaderValue` lọc cả C1 `\u0080-\u009F`; `session`/`pacs` `sync-api.js` build URL từ `parsed.origin`, `redirect: "error"`, timeout bao trọn `res.json()`. Residual: SW Chromium `redirect: 'manual'` opaque (`translate-utils.js`); SSRF mù DNS (worker/reel/native). |
| V13 Configuration | Fixed (có lưu ý) | Không `externally_connectable`; `check:manifests` xác nhận 11/11 manifest hợp lệ; `platforms/firefoxz/gesture/files/package-lock.json` đồng bộ `1.6.15`. Lưu ý: `platforms/mobile/versions.json` chưa bump (chỉ bump khi release mobile thật). |
| V14 Data Protection | Mitigated | `chrome.storage.local` của `session`/`pacs` bật `TRUSTED_CONTEXTS` để content script không đọc được API code/key/cookies. Residual: dữ liệu trong `chrome.storage.local` (API code, derived AES key, local key, cookie đã lưu của `session`, `sessions` đồng bộ giữ lại trong `pacs`) không mã hoá at-rest bởi trình duyệt. |
| V15 Secure Coding & Architecture | Fixed / Mitigated | `syncOnPopupOpen` đi qua `runSerializedSync`; `setSyncPassphrase`/`clearSyncPassphrase`/`setPacsTouchScrollSpeed` vào `MUTATING_COMMANDS`; `removeAudioTab` vào `audioMutationQueue`; `switchProfile` ghi `STORAGE_KEY`/`SYNC_PROFILE_KEY`/`SYNC_READY_KEY` nguyên tử; `sendRuntimeMessage` chặn `payload.type` override. Residual: MAIN-world (`content.pacs-main.js`, `page-api`) cùng origin với script trang nên không thể cách ly tuyệt đối khỏi script trang độc hại. |
| V16 Security Logging & Error Handling | Fixed | `worker/src/storage.js` log lỗi corrupt JSON & cô lập lỗi từng app trong cron; `audio.offscreen.js` không trả raw error; `applySession` chỉ đổi `activeSlot` khi thực sự khôi phục dữ liệu; `switchTabSession` log lỗi rollback; `session/src/popup.audio.js` sửa parity `setAudioVolumeDisabled`. |
| V17 WebRTC | N/A | Không dùng WebRTC. |

## Phần B — OWASP Extension Cheat Sheet (`EXT-1..13`)

| Mục | Trạng thái | Ghi chú |
|---|---|---|
| EXT-1 Permissions overreach | Mitigated | `session`/`pacs` dùng `optional_host_permissions`; `pacs/src/background.audio.js` bỏ inject thừa khi volume mặc định; `notifyPacsContentScripts` không inject khi tắt feature; `permissionOriginsForHost` chặn wildcard/host lỗi. Residual: `gesture` & `reel` cần `<all_urls>` theo bản chất extension; `pacs/manifest.json` giữ `unlimitedStorage` và fallback `http://` + `https://` để tương thích site cấu hình. |
| EXT-2 Data leakage | Fixed / Mitigated | `homepage` preview gated theo nguồn chọn; `gesture` strip secret & endpoint; `worker` chỉ gửi hostname favicon khi người dùng cấu hình/chọn. |
| EXT-3 XSS | Pass | `textContent` mặc định; `innerHTML` chỉ dùng markup tĩnh/clear `''`; chặn `javascript:`/`data:`. |
| EXT-4 Insecure communication | Fixed | `normalizeWorkerUrl` & `syncEndpoint` chặn cleartext HTTP ngoài loopback; `redirect: 'error'` ở `session`/`pacs`. |
| EXT-5 Code injection | Pass | 0 `eval(` / `new Function` trên source và `dist/`. |
| EXT-6 Malicious updates | Pass | Không tự cập nhật code ngoài kênh store/CRX3 ký; Bergamot engine + model pin SHA-256. |
| EXT-7 Third-party deps | Pass (có lưu ý) | Mọi `package.json` runtime `dependencies: {}` (0 runtime npm dep). Lưu ý residual: URL curated SVG ở `worker/src/favicon.js` dùng `@latest`/branch động (được kiểm tra magic/SVG + CSP sandbox). |
| EXT-8 Lack of CSP | Pass | MV3 mặc định / `'wasm-unsafe-eval'` tối thiểu cho `gesture`. |
| EXT-9 Insecure storage | Mitigated | Passphrase raw, switch backup, audio overrides ở `storage.session`; `session`/`pacs` bật `TRUSTED_CONTEXTS`. Residual: `storage.local` không mã hoá at-rest (xem V14). |
| EXT-10 Privacy controls | Cần rà soát docs | `shared/apps/session/PRIVACY.md` & `CHROMEWEBSTORE.md` cần cập nhật phiên bản/quyền `unlimitedStorage`; `platforms/firefoxz/homepage/platform.json` & `platforms/firefoxz/reel/platform.json` đang khai `data_collection_permissions.required: ["none"]` — chủ repo cần đối chiếu lại theo chính sách AMO đối với tính năng sync/favicon opt-in. |
| EXT-11 DOM-based data skimming | Pass / Mitigated | Không render secret/API code/cookie vào DOM trang; residual: `toast-kit` ghi light DOM trang (caller không được truyền secret). |
| EXT-12 Prototype-based skimming | Mitigated | `content.pacs-main.js` & `page-api` không giữ secret; `pacs/src/background.storage.js` chuyển `world: "ISOLATED"`; `content.pacs-main.js` giữ `noopener`/`noreferrer` khi rewrite `window.open` và bỏ `__ssOriginal`. Residual: script trang cùng MAIN world vẫn có thể gọi/override global trước khi script chạy. |
| EXT-13 Insecure message passing | Fixed | Đã vá `sender` checks toàn bộ ở `session`, `pacs`, `audio.offscreen.js`, `content.pacs.js`, `content.audio.js`, và `firefoxz/gesture/files/background/service-worker.js`. |

## Phần C — Điểm riêng browsez (`BZ-1..7`)

- `BZ-1`: Pass (giữ nguyên bất biến từ `b896c80`).
- `BZ-2`: Fixed (bổ sung `cloudSitesMatch` gồm volumes, `cloudflarePushOnce` surface `inspected.error`, không giữ `force=true` xuyên `409`, `NEEDS_CONFIRMATION` kích hoạt backoff, `worker` clamp timestamp tương lai và chuẩn hoá trước `mergeDeletedMaps`).
- `BZ-3`: Fixed (bổ sung `MUTATING_COMMANDS`, `audioMutationQueue`, `syncOnPopupOpen` qua `runSerializedSync`, `switchProfile` ghi nguyên tử; `storage-kit` `updateConfig` vẫn giữ residual không có CAS liên-realm như `gesture`).
- `BZ-4`: Fixed (bổ sung `job_runner._save_state` fail-closed).
- `BZ-5`: Fixed / Mitigated (từ `b896c80`, DNS residual).
- `BZ-6`: Pass (`gen-globals.mjs` khớp hoàn toàn).
- `BZ-7`: Pass (mọi gate chạy qua `test-apps.mjs` trong `dist/`).

## Giới hạn còn lại (ngoài phạm vi vòng này)

1. Chưa kiểm thử runtime trên trình duyệt thật (Chromium/Firefox/Kiwi: `speechSynthesis`, `sender.frameId`, `setAccessLevel("TRUSTED_CONTEXTS")`, `redirect: "error"`, DNS thật, SW suspend/resume).
2. `worker`: `auth-fail` `peek→hit` vẫn còn TOCTOU burst nhỏ; `CORS: *`; `backup` cron vẫn đọc `state.v1.json` để xác định `backupATimeZone` trước khi check giờ.
3. `sync-core`: chưa có monotonic sync epoch toàn cục cho mọi async commit trong `sync-orchestration` (đã giảm thiểu lớn bằng `runSerializedSync`); `normalizeUrl` trong `url-kit` chưa khoá cứng scheme để tránh gãy caller cũ (các caller nhạy cảm đều kiểm `isHttpUrl`).
4. `session`/`pacs`: `pacs/manifest.json` giữ `unlimitedStorage`; `PRIVACY.md`/`CHROMEWEBSTORE.md` & `data_collection_permissions` của Firefox chờ chủ repo duyệt nội dung trước khi publish store.
5. `storage.local` at-rest không mã hoá; SSRF mù DNS ở Worker/SW/native tools; `chrome.storage` thiếu CAS liên-realm.

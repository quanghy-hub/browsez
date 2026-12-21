# Browsez — kiến trúc và luồng dữ liệu

Tài liệu này là mốc kiến trúc ở cấp repo: hình thù tổng thể và các luồng dữ liệu chạy qua nhiều app. Chi tiết nội bộ của `gesture` (hai world, phụ đề, page bridge) nằm ở [shared/apps/gesture/docs/ARCHITECTURE.md](../shared/apps/gesture/docs/ARCHITECTURE.md); file đó giữ nguyên thẩm quyền cho phần gesture.

## 1. Hình thù

- Mỗi app một nguồn code: `shared/apps/<app>/` (`gesture`, `homepage`, `pacs`, `reel`, `session`).
- Khác biệt theo nền tảng chỉ nằm ở `platforms/<platform>/<app>/`: `platform.json`, `files/`, `tests/`.
- `dist/<platform>/<app>/` là output build. Helium và Firefox nạp từ đây. Không sửa tay.
- Kit dùng chung ở `shared/`: `sync-core/`, `storage-kit/`, `popup-kit/`, `media-detector/`, `offscreen-runtime/`, …
- Một Cloudflare Worker duy nhất ở `shared/worker/` phục vụ mọi app qua `appId` trong đường dẫn. Một bucket R2 (`extension-sync`).

## 2. Ranh giới bảo mật

Ba ranh giới quyết định phần còn lại của tài liệu. Mô hình mối đe doạ đầy đủ ở [SECURITY.md](SECURITY.md).

1. **Trang web là untrusted.** Content script chạy trong trang nhưng không được để trang điều khiển extension: sự kiện do script sinh ra (`isTrusted === false`) bị bỏ, và chỉ top frame được mở/đóng tab.
2. **Service worker của extension có nhiều quyền hơn trang.** Mọi URL do trang gửi lên đều phải kiểm tra lại trước khi dùng (ví dụ `isAllowedImageUrl` cho OCR).
3. **Cloud chỉ là nơi trung chuyển.** Nó không giữ khoá của người dùng. `session`/`pacs` đẩy envelope `enc:v4`; `homepage`/`gesture` đẩy plaintext (xem [SECURITY.md](SECURITY.md) mục 3.3).

## 3. Luồng dữ liệu: sửa link newtab → thiết bị khác

### 3.1. Tổng quan

```
[tab A: sửa link]
   → state.saveData()                      (src/newtab/state.js)
   → saveAppData()                        (src/newtab/storage.js)   ← merge-on-write
   → chrome.storage.local                 → tab khác: applyExternalChanges()
   → scheduleAutoSync()                   (src/newtab/sync-controller.js)
   → PUT /sync/homepage/state             (src/newtab/sync-api.js)
   → Worker: writeState()                 (shared/worker/src/storage.js)
   → R2: apps/homepage/state.v1.json      ← CAS theo ETag + tombstone
   → [tab B: pull] GET → applyRemoteState → saveData({skipAutoSync:true})
```

### 3.2. Ghi cục bộ: merge-on-write

Mỗi tab giữ state trong RAM. Ghi thẳng cả blob RAM xuống storage sẽ xoá mất thứ tab khác (hoặc điện thoại) vừa lưu. Nên `saveAppData` trong [storage.js](../shared/apps/homepage/src/newtab/storage.js) **đọc lại trước khi ghi**:

1. `storage.get(MERGE_BEFORE_WRITE_KEYS)` — `links`, `groups`, `deletedMap`, `deletedGroupsMap`, `groupsCreatedMap`.
2. `mergeDeletedMaps` hợp nhất tombstone, giữ timestamp mới nhất, cắt entry cũ hơn TTL 90 ngày (cùng TTL với worker).
3. `mergeLinkLists` hợp nhất link theo `_id`: bản có `updatedAt` mới hơn thắng; link chỉ một bên có thì giữ; link đã có tombstone (`ts >= updatedAt`) bị loại nên xoá không bị hồi sinh.
4. Group chỉ sống nếu tombstone không mới hơn lần tạo (`isGroupAlive`), nên group tạo ở tab khác không mất, group đã xoá không quay lại.
5. `storage.set(...)` ghi đè một lần, kèm `lastWriter: { id, seq }`. Sau khi ghi, state RAM được gán bằng đúng giá trị vừa ghi để lần sau không merge lại chính nó.
6. Ghi lỗi (quota, storage không có) trả `{ ok: false, error }`; không được coi là thành công.

Hai tab cùng sửa một link thì kết quả là hợp của hai lần ghi, không phải bản cuối thắng. Đây là chủ ý: mất link tệ hơn giữ cả hai.

Ghi lỗi vì hết quota thì `saveData` thử lại một lần sau khi bỏ cache favicon của link đã xoá; vẫn lỗi thì báo qua `onSaveError` chứ không im lặng.

Cùng máy, khác tab: `chrome.storage.onChanged` gọi `applyExternalChanges` trong [state.js](../shared/apps/homepage/src/newtab/state.js). Hàm này bỏ qua thay đổi do chính tab mình ghi (`lastWriter.id`), và **merge** chứ không thay: một tab mở sau mà save trước không được làm rơi link tab này vừa thêm.

### 3.3. Đẩy lên Cloudflare

`saveData` gọi `scheduleAutoSync`. Luật:

- Delay mặc định 5 s, kẹp trong 1 s – 3600 s theo cấu hình.
- Tab đang ẩn thì hoãn: không đẩy khi `document.visibilityState === 'hidden'`, hẹn lại.
- `pendingEpoch` tăng mỗi lần có thay đổi chưa xác nhận, nên lần push sau ghi đè lần trước chứ không xếp hàng.
- Chưa `syncReady` thì `bootstrapCloud()` chạy trước.

`pushCloudflareState` trong [sync-api.js](../shared/apps/homepage/src/newtab/sync-api.js):

- `PUT` kèm `baseRevision` = revision đang biết. Worker so `baseRevision` với revision hiện có; lệch là `409`.
- `409` → `GET` bản mới nhất → `mergeLocalAddsIntoRemote` (thêm link/group của máy này vào bản cloud, tombstone của cả hai bên thắng) → `PUT` lại.
- Vẫn `409` → trả `{ syncConflict: true }`, client đặt `syncPending` và thử lại sau 3 s.

`PUT` không có `baseRevision` thì client tự `GET` trước rồi merge, dùng cho lần push đầu.

### 3.4. Worker: merge và CAS

`writeState` trong [worker/src/storage.js](../shared/worker/src/storage.js):

1. `readState` để lấy state hiện tại và `_etag`.
2. Kiểm tra `profileId` (`APP_ID_PATTERN`) và từ chối profile `session` dạng plaintext.
3. Hợp nhất tombstone (`deletedMap`, `deletedGroupsMap`, `groupsCreatedMap`), prune theo TTL 90 ngày.
4. Group: danh sách của client thắng thứ tự khi request có `baseRevision` hoặc `orderUpdatedAt` mới hơn; group bên kia có mà bên này thiếu thì nối vào cuối, nên không bên nào bị mất.
5. `revision = existing.revision + 1`.
6. Ghi R2 với `onlyIf`: `etagMatches` khi object đã tồn tại, `If-None-Match: *` khi chưa. R2 trả `null` (không throw) khi precondition sai — đó là tín hiệu "có người ghi trước", và worker trả `409`.
7. Ghi state xong mới chạm backup (`maybeRotateBackupB`, `maybeRunScheduledBackupA`). Backup lỗi không làm hỏng lần ghi state, vì client sẽ retry và ăn `409`.

Backup `a` là snapshot theo ngày: cron hằng giờ (`0 * * * *`) và mỗi lần ghi state đều thử, nhưng chỉ ghi khi đã sang ngày mới trong timezone đã cấu hình. `backup-b` là bản trước đó. Không có route để client ghi backup, nên client không đè được snapshot ngày.

### 3.5. Kéo về thiết bị khác

Trong [sync-controller.js](../shared/apps/homepage/src/newtab/sync-controller.js):

- Lúc mở tab: pull ngay, trừ khi có tab khác vừa pull trong 15 s (`STARTUP_PULL_MIN_MS`) và không có thay đổi đang chờ.
- Tab đang hiện: pull mỗi 60 s (`AUTO_RESTORE_INTERVAL_MS`). Quay lại tab thì pull ngay, cách nhau tối thiểu 5 s (`VISIBLE_PULL_MIN_MS`).
- Trước khi pull, `flushPendingPush()` đẩy hết thay đổi chưa lên cloud, để bản cloud không ghi đè dữ liệu chưa đẩy.
- Chỉ áp dụng khi `remoteRevision > localRevision`; rồi `applyRemoteState` (ghi revision, import state) và `saveData({ skipAutoSync: true })` — chính là đường merge-on-write ở 3.2, nên hai tab cùng pull không nhân đôi dữ liệu.
- Cloud ở cùng hoặc thấp revision hơn thì **giữ** revision local. Nhận một revision nhỏ hơn (worker/bucket bị reset) sẽ để dữ liệu cloud cũ ghi đè lên dữ liệu mới ở lần sau.
- Đóng/reload tab thì `pagehide` flush lần push đang chờ. Không kịp thì cờ `syncPending` đã ghi từ `saveData` làm lần mở sau push trước khi pull.
- Restore từ backup là thao tác khác: bấm hai lần trong 8 s (`RESTORE_CONFIRM_MS`), và ghi đè lên mọi thiết bị.

Điểm cần nhớ: **không có server-side auth theo người dùng**. `appId` và token là cố định, nên "thiết bị khác" ở đây là thiết bị khác của cùng một người. Xem [adr/0001-single-user-sync.md](adr/0001-single-user-sync.md).

## 4. Vòng đời video floating (gesture)

Video floating không phải một player mới. Nó **di chuyển chính thẻ `<video>` của trang** vào `#fvp-wrapper`, giữ nguyên âm thanh, tiến trình và phụ đề, rồi trả lại đúng chỗ cũ khi đóng. Vì vậy mọi bước dưới đây đều phải trả node về chỗ cũ, không được tạo node mới.

### 4.1. Float

`float` trong [video-lifecycle.js](../shared/apps/gesture/content/video-floating/video-lifecycle.js):

1. Lưu `ctx.origPar` và `ctx.ph` (placeholder) để biết đường về.
2. `moveNode` đưa video vào wrapper; presentation (kích thước, tỉ lệ, transform) được capture trước khi đổi.
3. Nếu video chưa có source, xin `detector.getVideoSourceCandidate`; HLS/`.m3u8` đi qua page world (`fvp-page-attach-hls`), còn lại gán thẳng `video.src`.
4. Bind sự kiện, render thanh tiến trình, chạy vòng cập nhật.

### 4.2. Handoff của feed (3000 ms)

Feed dọc (TikTok, Facebook Reels) chỉ giữ một video trên màn hình; các clip cạnh bên được preload và đỗ ngoài khung. Khi người dùng tự vuốt sang clip kế, feed **tự dừng** video đang float: nó `pause` hoặc `emptied`.

Cuộn không tạo user activation, nên không thể dùng `navigator.userActivation` để phân biệt "người dùng bấm play" với "feed tự chuyển". Cách nhận biết nằm ở `isFeedHandoff` trong [media/auto-sync.js](../shared/apps/gesture/content/video-floating/media/auto-sync.js):

- `onFloatedVideoStopped` ghi `floatedStoppedAt` khi chính `ctx.curVid` bị `pause`/`emptied`.
- `isFeedHandoff()` = video đang float đang `paused` **và** `performance.now() - floatedStoppedAt < FEED_HANDOFF_MS`, với `FEED_HANDOFF_MS = 3000`.
- Quyết định trễ 80 ms sau sự kiện `play`/`playing`, vì feed có thể dừng clip cũ *sau* khi đã start clip mới.

Trong cửa sổ 3000 ms đó, clip mới được coi là "cùng một lần xem" và được float tiếp, không cần user activation.

### 4.3. Chuyển clip khi đang float

Wheel trên shell không tạo user activation, nên `advanceHostFeed` trong [video-switcher.js](../shared/apps/gesture/content/video-floating/video-switcher.js) làm việc khác: nó **bấm chính nút next/prev của feed** (`[data-e2e="feed-navigation-next"]` / `-prev`), rồi chờ:

1. `cancelFeedFollow()` huỷ lần theo dõi trước.
2. Nghe `play`/`playing` ở capture trên `window`, bỏ qua video trong `#fvp-wrapper` và video đã rời DOM.
3. Video mới phát → `stop()` (dọn listener + timer) rồi float sau 80 ms.
4. Không có gì phát trong `FEED_FOLLOW_TIMEOUT_MS = 3000` → `stop()`.
5. `stop` được gán vào `ctx.cancelFeedFollow` để chỗ khác huỷ được.

### 4.4. Restore

`restore()` trong [video-lifecycle.js](../shared/apps/gesture/content/video-floating/video-lifecycle.js) là đường thoát duy nhất, và việc đầu tiên nó làm là:

```js
ctx.cancelFeedFollow?.();
```

Lý do: một lần follow TikTok còn treo sẽ bắn `play` vài giây sau đó. Không huỷ, nó sẽ float một video mới **sau khi** người dùng đã đóng hộp — đúng lúc họ không còn chờ gì.

Sau đó restore: dừng progress loop, unbind video, huỷ RAF seek và timer transition (`transitionTimer`), reset cờ switch/seek, `fvp-page-destroy-hls` cho page world, trả iframe hoặc `restoreNode(ctx.curVid, ctx.origPar, ctx.ph)` + `restoreVideoPresentation`, rồi dọn wrapper và các biến `videoSequence`, `zoomIdx`, `rotationAngle`.

Bất biến: **mỗi lần float phải có đúng một lần restore**. `restoreNode` trả node về placeholder gốc; bỏ qua bước này là video biến mất khỏi trang.

## 5. Luồng tải và cache favicon (homepage)

### 5.1. Thứ tự phân giải trên Chromium

Cả nguồn `chrome` lẫn `google` đều dùng chung `faviconCache` (`chrome.storage.local`, key `favicon:<origin>[/<segment>]`, TTL 14 ngày):

1. **Cache hit (`dataUrl` hoặc `resolvedUrl` còn hạn)**: gán thẳng `img.src` ở frame đầu với `img.decoding = 'sync'`, không lên lịch `queueIdleTask`.
2. **Cache miss — `fetchFaviconDataUrl()`** (chỉ gọi các origin có trong `host_permissions` và `_favicon/` same-origin):
   - Nguồn `chrome`: `knownUrl` (Gmail/Keep) → `_favicon/` cục bộ (< 10 ms) → rơi về `<img>` `/favicon.ico` (+ `/favicon.svg`, `/favicon.png`, `/apple-touch-icon.png` cho host private/LAN) → `icon.horse` (chỉ host public, timeout 3 s).
   - Nguồn `google`: `knownUrl` (Gmail/Keep) → `_favicon/` cục bộ (< 10 ms) → Google S2 (`sz=128`) → `icon.horse` (timeout 3 s) → rơi về `<img>` `/favicon.ico` (+ đường dẫn gốc phụ cho host private/LAN).
   - Host private/LAN (`localhost`, `*.local`, `*.lan`, `*.home`, `*.internal`, `*.arpa`, single-label, dải IPv4/IPv6 private): **tuyệt đối không** gửi hostname ra Google S2 hay `icon.horse`, và trên Chromium không `fetch()` thẳng origin nội bộ.
3. **Lưu cache**:
   - Phản hồi `fetch()` hợp lệ (kể cả `_favicon/` same-origin) được lưu thành base64 `dataUrl`.
   - Phản hồi chỉ tải được qua `<img>` (origin ngoài `host_permissions`) lưu `resolvedUrl` để lần mở sau không lặp lại chuỗi fallback; nếu sau này `onerror` thì tự re-probe 1 lần trước khi ghi fallback ngắn hạn (`FAVICON_RETRY_TTL = 30 phút`).
   - Bump `FAVICON_FALLBACK_VERSION` (hiện tại `7`) mỗi khi đổi chiến lược phân giải để các entry `fallback` / `resolvedUrl` cũ tự nâng cấp thay vì kẹt 14 ngày.

### 5.2. Các bẫy thực tế đã gặp và bất biến bắt buộc

1. **Helium trả `_favicon/` không có `Content-Type` (`ct=null`, `blob.type === ""`)**:
   - Nếu đọc thẳng qua `FileReader.readAsDataURL(blob)`, kết quả là `data:application/octet-stream;base64,...` và bị lọc mất bởi `dataUrl.startsWith('data:image/')`.
   - **Bất biến**: `normalizeImageBlob()` trong [favicon-fetch.js](../shared/apps/homepage/src/newtab/favicon-fetch.js) phải sniff magic bytes (`PNG`, `JPEG`, `GIF`, `ICO`, `WebP`, `SVG`) trước khi gọi `FileReader`.
2. **Không `fetch()` origin ngoài `host_permissions`**:
   - Gọi `fetch()` tới trang tuỳ ý (vd. `cme.bvhungvuong.vn`, `127.0.0.1:8384`) chỉ sinh lỗi CORS trên `helium://extensions`.
   - **Bất biến**: `getFaviconCandidates()` trên Chromium chỉ trả `knownUrl` / Google S2 / `icon.horse`; origin site luôn tải qua `<img>` (`getDirectFaviconFallbacks()`).
3. **Không chặn cứng `_favicon/` ở `<= 16×16` và không dùng header PNG 16×16 chung cho non-Google**:
   - Thăm dò globe placeholder thật của trình duyệt 1 lần/phiên qua `http://favicon-probe.invalid/` (cục bộ, ~10 ms) để phân biệt đúng globe placeholder vs icon 16×16 thật.
   - `iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9h` khớp mọi PNG 16×16, nên chỉ dùng check lỏng cho endpoint Google S2 / `gstatic.com/faviconV2`; nguồn khác chỉ so signature globe riêng `AAACiElEQVQ4EaVTzU8TURCf2tJu`.
4. **`icon.horse` có thể treo tới timeout** (đo thực tế trên `dichvucong.gov.vn`, `htql.ctump.edu.vn`, `dash.domain.digitalplat.org`):
   - **Bất biến**: luôn đặt `_favicon/` cục bộ trước `icon.horse` và giới hạn timeout Chromium `3000 ms`.
5. **Tách riêng `google.com/s2/favicons` khỏi subdomain của Google (`keep.google.com`, `drive.google.com`)**:
   - `isGoogleFaviconUrl()` phải kiểm tra `hostname` + `pathname`, không dùng `url.includes('google.com')`.
   - `keep.google.com` (`/favicon.ico` trả HTML rỗng, Google S2 trả 404) dùng `getKnownFaviconUrl()` (`https://ssl.gstatic.com/keep/icon_2020q4v2_128.png`).
6. **Selector DOM và đa tile cùng key**:
   - Dùng `getMatchingFaviconImages(key)` (lọc `node.dataset.faviconKey === key`) thay vì ghép chuỗi vào `querySelectorAll`, và giữ `node.dataset.faviconTitle` riêng từng tile.
7. **Thứ tự vẽ đồng loạt**:
   - Dùng `img.decoding = 'sync'` và nâng cấp `resolvedUrl` cũ (chưa có `dataUrl`) trong nền mà không nháy chữ cái.

### 5.3. Cách kiểm chứng nhanh trên Helium thật

Unit test Node mock `FileReader` không bắt được lỗi `blob.type === ""` của `_favicon/`. Khi sửa luồng favicon, kiểm tra thêm bằng Helium headless với profile tạm (`mktemp -d`), nạp `dist/chromez/homepage` và gọi `fetchFaviconDataUrl` thật trên `_favicon/` (`http://favicon-probe.invalid/`), `drive.google.com`, `keep.google.com` để xác nhận trả `data:image/png;base64,...` và không có lỗi CORS/console.

## 6. Nơi đọc tiếp

- Mô hình mối đe doạ và xử lý sự cố: [SECURITY.md](SECURITY.md)
- Phát hành, tag, rollback: [RELEASE.md](RELEASE.md)
- Vì sao sync chỉ một người dùng: [adr/0001-single-user-sync.md](adr/0001-single-user-sync.md)
- Quy ước repo, lệnh build/test: [AGENTS.md](../AGENTS.md), [README.md](../README.md)
- Gesture: hai world, IPC, phụ đề: [shared/apps/gesture/docs/ARCHITECTURE.md](../shared/apps/gesture/docs/ARCHITECTURE.md)

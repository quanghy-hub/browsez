# Bảo mật — mô hình mối đe doạ

Tài liệu này mô tả những gì extension chống, những gì cố tình không chống, và phải làm gì khi có sự cố. Mọi mục đều trỏ tới file thật trong repo; sửa hành vi thì sửa cả tài liệu này.

## 1. Phạm vi và tài sản cần bảo vệ

- Dữ liệu newtab: danh sách link, nhóm, profile (`homepage`).
- Cấu hình `gesture`, gồm cả `apiServices.providers.*.apiKey` (key OCR/dịch của người dùng).
- Snapshot cookie/localStorage của `session`, `pacs` và âm lượng theo domain.
- Cookie trình duyệt mà native host đọc hộ (`reel`).
- `SYNC_API_KEY` của Cloudflare Worker và khoá ký CRX của từng extension mobile.

Mối đe doạ trong phạm vi:

- Trang web độc (kể cả iframe bên thứ ba) tìm cách mượn quyền extension.
- Kẻ lấy được `SYNC_API_KEY` hoặc file `*.pem`.
- Người dùng khác trên cùng máy đọc file tạm của native host.

Ngoài phạm vi: mã độc chạy cùng UID người dùng, kẻ có quyền root, và trang web đọc chính DOM của nó (extension không phải sandbox cho nội dung trang).

Không app nào khai báo `externally_connectable`, nên trang web không gọi thẳng được vào extension. Chúng chỉ nói chuyện với content script qua DOM event và `window.postMessage`.

## 2. Trang web là untrusted

### 2.1. Sự kiện tổng hợp (`isTrusted`)

Trang có thể `dispatchEvent(new MouseEvent('contextmenu'))` để mượn quyền extension mà mở tab, đóng tab hay điều hướng. Trình duyệt đánh dấu thao tác thật bằng `event.isTrusted === true`.

- Bộ lọc nằm ở `isUserEvent` trong [gesture-utils.js](../shared/apps/gesture/content/gestures/gesture-utils.js), dùng bởi [desktop.js](../shared/apps/gesture/content/gestures/desktop.js) và [mobile.js](../shared/apps/gesture/content/gestures/mobile.js).
- Chỉ chặn đúng giá trị `false`; môi trường không cung cấp `isTrusted` (frame giả lập, test cũ) giữ nguyên hành vi.
- Cờ `gestureUtils.allowSyntheticEvents` chỉ dành cho harness test. Build phát hành không bao giờ bật cờ này.

### 2.2. Chỉ top frame được đổi tab

Mở/đóng tab là quyền của tab, không phải của từng frame. Nếu không chặn, một iframe quảng cáo có content script sẽ đóng tab người dùng hoặc mở tab dưới danh nghĩa trang chủ.

- `isTopFrameSender` trong [message-handlers.js](../shared/apps/gesture/background/message-handlers.js) chặn `openTab` và `closeCurrentTab` khi `sender.frameId !== 0`.
- `captureVisibleTab` từ chối mọi frame khác frame chính.
- Message từ extension page không có `frameId`, nên vẫn đi qua như trước.
- `openTab` chỉ nhận `http`/`https`. Mở `data:`, `file:`, `chrome:` qua extension sẽ vượt chặn điều hướng top-level của trình duyệt.
- Download chỉ nhận `data:image/...`, không nhận `data:text/html`.
- Cầu nối giữa hai world (`fvp-page-bridge`) chỉ giữ message có đúng source token, và cờ do trang đặt không bật được chế độ mute.

Test hồi quy: [privilege-guards.test.js](../shared/apps/gesture/tests/privilege-guards.test.js).

### 2.3. OCR không được thành SSRF mù

Service worker của `gesture` có `<all_urls>`. Nếu nhận URL ảnh tuỳ ý từ trang, một thẻ `<img src="http://127.0.0.1:8080/admin">` sẽ khiến extension tải trang nội bộ rồi POST byte lên `api.ocr.space`.

- `isAllowedImageUrl` trong [ocr-api.js](../shared/apps/gesture/background/api-services/ocr-api.js) chỉ nhận `http:`/`https:` và chặn mọi đích nội bộ: loopback (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`), RFC1918 (`10/8`, `172.16/12`, `192.168/16`), CGNAT (`100.64/10`), link-local (`169.254/16`, gồm `169.254.169.254`), IPv6 unique-local/link-local (`fc00::/7`, `fe80::/10`), `*.local`, và cả dạng số mà trình duyệt vẫn hiểu là IPv4 (`127.1`, `2130706433`).
- Kiểm tra hai lớp: [message-handlers.js](../shared/apps/gesture/background/message-handlers.js) chặn trước khi tải byte nào, rồi `fetchImageBlob` kiểm tra lại **URL cuối cùng sau redirect** trước khi đọc body.
- Ảnh bị giới hạn 8 MB (`content-length` khai báo và kích thước thật) và timeout 15 s.
- Request ảnh dùng `credentials: 'omit'`, `cache: 'no-store'`, `referrerPolicy: 'no-referrer'`.

## 3. Vận chuyển sync

### 3.1. Bắt buộc https

- `homepage`: `isValidWorkerUrl` trong [cloudflare-sync.js](../shared/apps/homepage/src/newtab/cloudflare-sync.js) chỉ nhận `https:` với hostname thật; `http://localhost` và `http://127.0.0.1` được giữ cho `wrangler dev`. URL có username/password bị từ chối.
- `session`, `pacs`: `syncEndpoint` trong [background.sync-api.js](../shared/apps/session/src/background.sync-api.js) ném lỗi khi scheme không phải `https:`, trừ localhost.
- `gesture`: `normalizeWorkerUrl` trong `shared/apps/gesture/shared/cloudflare-sync-state.js` trả `''` cho URL không hợp lệ, để client báo thiếu URL thay vì gửi token đi.

Lý do: `workerUrl` nhận `Authorization: Bearer <API code>` và payload, nên đường truyền rõ nghĩa là lộ cả hai.

### 3.2. Envelope `enc:v4` và AAD

`session`, `pacs` không đẩy plaintext. Blob được mã hoá AES-GCM-256, bọc trong envelope chuỗi (xem [crypto.global.js](../shared/sync-core/crypto.global.js)):

```
enc:v4:p.<iterations>.<salt>.<syncSeq>.<iv>.<ciphertext>   # chế độ passphrase
enc:v4:k.<syncSeq>.<iv>.<ciphertext>                        # chế độ khoá cục bộ
```

AAD (`additionalData`) là `browsez-sync-v4|<appId>|<profileId>|seq:<syncSeq>`. Nhờ vậy một blob lấy từ object này không dùng lại được ở chỗ khác: đổi `syncSeq` (replay), đổi `profileId` (máy khác) hay đổi `appId` (app khác) đều làm giải mã thất bại. `syncSeq` chỉ tăng.

Worker cũng từ chối profile session dạng plaintext (`isPlaintextSessionProfile` trong [storage.js](../shared/worker/src/storage.js)).

### 3.3. Phần dữ liệu **không** được mã hoá

Nói thẳng để không ai yên tâm nhầm:

- `homepage` đẩy danh sách link dạng plaintext. Ai có token và URL Worker thì đọc được.
- `gesture` đẩy `normalizeConfig(config)` — tức là gồm cả `apiKey` của provider dịch/OCR — dạng plaintext.

Vì thế token và HTTPS là ranh giới bảo vệ duy nhất cho hai app này. Chỉ `session`/`pacs` có thêm lớp E2EE.

## 4. Cloudflare Worker: một token, dùng cho một người

[worker/src/utils.js](../shared/worker/src/utils.js) so `Authorization: Bearer` với `env.SYNC_API_KEY` theo kiểu timing-safe, độ dài phải khớp. `env.SYNC_API_KEY` rỗng thì mọi request bị 401.

Đây là **lựa chọn cho cá nhân, không phải multi-tenant**. Giới hạn phải nói rõ:

- Chỉ có **một** giá trị `SYNC_API_KEY`. Không có tenant, không có user, không có khoá theo thiết bị.
- `appId` do client đặt trong URL; ai có token cũng đọc/ghi được **mọi** `appId` trong bucket `extension-sync`.
- Mọi máy cài cùng một extension dùng chung **một** object `apps/<appId>/state.v1.json`. Hai người dùng cùng token sẽ ghi đè lên nhau; `profiles` chỉ là khoá bên trong object đó, không phải ranh giới cách ly.
- Xoay `appId` không mua thêm gì: rate limit theo IP đứng trước bước xác thực và có budget riêng cho write, không nhắc `appId`.

Xem quyết định và điều kiện xem lại ở [adr/0001-single-user-sync.md](adr/0001-single-user-sync.md).

Chặn lạm dụng đang có: 10 lần sai token mỗi phút mỗi IP, 60 request mỗi phút mỗi IP+`appId`, 30 write mỗi phút mỗi IP. Backup chỉ ghi được bằng cron hoặc sau một lần ghi state; client không có route ghi backup nên không đè được snapshot ngày.

## 5. Khoá ký CRX

- Nguồn khoá: biến `BROWSEZ_CRX_KEY_<TÊN>` (CI secret, nội dung PEM) hoặc file `<name>.pem` trong `BROWSEZ_CRX_KEY_DIR` (mặc định `~/.config/browsez`). Logic ở [pack-crx.mjs](../shared/scripts/pack-crx.mjs).
- Khoá **không bao giờ** vào repo: `.gitignore` chặn `*.pem`, `*.key`, `*.crx`. Không dán PEM vào prompt, issue, log hay commit.
- Extension ID = 16 byte đầu của `sha256(public key DER)`. Khoá là danh tính extension. Đổi khoá là đổi ID, và điện thoại coi đó là extension mới.
- `pack-mobile.mjs` chỉ tự tạo khoá khi chạy local, không phải CI, và chỉ khi extension chưa được ghim ID. CI luôn thất bại thay vì tạo khoá mới.
- ID đã phát hành bị ghim trong [crx-ids.json](../platforms/mobile/crx-ids.json); lệch là build dừng.
- Prebuild của từng app chỉ nhận whitelist biến môi trường (`PATH`, `HOME`, `TMPDIR`, `SOURCE_DATE_EPOCH`), nên `BROWSEZ_CRX_KEY_*` không lọt sang bundler hay CLI bên thứ ba.

## 6. Native host của Reel

- Manifest chỉ cho đúng extension của mình gọi: `allowed_extensions` và `allowed_origins` trong [com.best.ytdlp.json](../shared/native-host-reel/com.best.ytdlp.json).
- File cookie mỗi request một file riêng, tạo bằng `os.open(..., O_CREAT|O_EXCL|O_NOFOLLOW, 0o600)` trước khi ghi byte đầu tiên, nên không có khoảng thời gian file đọc được bởi user khác. Bản copy cho process thứ hai cũng 0600. Tool đọc xong thì tự xoá; file mồ côi bị dọn sau 24 h. Xem [cookie_jar.py](../shared/native-host-reel/cookie_jar.py).
- Thư mục cache và thư mục log là 0700, log là 0600 (`ensure_private_dir`, `log_event` trong [runtime.py](../shared/native-host-reel/runtime.py)).
- Cookie chỉ được xuất cho **site gốc** của URL được yêu cầu: cần ít nhất 2 label (`is_site_hostname` trong [url_tools.py](../shared/native-host-reel/url_tools.py)), vì root của một label đơn (`localhost`, `com`) sẽ khớp với mọi host dưới label đó. Danh sách public suffix (`co.uk`, `com.vn`, …) và shared hosting (`github.io`, `workers.dev`, …) được xử lý riêng.
- URL hợp lệ chỉ là `http`/`https` với hostname từ 2 label trở lên.
- Cookie không rời khỏi máy: file tạm chỉ đưa cho `yt-dlp`/`mpv` chạy cùng máy, và bị xoá ngay sau đó.

## 7. Khi có sự cố

### 7.1. Lộ `SYNC_API_KEY`

1. Đổi secret: `cd shared/worker && npx wrangler secret put SYNC_API_KEY` (đặt giá trị mới, dài, ngẫu nhiên).
2. Cập nhật **API Code** trên mọi máy: Homepage → Settings, popup Session/Pacs, popup Gesture. Máy chưa cập nhật sẽ nhận 401 và không đẩy được gì.
3. Coi dữ liệu đã lộ: link newtab và config gesture (gồm `apiKey` provider) nằm plaintext trong R2. Xoay luôn key provider ở phía nhà cung cấp.
4. Đọc lại `apps/<appId>/state.v1.json` và `backup-a.v1.json` trong bucket `extension-sync` để xem có object lạ.
5. Snapshot `session`/`pacs` vẫn là `enc:v4`, không giải mã được nếu không có passphrase. Vẫn nên đổi passphrase sync nếu nghi ngờ.

### 7.2. Lộ file `*.pem`

Khoá ký không thu hồi được. Coi như mất ID extension.

1. Sao lưu những gì còn lại, ghi lại thời điểm lộ.
2. Kiểm tra asset đã phát hành: `SHA256SUMS.txt` của release phải khớp file thật. Asset không khớp là build giả.
3. Tạo cặp khoá mới, sửa `platforms/mobile/crx-ids.json`, rồi build lại. Bước này **cần chủ repo đồng ý** vì mọi người dùng phải gỡ và cài lại extension.
4. Gỡ hoặc đánh dấu release bị ảnh hưởng, phát hành bản mới với version cao hơn.
5. Ghi lại sự cố trong commit message của lần đổi khoá. Không commit khoá, kể cả khoá đã lộ và đã bỏ.

### 7.3. Lộ khoá OCR/dịch của provider

Các key này nằm trong config `gesture` và bị đẩy lên cloud dạng plaintext. Thu hồi ở provider, nhập key mới trong popup → API Services, rồi push lại.

### 7.4. Quy tắc chung

- Không dán secret vào prompt, issue, screenshot hay file trong repo.
- Không tạo lại khoá ký và không sửa `crx-ids.json` nếu chưa được chủ repo đồng ý.
- Sao lưu `~/.config/browsez/*.pem` ở nơi khác; mất khoá cũng là đổi ID.

## 8. Kiểm tra

- `shared/apps/gesture/tests/privilege-guards.test.js`: `isTrusted`, top-frame, `data:` download, Worker URL http, page-api, OCR SSRF và redirect nội bộ.
- `shared/worker/tests/worker.test.mjs` và `shared/worker/tests/hardening.test.mjs`: xác thực, rate limit, CAS, backup chỉ đọc.
- `shared/apps/session/tests/sync-crypto.test.js`, `shared/apps/pacs/tests/sync-crypto.test.js`: envelope `enc:v4`, AAD.
- `shared/apps/reel/tests/test_native_host_hardening.py`: quyền file cookie, lọc hostname.

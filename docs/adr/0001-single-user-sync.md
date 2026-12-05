# ADR 0001 — Sync một người dùng: một `appId` cố định, một bearer token

- Trạng thái: accepted
- Ngày: 2026-02
- Liên quan: [SECURITY.md](../SECURITY.md) mục 4, [ARCHITECTURE.md](../ARCHITECTURE.md) mục 3

## Bối cảnh

Mọi extension có sync (`homepage`, `gesture`, `session`, `pacs`) dùng chung một Cloudflare Worker và một bucket R2 (`extension-sync`). Mỗi app có một `appId` cố định trong code:

- `homepage`: `SYNC_APP_ID = 'homepage'` trong `shared/apps/homepage/src/newtab/sync-api.js`
- `session`, `pacs`: `SYNC_APP_ID = "session-switcher"`
- `gesture`: `APP_ID = 'gesture'` trong `shared/apps/gesture/shared/cloudflare-sync-state.js`

Object trong R2 là `apps/<appId>/state.v1.json`, kèm `backup-a.v1.json` / `backup-b.v1.json`. Khoá object **không** chứa bất kỳ định danh người dùng nào.

Worker xác thực bằng một giá trị duy nhất: `env.SYNC_API_KEY`, so với header `Authorization: Bearer <API code>` (`isAuthorized` trong [worker/src/utils.js](../../shared/worker/src/utils.js)). Không có bảng user, không có tenant, không có khoá theo thiết bị.

Repo này phục vụ một người: chủ repo, vài máy của chủ repo (macbook, mobile). Không có đăng ký, không có đăng nhập, không có gói trả tiền.

## Quyết định

Giữ nguyên thiết kế một người dùng:

1. Một `appId` cố định cho mỗi app, hard-code trong code.
2. Một bearer token duy nhất trong secret của Worker.
3. Cách ly giữa các app chỉ là đoạn `appId` trong URL và trong khoá R2 — không phải ranh giới bảo mật, chỉ là namespace.
4. Cách ly giữa các thiết bị dựa vào `profiles` (một map trong cùng object) và vào xung đột revision, không dựa vào quyền.

Lý do:

- Không có user thứ hai để phục vụ. Thêm tenant là thêm bảng, thêm migration, thêm đường phân quyền để bảo vệ một ranh giới chưa ai cần.
- Một token một dòng cấu hình: dán URL Worker và API code vào Settings là xong, không có luồng đăng ký nào có thể hỏng.
- Sync đã có CAS theo ETag, revision, tombstone; phần khó là đồng bộ dữ liệu, không phải chia tenant.

## Hệ quả

Được:

- Cấu hình tối thiểu, không có trạng thái tài khoản để mất.
- Worker nhỏ, dễ đọc, dễ kiểm tra: một hàm xác thực, một hàm ghi state.

Mất:

- Không thể mời người thứ hai dùng chung Worker mà dữ liệu vẫn tách.
- Không thể thu hồi quyền của một thiết bị riêng lẻ: đổi token là mọi thiết bị phải cập nhật.
- Không có audit theo người dùng. Log chỉ có IP.

## Rủi ro đã chấp nhận

**Mọi bản cài của một app dùng chung đúng một object R2.** Cụ thể:

- Hai người cài `homepage` cùng trỏ vào Worker này với cùng token sẽ ghi vào `apps/homepage/state.v1.json`. Link của người này xuất hiện ở người kia. Revision tăng, CAS không báo gì, vì cả hai đều là "chủ" hợp lệ.
- `appId` do client gửi lên, nên ai có token cũng đọc/ghi được mọi `appId` trong bucket.
- `homepage` và `gesture` đẩy dữ liệu plaintext (link newtab; config gesture gồm cả `apiKey` provider). Chỉ `session`/`pacs` có envelope `enc:v4`. Nghĩa là token lộ = dữ liệu hai app đó lộ.
- Xoay `appId` để "tránh" không có tác dụng: rate limit theo IP đứng trước xác thực và có budget write riêng, không nhắc `appId`.

Chấp nhận được vì: token chỉ nằm trên máy chủ repo và trên các thiết bị của chủ repo; Worker không phát token cho ai; dữ liệu nhạy cảm nhất (session) đã E2EE. Nhưng đây là giới hạn **của thiết kế**, không phải cấu hình sai — đừng quên khi có người thứ hai hỏi dùng chung.

## Khi nào xem lại

Bất kỳ điều nào sau đây xảy ra thì mở ADR mới và thay quyết định này:

1. Có người dùng thứ hai thật (bạn bè, gia đình, hay chỉ là máy thứ hai của người khác) dùng chung Worker.
2. Phát hành lên store (Chrome Web Store, Firefox AMO, hay phát `.crx` công khai) — không thể phát một token cho tất cả người dùng.
3. Cần thu hồi quyền của một thiết bị mà không đụng thiết bị khác.
4. Cần backup/khôi phục theo từng người.
5. Có yêu cầu về log/audit theo người dùng.

Không cần xem lại khi chỉ thêm app mới dùng chung Worker, hay thêm thiết bị cho chính chủ repo.

## Phác thảo sửa (khoảng 30 dòng)

Ý tưởng: dẫn xuất tenant từ chính token, không cần bảng. Mọi chỗ đang dùng `appId` làm khoá thì thêm một tầng `tenant`.

```js
// utils.js — thêm khoảng 6 dòng
export async function tenantOf(request) {
  const token = getBearerToken(request);
  if (!token) return '';
  const digest = await crypto.subtle.digest('SHA-256', encodeText(token));
  // 16 hex đủ để tách tenant; token vẫn là bí mật duy nhất.
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

// storage.js — đổi 2 hàm khoá, khoảng 6 dòng
export function getStateKey(tenant, appId) {
  return `apps/${tenant}/${appId}/state.v1.json`;
}
export function getBackupKey(tenant, appId, slot) {
  return `apps/${tenant}/${appId}/backup-${slot}.v1.json`;
}
// readState/writeState/readBackup/writeBackup: nhận thêm `tenant`, chuyển tiếp xuống.

// index.js — trong fetch(), sau isAuthorized, khoảng 4 dòng
const tenant = await tenantOf(request);
if (!tenant) return errorResponse('Unauthorized', 401);
// rồi truyền `tenant` vào readState/writeState/readBackup/...

// rate limit — khoảng 4 dòng: đưa tenant vào key
`${clientIp}:${tenant}:${appId}`   // thay cho `${clientIp}:${appId}`
`write:${clientIp}:${tenant}`      // thay cho `write:${clientIp}`

// runScheduledBackups — khoảng 6 dòng: quét sâu thêm một tầng
const match = obj.key.match(/^apps\/([^/]+)\/([^/]+)\/state\.v1\.json$/);
if (!match) continue;
await maybeRunScheduledBackupA(bucket, match[1], match[2], snapshot, now);
```

Phần không tầm thường duy nhất là `runScheduledBackups`: nó `list({ prefix: 'apps/' })` và khớp regex một tầng, nên phải đổi regex và truyền thêm `tenant`. Test hiện có trong `shared/worker/tests/hardening.test.mjs` (backup quét mọi trang của list, cursor không tiến thì dừng) phải cập nhật theo.

Migration: đọc `apps/<appId>/state.v1.json` một lần khi object mới chưa có, hoặc chạy script copy object sang `apps/<tenant>/<appId>/` rồi đổi `versions.json`. Không cần downtime: client cũ vẫn đọc được đường cũ cho tới khi mọi thiết bị cập nhật.

Điều **không** giải quyết được bằng 30 dòng này: `homepage` và `gesture` vẫn đẩy plaintext. Muốn token lộ không kéo theo dữ liệu lộ thì phải mã hoá payload như `session` — việc riêng, không thuộc ADR này.

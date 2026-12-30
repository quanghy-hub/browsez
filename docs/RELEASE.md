# Phát hành — runbook

Các bước thực tế để phát hành extension cho Android, Firefox và Helium. Chạy mọi lệnh ở gốc repo.

## 0. Trước khi release: chạy gate

Release mobile chỉ chạy khi quality gate pass ([quality.yml](../.github/workflows/quality.yml) là job `quality` mà [release-mobile.yml](../.github/workflows/release-mobile.yml) bắt buộc). Gate gồm:

```bash
npm run build:all
node shared/scripts/check-manifests.mjs --require-built
npm run lint
npm run typecheck
npm test
BROWSEZ_CRX_EPHEMERAL=1 npm run build:mobile
```

Lint và typecheck cần dependency của từng app: `npm --prefix shared/apps/<app> ci`.

Không tin báo cáo "xong" của agent. Đưa output ra.

## 1. Tăng version (bắt buộc khi sửa app mobile)

Android chỉ cài đè khi `version` trong manifest **cao hơn** bản đang cài; bằng nhau cũng bị từ chối.

1. Tăng `version` trong `shared/apps/<app>/manifest.json` (và `package.json` / `package-lock.json` tương ứng; với `gesture` kèm `platforms/firefoxz/gesture/files/package*.json`).
2. [platforms/mobile/versions.json](../platforms/mobile/versions.json) ghi **mốc version đã phát hành trước đó** (không đặt bằng version mới trước khi release).

Khi đóng gói, [pack-mobile.mjs](../shared/scripts/pack-mobile.mjs) chặn hạ version (`<` mốc trong `versions.json`) và ghi `payloadSha256` (hash nội dung file đã pack, chuẩn hoá timestamp banner) vào `dist-mobile/release.json`. Trong CI, [check-mobile-release.mjs](../shared/scripts/check-mobile-release.mjs) so trực tiếp với `release.json` của `mobile-latest` đang live:

- **App không đổi** (`version == live` và `payloadSha256 == live`): giữ nguyên version, không bắt bump giả.
- **App có đổi nội dung nhưng quên tăng version** (`version == live` và `payloadSha256 != live`): **thất bại** kèm lệnh bump patch.
- **Hạ version** (`version < live` hoặc `< versions.json`): **thất bại**.

Chỉ bump app thật sự đổi. Không bump cả ba cho "đồng bộ" — mỗi lần bump là một lần mọi máy phải tải bản mới.

## 2. Mobile CRX (Android)

### 2.1. Build thật

```bash
npm run build:mobile
```

Script chạy prebuild từng app mobile vào `dist/mobile/<app>`, rồi đóng gói vào `dist-mobile/`:

- `mobile-gesture.zip` / `.crx`, `mobile-homepage.zip` / `.crx`, `mobile-session.zip` / `.crx`
- `SHA256SUMS.txt`
- `release.json` (commit, thời điểm build, version, extension ID, `payloadSha256`, sha256 của từng file)

Khoá ký lấy theo thứ tự: biến `BROWSEZ_CRX_KEY_<TÊN>` (CI secret, nội dung PEM), rồi `<name>.pem` trong `BROWSEZ_CRX_KEY_DIR` (mặc định `~/.config/browsez`). Thiếu khoá là build dừng: script không tự tạo khoá, vì khoá mới sẽ đổi ID extension.

ID sinh ra phải khớp [platforms/mobile/crx-ids.json](../platforms/mobile/crx-ids.json). Lệch là build thất bại. Không sửa file đó để "cho khớp"; sửa khoá.

### 2.2. Smoke test (không phát hành)

```bash
BROWSEZ_CRX_EPHEMERAL=1 npm run build:mobile
```

Ký bằng khoá tạm, bỏ qua kiểm tra ghim ID và bỏ qua kiểm tra version. Dùng cho máy không có secret và cho PR từ fork. **Không bao giờ phát hành bản này**: ID khác, và version gate đã bị bỏ qua.

### 2.3. Phát hành lên GitHub Release

Push lên `main` chạm `platforms/mobile/**` hoặc phần `shared/**` dùng cho mobile (trừ `reel`, `native-host-reel`, `pacs`, `firefox-dev`, `media-detector`, `worker`, test và `*.md`) sẽ cập nhật rolling release **`mobile-latest`**. Nếu mọi extension đều không đổi so với `mobile-latest` hiện tại thì workflow bỏ qua việc tạo lại release (hoặc chỉ cập nhật title/notes nếu title cũ khác).

Title release tự động ghi version từng app (ví dụ `Browsez Mobile (gesture 1.6.19 · homepage 1.1.15 · session 0.4.16)`) và thân release có mục SHA-256 thu gọn để đối chiếu nhanh.

Muốn release có version (bất biến, không ghi đè tag đã tồn tại) thì tạo tag:

```bash
git tag mobile-v1.6.20
git push origin mobile-v1.6.20
```

Tag `vX.Y.Z` cũng chạy cùng workflow. Tag push không bị lọc theo path và luôn đặt `--latest=false` để `mobile-latest` giữ vị trí `Latest` ở đầu trang Releases.

Có thể chạy tay bằng `workflow_dispatch` với input `tag_name`, `draft`, `prerelease`. Không được đặt `draft: true` hoặc `prerelease: true` cho `mobile-latest` (workflow sẽ chặn sớm để không đụng bản đang live).

Điện thoại mở trang release, tải `.crx` mới, cài đè. Repo private nên phải đăng nhập GitHub trên điện thoại. Cài đè chỉ thành công khi ID không đổi và version cao hơn bản đang cài.

Sau khi phát hành version mới thành công, cập nhật `platforms/mobile/versions.json` theo version đang live trên `mobile-latest` để mốc offline luôn sát thực tế.

## 3. Firefox

```bash
npm run build:all
npm run install:firefox
```

`install-firefox.mjs` build từng app Firefox từ `dist/firefoxz/<app>`, đóng `.xpi` vào `dist/xpi/` theo whitelist file runtime, rồi cài vào mọi profile Firefox (kể cả `default-release` dùng hằng ngày). Giới hạn một profile:

```bash
npm run install:firefox -- --profile dev-edition
```

Khởi động lại Firefox sau khi cài. Script không đóng gói `AGENTS.md`, `README.md`, `tests/`, lockfile hay `worker-config.local.js`.

Firefox không bị ràng buộc version như Android; cài đè bản cũ hơn vẫn được, nên rollback ở Firefox chỉ là cài lại bản cũ.

## 4. Helium (Chromium desktop)

```bash
node shared/scripts/build-platform.mjs --platform=chromez --app=<app>
```

hoặc build hết bằng `npm run build:all`. Rồi:

1. Mở `chrome://extensions`.
2. Bấm **Reload** trên extension vừa build.

Extension nạp unpacked từ `dist/chromez/<app>`, không có version gate. Bản đang chạy là bản trong `dist/`, nên rollback chỉ cần build lại commit cũ.

Chế độ watch khi đang phát triển: `npm run dev:chromez` (gesture, platform `chromez`) hoặc thêm `--watch` vào lệnh `build-platform.mjs`.

## 5. Khoá ký: sao lưu và xoay

### 5.1. Sao lưu

```bash
ls -l ~/.config/browsez/*.pem
```

Copy các file này vào trình quản lý mật khẩu hoặc ổ mã hoá. Mất khoá là mất ID extension: người dùng phải gỡ và cài lại. Không commit, không dán PEM vào chat/issue/log.

CI dùng secret `BROWSEZ_CRX_KEY_MOBILE_GESTURE`, `BROWSEZ_CRX_KEY_MOBILE_HOMEPAGE`, `BROWSEZ_CRX_KEY_MOBILE_SESSION` (xem bước build trong [release-mobile.yml](../.github/workflows/release-mobile.yml)). Nội dung là PEM, không phải đường dẫn.

### 5.2. Xoay khoá

Bình thường: **không** xoay. Khoá là ID.

Chỉ xoay khi khoá đã lộ. Khi đó:

1. Tạo cặp khoá mới, đặt vào `~/.config/browsez/<name>.pem` hoặc secret CI.
2. Sửa ID mới vào `platforms/mobile/crx-ids.json` — **cần chủ repo đồng ý**.
3. Build lại, phát hành với version cao hơn, và nói rõ trong release notes rằng đây là extension mới, phải gỡ bản cũ.
4. Giữ khoá cũ cho tới khi bản mới được cài xong, để còn build lại được bản cũ nếu cần.

Chi tiết sự cố: [SECURITY.md](SECURITY.md) mục 7.

## 6. Rollback một bản lỗi

### 6.1. Mobile

Android **không** cho hạ version. Không có đường "cài lại bản cũ" trên điện thoại, và không được sửa `versions.json` xuống số thấp hơn (build sau sẽ tiếp tục tăng, và máy đã cài bản cao sẽ không nhận).

Cách đúng:

1. `git revert` commit gây lỗi trên `main`.
2. Bump patch version cao hơn bản lỗi ở **cả** `shared/apps/<app>/manifest.json` và `platforms/mobile/versions.json`.
3. Chạy gate ở mục 0, rồi phát hành tag mới `mobile-vX.Y.(Z+1)`.
4. Nếu bản lỗi đang là `mobile-latest`, đừng xoá release ngay: release notes của bản sửa phải nói rõ đang sửa cái gì. Xoá asset làm người dùng đã tải dở không đối chiếu được.

Nếu bản lỗi chưa từng được phát hành (chỉ là `mobile-latest` cũ hoặc build local), thì chỉ cần revert code và build lại; `versions.json` chỉ ghi bản đã phát hành thật.

### 6.2. Firefox và Helium

Không có version gate. Revert commit, build lại, cài lại:

```bash
npm run install:firefox        # Firefox
node shared/scripts/build-platform.mjs --platform=chromez --app=<app>   # Helium, rồi Reload
```

### 6.3. Sync

Rollback code không đụng dữ liệu trên Cloudflare. Nếu bản lỗi đã ghi state xấu lên R2:

- `apps/<appId>/state.v1.json` là bản mới nhất; `apps/<appId>/backup-a.v1.json` là snapshot ngày, `backup-b.v1.json` là bản trước đó. Cả hai chỉ đọc qua API, không ghi được từ client.
- Restore trong app (Homepage) đọc backup và ghi đè lên mọi thiết bị: bấm hai lần trong cửa sổ xác nhận.
- Trước khi restore, đẩy hết thay đổi chưa push từ máy khác, nếu không chúng sẽ bị gộp vào bản backup cũ.

## 7. Checklist ngắn

- [ ] Gate ở mục 0 pass, output có thật.
- [ ] `version` đã tăng ở `shared/apps/<app>/manifest.json` **và** `platforms/mobile/versions.json`.
- [ ] `npm run build:mobile` chạy bằng khoá thật, ID khớp `crx-ids.json`.
- [ ] Tag đúng dạng: `mobile-vX.Y.Z` (hoặc `vX.Y.Z`).
- [ ] `dist-mobile/SHA256SUMS.txt` khớp file đã upload.
- [ ] Khoá `~/.config/browsez/*.pem` vẫn còn và đã sao lưu.
- [ ] Không commit file `.pem`, `.crx`, `dist/`, `dist-mobile/` hay secret nào.

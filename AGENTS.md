# browsez: hướng dẫn cho AI agent

Monorepo extension cho Helium (Chromium), Firefox và app Android. Mỗi app có đúng một nguồn code.

## Cấu trúc

- `shared/apps/<app>/`: nguồn duy nhất của `gesture`, `homepage`, `session`, `pacs`, `reel`. Sửa ở đây.
- `platforms/<platform>/<app>/`: chỉ phần khác biệt theo nền tảng (`platform.json`, `files/`, `tests/`).
- `dist/<platform>/<app>/`: output sinh ra. Helium và Firefox nạp từ đây. Không sửa tay.
- `shared/`: kit dùng chung, `scripts/`, `worker/`, `native-host-reel/`, `tests/`. Chi tiết xem `shared/AGENTS.md`.
- Bảng app và nền tảng: `shared/scripts/platform-apps.mjs`.

## Lệnh (chạy ở gốc repo)

- `npm run build:all`: build mọi app và nền tảng vào `dist/`.
- `node shared/scripts/build-platform.mjs --platform=<p> --app=<a> [--watch]`: build một target.
- `npm test`: test shared, worker và mọi app (chạy trong `dist/<p>/<app>`).
- `npm run lint`, `npm run typecheck`, `npm run check:manifests`: `check:manifests` cần `build:all` chạy trước.
- `npm run install:firefox`: build app Firefox từ `dist/` và cài vào mọi profile Firefox (giới hạn một profile bằng `-- --profile <tên>`).
- `npm run build:mobile`: zip, CRX3 ký sẵn, `SHA256SUMS.txt` và `release.json` cho Android vào `dist-mobile/`. Khoá ký lấy từ `~/.config/browsez/<name>.pem` hoặc secret `BROWSEZ_CRX_KEY_<NAME>`; ID phải khớp `platforms/mobile/crx-ids.json`, lệch là build thất bại. Smoke test dùng `BROWSEZ_CRX_EPHEMERAL=1` (khoá tạm, không phát hành).
- Lint và typecheck cần dependency của từng app: `npm --prefix shared/apps/<app> ci`.

## Quy tắc

- Khác biệt theo nền tảng đặt trong `platforms/`, không chép cả file.
- Test chung nằm ở `shared/apps/<app>/tests`. Biến thể theo nền tảng dùng cùng tên file, đặt ở `platforms/<p>/<app>/tests`.
- Không tin báo cáo "xong" của agent. Chạy gate (build, test, lint) và đưa kết quả ra.
- Không commit hoặc push nếu chưa được yêu cầu.
- Không đưa `.env`, token hay dữ liệu cá nhân vào prompt, commit hay file trong repo.
- Không tạo file hướng dẫn agent khác trong repo (`CLAUDE.md`, `.cursor/`, ...). Mọi hướng dẫn nằm trong file này.
- Trả lời chủ repo bằng tiếng Việt.

## Phát hành mobile

- Push lên `main` (chạm `platforms/mobile/**` hoặc phần `shared/**` dùng cho mobile, trừ `reel`, `pacs`, `worker`, `firefox-dev`, `media-detector`, test và `*.md`) cập nhật release rolling `mobile-latest`. Tag `mobile-vX.Y.Z` hoặc `vX.Y.Z` tạo release có version (bất biến, không ghi đè tag đã tồn tại). Workflow xoá và tạo lại release object `mobile-latest` **sau khi** build + `sha256sum -c` + kiểm tra version + upload artifact đã xong, dời tag ref qua `gh api` (không xoá tag trước), retry 3 lần và gắn `--latest` (`--latest=false` cho tag versioned). Title release ghi rõ version từng app (`Browsez Mobile (gesture X · homepage Y · session Z)`).
- Điện thoại cài đè `.crx` mới từ trang release (repo private nên cần đăng nhập GitHub). Cài đè chỉ được khi ID không đổi và `version` trong manifest của app cao hơn bản đang cài.
- `platforms/mobile/versions.json` ghi mốc version đã phát hành gần nhất của từng extension mobile (`{"gesture":"1.6.19",...}`). `pack-mobile.mjs` chặn hạ version (`<` mốc trong `versions.json`), đồng thời ghi `payloadSha256` (đã chuẩn hoá timestamp banner) vào `release.json`. Trong CI, `check-mobile-release.mjs` so với `release.json` của `mobile-latest` đang live: nếu app **không đổi** thì giữ nguyên version (không bắt bump giả); nếu nội dung đổi mà quên tăng `version` trong `shared/apps/<app>/manifest.json` (và `package.json`) thì **thất bại**. Chỉ smoke build `BROWSEZ_CRX_EPHEMERAL=1` (không bao giờ phát hành) mới bỏ qua kiểm tra version.
- Không tạo lại khoá ký và không đổi `crx-ids.json` trừ khi chủ repo đồng ý. Sao lưu `~/.config/browsez/*.pem`, mất khoá là đổi ID.

## Sau khi build

- Helium: bấm Reload extension trên trang extensions.
- Firefox: chạy `npm run install:firefox`, rồi khởi động lại Firefox.

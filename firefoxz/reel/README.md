# Reel for Firefox

Reel là extension dành cho Firefox trên macOS hỗ trợ trích xuất, xem trước bằng `mpv` và tải video/media từ YouTube, Facebook, TikTok, Twitter/X, Instagram,... thông qua các công cụ CLI mạnh mẽ: `yt-dlp`, `gallery-dl`, `aria2c`, `spotdl`, `subliminal`.

## Các thành phần chính

- `manifest.json`: WebExtension Manifest V3 tương thích Firefox (Gecko ID: `reel@quanghy.hub`).
- `background/`: Service/background scripts chạy ES Module (`index.js`, `native.js`, `media.js`).
- `popup/` & `popup.html`: Giao diện popup điều khiển chọn chất lượng, thư mục lưu, số luồng và downloader.
- `content/`: Floating controls và modal hiển thị trên trang xem video.
- `host/`: Python Native Messaging Host (`yt_dlp_host.py`, `firefox_cookies.py`,...).
  - Tự động trích xuất cookie từ profile Firefox (`cookies.sqlite`) sang `~/.cache/reel/cookies-<browser>.txt` (quyền 0600, nằm ngoài thư mục extension) để hỗ trợ tải các trang yêu cầu đăng nhập. Log: `~/Library/Logs/Reel/native-host.log`.
- `scripts/`:
  - `install-dev.mjs`: Tự động build `.xpi`, cài đặt vào profile Firefox Developer Edition và đăng ký Native Messaging Host.
  - `install.sh`: Script đăng ký Native Messaging Host vào `~/Library/Application Support/Mozilla/NativeMessagingHosts/`.

## Yêu cầu môi trường

- macOS (hỗ trợ Firefox, Firefox Developer Edition).
- Python 3.
- Các công cụ CLI (tùy nhu cầu sử dụng):
  ```bash
  brew install yt-dlp gallery-dl aria2 mpv
  ```

## Cài đặt nhanh

### Cách 1: Tự động hoàn toàn (Khuyên dùng)

Chạy lệnh sau để vừa build `.xpi`, tự cài vào profile Firefox Developer Edition, vừa đăng ký Native Messaging Host:

```bash
npm run install:dev
```

### Cách 2: Cài Native Host và Load Temporary Add-on

1. Cài đặt Native Messaging Host:
   ```bash
   ./install.sh
   ```
2. Mở Firefox, truy cập: `about:debugging#/runtime/this-firefox`
3. Nhấp vào **"Load Temporary Add-on..."** và chọn file `manifest.json` tại thư mục này (hoặc file `.xpi` trong `web-ext-artifacts/`).

## Kiểm thử & Chất lượng mã nguồn

- **Kiểm tra cú pháp & tính hợp lệ của WebExtension**:
  ```bash
  npx web-ext lint --ignore-files "host" "host/**" "scripts" "scripts/**" "tests" "tests/**" "*.md" "package*.json" "eslint.config.*" "install.sh" "extract_*.py" ".gitignore"
  ```
- **Kiểm tra unit tests Python (Native Host & Cookie Extractor)**:
  ```bash
  npm test
  ```
- **Lint toàn diện (Python AST, ESLint, JSON, Shell)**:
  ```bash
  npm run lint
  ```
- **Xác thực toàn bộ repository**:
  ```bash
  npm run validate
  ```
- **Định dạng mã nguồn**:
  ```bash
  npm run format
  ```

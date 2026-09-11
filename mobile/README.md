# Browsez Mobile (Android Chromium Extensions)

Bộ 3 tiện ích mở rộng tối ưu hóa chuyên biệt cho trình duyệt di động nhân Chromium trên hệ điều hành **Android** (**Quetta**, **Kiwi Browser**, **Lemur Browser**).

## Danh sách tiện ích

| Tiện ích | Thư mục | Tên gói Zip | Tính năng nổi bật trên Android |
|---|---|---|---|
| **Gesture** | `mobile/gesture` | `mobile-gesture.zip` | Vuốt cạnh màn hình nhường quyền cho cử chỉ Back của Android, chạm giữ mở link trong tab mới, giao diện popup cảm ứng. |
| **Homepage** | `mobile/homepage` | `mobile-homepage.zip` | Trang tab mới tùy biến, chặn pull-to-refresh (`overscroll-behavior-y: contain`), nút Back Android đóng modal/cài đặt, responsive bàn phím ảo. |
| **Session Switcher** | `mobile/session` | `mobile-session.zip` | Chuyển đổi tài khoản session/cookie, điều khiển âm lượng hỗ trợ cảm ứng, an toàn với các API chưa hỗ trợ trên mobile (`tabCapture`, `chrome.windows`). |

---

## Đóng gói file Zip trên máy cục bộ

Từ thư mục gốc của repository:

```bash
# Đóng gói cả 3 tiện ích thành các file zip trong dist-mobile/
npm run build:mobile
```

Các file tạo ra tại thư mục `dist-mobile/`:
- `mobile-gesture.zip`
- `mobile-homepage.zip`
- `mobile-session.zip`
- `SHA256SUMS.txt`

---

## Xuất bản tự động trên GitHub Releases

Workflow GitHub Actions (`.github/workflows/release-mobile.yml`) đã được cấu hình:

### 1. Xuất bản qua Git Tag
Khi bạn tạo và đẩy tag lên GitHub:
```bash
git tag v1.0.0
git push origin v1.0.0
```
GitHub Actions sẽ tự động:
1. Chạy toàn bộ test suites.
2. Đóng gói 3 file `.zip` và tính mã băm `SHA256SUMS.txt`.
3. Tạo GitHub Release với link tải trực tiếp cho từng file zip.

### 2. Xuất bản thủ công qua GitHub Actions (workflow_dispatch)
1. Truy cập tab **Actions** trên GitHub repository.
2. Chọn workflow **Release Mobile Extensions**.
3. Bấm **Run workflow**, nhập tag (mặc định: `mobile-latest`) và bấm Run.

---

## Hướng dẫn cài đặt trên Android (Quetta / Kiwi / Lemur)

1. Tải file `.zip` tương ứng từ mục **Releases** của GitHub về điện thoại.
2. Mở trình duyệt (Quetta / Kiwi / Lemur).
3. Vào trang quản lý Extension:
   - **Quetta**: Cài đặt -> Tiện ích mở rộng.
   - **Kiwi**: Menu 3 chấm -> Extensions -> Bật **Developer mode** -> Chọn **+ (from .zip/.crx/.user.js)**.
   - **Lemur**: Menu mở rộng -> Quản lý tiện ích -> Load file zip.
4. Chọn file zip vừa tải để kích hoạt tiện ích.

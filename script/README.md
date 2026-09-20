# script/ — Userscript cho ScriptCat (Firefox macOS)

## File

- `telegram-k-wide-chat.user.js` — Giãn khung tin nhắn Telegram Web bản K (`web.telegram.org/k`), tương thích luôn bản A (`/a`).
  - Panel gọn: 1 hàng duy nhất `− [%] +` chỉnh 40–100% cột chat, không còn hàng pixel.
  - Toggle **Bật giãn khung** / **Auto-fit trình duyệt** (chấm xanh = bật). Tắt Auto-fit = đóng băng độ rộng hiện tại, resize cửa sổ không đổi.
  - Toàn bộ control là nút tự vẽ, class prefix `tkw-*` để không bị CSS Telegram đè layout.
  - Nút Reset / Ẩn panel. Mở lại từ menu ScriptCat.
  - Nhớ setting qua `GM_setValue` (fallback `localStorage`).
  - Debug: mở Console gõ `__tkWide()`.

## Cài trên Firefox macOS (ScriptCat)

1. Cài extension **ScriptCat** từ Firefox Add-ons.
2. Mở `about:addons` → ScriptCat → cho phép chạy trên `web.telegram.org` nếu Firefox hỏi quyền.
3. Kéo file `telegram-k-wide-chat.user.js` thả vào Firefox, hoặc vào ScriptCat → `+` → New script → dán toàn bộ nội dung file → Save (Ctrl/Cmd+S).
4. Mở https://web.telegram.org/k → góc phải dưới xuất hiện panel **"Telegram K — Giãn khung"**.
5. Kéo slider để chỉnh rộng, bật Auto-fit để tự theo khung trình duyệt.

## Gỡ / tắt

- ScriptCat icon → tắt script, hoặc xóa script trong Dashboard.

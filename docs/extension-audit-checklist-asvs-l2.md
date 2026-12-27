# Browsez Extension Audit Checklist — ASVS 5.0 L2 + OWASP Extension Cheat Sheet

Áp dụng cho mọi extension trong monorepo browsez (gesture, homepage, session, pacs, reel) + worker + native host.
Nguồn chuẩn: **OWASP ASVS 5.0.0** (stable 30 May 2025; 17 chapter, 345 requirement; L1=70, **L2=183**, L3=92) và **OWASP Cheat Sheet Series — Browser Extension Vulnerabilities** (13 mục). Tham chiếu requirement theo dạng `v5.0.0-<chapter>.<section>.<req>` (vd `v5.0.0-1.2.5` = OS command injection). Mã riêng của checklist này: `EXT-1..13` (khớp số thứ tự cheat sheet), `BZ-*` (điểm riêng browsez).

Quyết định mức: **L2** vì extensions xử lý API key, sync code, cookie và dữ liệu duyệt web của người dùng. L3 không áp dụng (không phải hạ tầng trọng yếu/health/payment ở quy mô catastrophic). MASVS không dùng (dành cho mobile app native). Policy Chrome Web Store/Mozilla AMO là cổng publish bắt buộc, không thay thế checklist này.

## Quy tắc chấm finding

- Mỗi finding: mã chuẩn (`v5.0.0-x.y.z` hoặc `EXT-n`), severity (Critical/High/Medium/Low theo impact × likelihood), confidence (H/M/L), `path:line`, kịch bản cụ thể (attacker + điều kiện + hậu quả).
- Finding chỉ tính **fixed** khi có regression test fail-trước/pass-sau hoặc gate hiện hữu bao phủ; không sửa triệt để được bằng code thì **mitigated** + comment residual trong code + ghi rõ giới hạn. Không đóng dấu fixed cho hardening một phần.
- Finding High phải được main agent tự đọc lại code kiểm chứng trước khi báo cáo; finding chưa tự đọc phải nói rõ.
- Test encode hành vi cũ (bug) phải được đổi có chủ đích sau khi đọc context — không bao giờ nới test để pass mù.

## Phần A — ASVS 5.0 L2 theo chapter (áp dụng cho extension)

| Chapter | Điểm kiểm tra cụ thể cho extension browsez |
|---|---|
| V1 Encoding & Sanitization | Không `innerHTML` với dữ liệu trang/user (grep `innerHTML\s*=`); href/src chỉ qua allowlist http(s); URL parse bằng `new URL` + validate scheme/host trước khi fetch/open; filename qua `sanitizeFilename`; native host: argv sau `--`, không shell=True (`v5.0.0-1.2.5` command injection), template output của yt-dlp không chứa `%(` từ dữ liệu trang |
| V2 Validation & Business Logic | Mọi payload message-to-SW validate shape trước khi dùng (kiểu, độ dài, enum); state machine sync (push/pull/restore) có epoch/generation guard chống stale completion; rate/budget check trước khi tốn tài nguyên; timeout cho mọi fetch async |
| V3 Web Frontend Security | CSP MV3 tối thiểu (`script-src 'self'`, không unsafe-inline/eval cho extension page); không require nonce/hash kiểu web; dữ liệu nhạy cảm không render thẳng vào DOM trang (xem EXT-11) |
| V4 API & Web Service | Worker API: auth trước budget/rate-limit theo đúng thứ tự; ETag/CAS cho ghi đồng thời; validation method + domain trước khi trừ rate bucket; response JSON là plain-object đã assert |
| V5 File Handling | Upload/download/image fetch: cap kích thước đọc stream (đếm trong lúc đọc, không buffer toàn bộ rồi mới check); validate magic bytes + content-type; header-only validation không đủ cho ảnh được cache dài hạn; path traversal: mọi đường dẫn ghi qua allowlist (`resolve_save_dir`) |
| V6 Authentication | Sync code/API code: không gửi kèm dữ liệu nhạy cảm; 401 latch chống brute-force vòng lặp; credentials chỉ gửi tới origin đã validate qua `getValidWorkerBase` (https, trừ loopback dev); không hardcode key trong code đóng gói |
| V7 Session Management | `chrome.storage.session` cho dữ liệu nhạy cảm ngắn hạn; frame-key/session adoption: chỉ chấp nhận khi có handshake đã xác thực (from === replyTo, đã từng active), không first-command-wins |
| V8 Authorization | Đây là chapter nặng nhất cho extension: validate `sender.id`, `sender.url/origin`, `sender.tab`, **`sender.frameId` phải là số** cho hành động đặc quyền (fail-closed khi thiếu/sai kiểu — trừ shape extension-page/direct có lý do rõ); top-frame check cho openTab/closeTab/capture/download/OCR; relay chỉ trong cùng tab, tới đúng frame đã biết, unknown key thì drop (không broadcast) |
| V9 Self-contained Tokens | Chỉ áp dụng nếu dùng JWT/token tự chứa: verify chữ ký + exp + aud nghiêm ngặt. Hiện browsez dùng sync code tĩnh → ghi N/A kèm lý do |
| V10 OAuth & OIDC | N/A trừ khi tích hợp OAuth thật; nếu có: PKCE, state, redirect URI allowlist |
| V11 Cryptography | Sync payload: strip secret (apiKey **và endpoint**) trước khi push — key chỉ bao giờ gắn với endpoint local; sha256 pin cho model/artifact tải về; không tự chế crypto; random cho routing key dùng crypto.getRandomValues đủ dài (≥128-bit) |
| V12 Secure Communication | Mọi fetch ra ngoài https (trừ loopback); redirect: manual + re-validate từng hop (scheme/host/port) thay vì `follow`; header Authorization không replay cross-origin; timeout giữ tới khi đọc xong body (không clear trước `res.json()`) |
| V13 Configuration | Manifest: permissions tối thiểu, `host_permissions` thu hẹp theo prefix thực dùng, không `externally_connectable` trừ khi chủ đích và có sender check; CSP như V3; build: exclude-prefix phải validate tồn tại (fail-on-typo); version bump đúng precedent khi release |
| V14 Data Protection | Không persist secret vào storage không mã hóa nếu tránh được; dữ liệu duyệt web (URL, tiêu đề, cookie trang) chỉ gửi khi người dùng chủ đích hoặc đã cấu hình, có opt-out; dữ liệu nhạy cảm không nằm trong DOM trang (EXT-11/12) |
| V15 Secure Coding & Architecture | Không remote code: không fetch-then-eval, không load script từ CDN chưa pin; single-writer cho config hoặc CAS/token chống ghi đè đa-context; `postMessage` whitelist + origin + shape-validate (MAIN world xem EXT-12); shadow DOM không coi là biên an toàn |
| V16 Security Logging & Error Handling | Lỗi không lộ stack/secret ra UI; nuốt lỗi phải có chủ đích + log; thông báo thành công (vd "✓ synced") chỉ khi thực sự thành công — không báo khống |
| V17 WebRTC | N/A với browsez hiện tại |

## Phần B — OWASP Extension Cheat Sheet (EXT-1..13) → điểm kiểm tra browsez

1. **Permissions overreach** — liệt kê mọi permission + host_permission trong manifest từng platform; mỗi host pattern phải truy được tới tính năng dùng nó; ưu tiên `optional_host_permissions`/`activeTab` khi khả thi. (Homepage đã từng có `https://cdn.jsdelivr.net/*` quá rộng → thu hẹp theo 2 prefix tiêu thụ.)
2. **Data leakage** — grep mọi `fetch(` tới host ngoài: URL/header/body có mang URL trang, tiêu đề, text người dùng, cookie không? Có consent/opt-out không? Favicon lookup gửi hostname cho bên thứ ba là điểm phải soi (chỉ gửi khi user chọn nguồn đó).
3. **XSS** — như V1: textContent là mặc định; innerHTML chỉ với hằng số tin cậy; `javascript:` href bị reject lúc dùng chứ không chỉ lúc lưu.
4. **Insecure communication** — như V12; riêng extension: không tải script/ảnh thực thi qua http.
5. **Code injection** — 0 `eval`/`Function`/script-src-hãng-ngoài trong bundle đóng gói (grep trên dist).
6. **Malicious updates** — không tự fetch update; dựa kênh store/self-host ký (CRX3 ký bằng khóa giữ ngoài repo); file tải ngoài (model WASM…) phải sha256 pin.
7. **Third-party dependencies** — vendor trong repo (bergamot) phải biết nguồn + không sửa tay tùy tiện; `npm audit` + rà soát định kỳ; lockfile là nguồn sự thật.
8. **Lack of CSP** — như V3/V13; kiểm tra cả overlay manifest từng platform (Firefox background.scripts parity).
9. **Insecure storage** — secret chỉ ở nơi ít phơi nhất (`storage.session` nếu chỉ cần trong phiên); không localStorage cho token; extension storage không mã hóa — ghi rõ residual này trong báo cáo.
10. **Insufficient privacy controls** — mô tả dữ liệu thu thập/gửi đi khớp hành vi thật (kể cả favicon hostname, sync payload); có tắt được.
11. **DOM-based data skimming** — dữ liệu nhạy cảm (key, nội dung dịch, email…) không render vào DOM trang kể cả shadow DOM open; UI nhạy cảm ở popup/options/side panel (extension-controlled). Shadow DOM đóng vẫn không coi là an toàn tuyệt đối.
12. **Prototype-based data skimming** — code chạy MAIN world (`page-api`, bridge) không bao giờ giữ secret; chỉ truyền kết quả tối thiểu (vd boolean đã validate thay vì token); không tin prototype bản địa kể cả ở document_start trong iframe; origin + exact payload-key allowlist cho mọi command MAIN-world.
13. **Insecure message passing** — như V8; thêm: content script bị coi là kém tin cậy hơn extension page; mọi `action` + params allowlist; webpage không ảnh hưởng gián tiếp được privileged logic qua content script.

## Phần C — Điểm riêng browsez (BZ) đúc kết từ các đợt audit

- BZ-1 Gesture invariants: không mutate `textTracks.mode`; Timedtext trước, textTracks fallback sau; postMessage type whitelist `fvp-page-bridge`.
- BZ-2 Sync: revision chỉ persist sau khi apply local thành công; push conflict-thiếu-base thì abort; mảng hai-bên-đổi thì union; auto-sync fail phải reschedule có backoff; skip-token phải dạng fingerprint, chỉ consume khi khớp config đã kéo.
- BZ-3 Config đa-context: không writeChain giả vờ khóa liên-realm; dùng token/CAS hoặc SW single-writer; cache profile ghi nguyên tử cùng config.
- BZ-4 Native host (reel): một job chỉ một runner sống; state do manager sở hữu không bị runner replace toàn file đè mất stop/pause; cookie export theo đúng tool thực thi kể cả fallback; mọi subprocess output có giới hạn dung lượng dạng streaming.
- BZ-5 Favicon pipeline: refresh fail không được ghi đè entry tốt bằng miss; SSRF check literal-host + redirect-hop (DNS residual phải ghi mitigated); ảnh được cache dài hạn phải qua validation sâu hơn header.
- BZ-6 Media detector: URL nhiều structural params phải detect đúng (terminator regex ăn `&`); index.global.js sinh từ index.js qua gen-globals — sửa nguồn rồi regen, không sửa tay bản global.
- BZ-7 Test harness: gate chuẩn là `test-apps.mjs --app=<app>` (chạy trong dist), không chạy `npm test` trong source-dir; sub job song song chỉ gate lint/compile vì build song song giẫm dist.

## Phần D — Quy trình audit

1. Baseline: chạy full gate + lint + typecheck trước khi đọc finding; ghi kết quả nền.
2. Chia territory theo module mạch lạc, mỗi đơn vị review ≤ ~400 dòng; survey đọc-only bằng sub song song (tối đa 8), prompt bắt cite `path:line` + kịch bản + confidence.
3. Main agent tự đọc lại mọi High; tranh chấp thì hạ/mitigate có ghi chú.
4. Fix theo wave trên file disjoint; sub không sửa test/dist/version — main sở hữu test adjudication và version bump cuối đợt.
5. Mỗi wave: main chạy full gate 3 platform + lint + typecheck; fallout phân loại RESOLVED-IN-CODE hoặc TEST-ENCODES-BUG.
6. Báo cáo cuối: fixed/mitigated tách bạch, residuals nêu tên; commit/push chỉ khi người dùng yêu cầu.

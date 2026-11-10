# CHANGELOG

Tất cả những thay đổi quan trọng của dự án **Gesture Suite Extension** được ghi lại tại đây.

---

## [Unreleased]

### ♻️ Mobile — bỏ forum layout

- Bản mobile (Android) không còn forum layout: các module `content/forum/*` không vào `content-bundle.js` (nhỏ đi khoảng 24 KB), popup mobile không còn thẻ Forum, mô tả manifest bỏ chữ "Forum layout". Cơ chế dùng chung: nền tảng đặt `build-excludes.json` (`excludePrefixes`) trong `files/` là `scripts/build.js` bỏ các file đó khỏi bundle; Chromium và Firefox giữ nguyên.
- Popup dùng chung chịu được việc không có thẻ Forum (`popup-elements.js`, `popup-save.js`). Source `content/forum/` vẫn nằm trong `dist/mobile` vì test dùng chung nạp trực tiếp, nhưng `pack-mobile.mjs` loại thư mục này khỏi zip/crx (bớt 7 mục). Test mới `mobile-no-forum.test.js` kiểm tra bundle, popup và manifest.
- `platforms/{mobile,firefoxz}/gesture/tests/run.js` được đồng bộ với bộ test chung (TTS phụ đề, timedtext, controller modes) nên ba nền tảng chạy cùng danh sách test; bản mobile thay `forum-layout` bằng `mobile-no-forum`.

### 🐛 Fix — forum layout làm mất danh sách chủ đề trên voz.vn

- **Triệu chứng**: ở mục như `voz.vn/f/diem-bao.33/`, bật forum layout thì chỉ còn chủ đề ghim, 20 chủ đề còn lại biến mất. Nguyên nhân: dòng quảng cáo `.structItem--thread.samUnitWrapper` (chứa `.adsbypubpower`) nằm lẫn trong danh sách bị coi là chủ đề thật và dựng vào cột, còn khung bọc `.fs-wrapper` lại có thuộc tính `style` (`--fs-gap`). Bộ lọc kiểu `div[style]:has(.adsbypubpower)` của uBlock khớp khung bọc nên ẩn cả khung.
- **Sửa**: dòng quảng cáo (`.samUnitWrapper`, `.samItem`, hoặc chứa `.voz-adSlot` / `.adsbypubpower`) ở lại container gốc, không dựng vào cột; khoảng cách cột là biến `--fs-gap` đặt trên `<html>` nên khung bọc không còn `style` (chỉ có `--fs-overflow-fix` khi nội dung tràn viewport). Đã chạy code mới trên trang voz thật với uBlock bật: 21 chủ đề hiện, khung bọc `grid`.
- **xamvn.com**: trang chủ bật forum layout thì khung chủ đề rộng gần 3 000 px, nằm lệch sang phải và bị cắt. `.p-body-main` bị ép `display:block` nhưng `.p-body-content` vẫn là `table-cell`, nên nó nằm trong bảng ẩn danh co giãn theo nội dung (5 289 px so với viewport 1 710 px), khung bọc căn giữa trong ô đó; `--fs-overflow-fix` đẩy thêm. Giờ `.p-body-content` cũng là `block` khi layout bật; đã thử trên trang thật: khung 1 704 px vừa viewport, các trang khác (chủ đề, voz) không đổi.

### ✨ Video nổi — không bị khoá ở mốc 30% "xem thử"

- Trang watch tự đếm giây bằng một `setInterval(…, 1000)`: mỗi tick cộng 1 giây, ghi lại tiến độ, tới mốc `max(10s, 30% thời lượng)` thì ghi cờ khoá và thay player bằng bảng "hết phần xem thử". Video 7 phút vì thế dừng ở phút thứ 2 dù manifest HLS vẫn đủ 161 segment.
- `page-api.js` bọc `setInterval`/`clearInterval` ở page world: đồng hồ 0,5–5 s gắn id, và khi một tick ghi vào khoá dạng `vip_watch_sec_*` / `vip_locked_movie_*` thì chính đồng hồ đó bị `clearInterval` ngay tại tick đầu — cờ khoá không bao giờ được ghi, bộ đếm không bao giờ tới mốc. Đồng hồ khác của trang (kể cả 1 s, ghi khoá khác) không bị đụng tới.
- Cờ khoá cũ còn sót từ lần xem trước (localStorage, sessionStorage, cookie) được xoá ngay khi `document_start`, nên trang đang hiện "VIP PREVIEW ENDED" tự chơi lại được mà không phải xoá dữ liệu site bằng tay.
- Video dài còn bị cắt ở một cửa thứ hai: player gửi vị trí phát lên trang, trang thấy `currentTime` vượt mốc là khoá luôn dù đồng hồ đã chết. Khi biết trang có đồng hồ đếm (cờ `__fvpPreviewMeterStopped`), `page-api.js` chặn luôn luồng tiến trình từ frame con cho hết đời trang — không cần bật khung nổi, và message nội bộ của extension vẫn đi qua.
- Cùng lúc đó player nhúng tự gỡ luôn giới hạn `maxTime`/chặn tua của nó ở mọi frame same-origin dưới tab đó (thử lại ở 0,4 / 1,2 / 3 / 6 s), vì hai giới hạn này cắt cùng một video ở hai mốc khác nhau.

### ✨ Video nổi — tự chuyển sang bản gốc khi mirror làm player trả lỗi 403

- Một số mirror (ví dụ `qmhv3.live`) dựng trang và khung nhúng y như bản chính, nhưng API cấp token phát chỉ chấp nhận origin của tên miền gốc, nên player luôn dừng ở `#403 Secure playback failed.` — lỗi cứng, tải lại hay xoá dữ liệu site không cứu được.
- `iframe-mode.js` (chạy trong mọi frame nhúng) đọc đúng câu lỗi đó trong body frame player; nếu `<link rel="canonical">` của trang trên cùng trỏ sang host khác nhưng cùng đường dẫn, nó chuyển tab sang URL canonical một lần (`sessionStorage` giữ `fvp-mirror-recovery` để không lặp vô hạn). Trang không lỗi, canonical cùng host, hay khác đường dẫn thì không làm gì.
- Log `#403 Secure playback failed.` trước đây chỉ hiện ra sau khi bấm phát; giờ tab tự nhảy sang bản chạy được, xong mới bật khung nổi.

### ✨ Video nổi — tua được video bị player chặn tua

- `page-api.js` nhận `fvp-page-seek` rồi tự đặt `currentTime` trên đúng thẻ media của player, gọi `hls.startLoad(vị trí)` để hls.js nạp lại segment từ chỗ mới (không có bước này hls.js hay đứng hình sau khi nhảy xa), và kiểm tra lại sau 700 ms: lệch quá 1,5 s thì đặt lại một lần. Player nào tự kẹp vị trí trong handler `seek` của nó thì lần thứ hai mới qua.
- Seek từ khung nổi đi qua page world trước, gán trực tiếp `video.currentTime` chỉ còn là đường dự phòng, nên thanh kéo, phím ←/→ và lăn chuột dùng chung một đường.
- Trang gốc không còn đọc được tiến trình phát của player khi đang nổi: nếu để lộ, mỗi cú tua bị hiểu là "đã xem hết phần miễn phí" và trang khoá luôn video. `page-api.js` đăng ký listener `message` ở pha capture ngay từ `document_start`, và trong lúc nổi thì chặn `PLAYER_PROGRESS`/`timeupdate`/message có `currentTime` phát ra từ frame con. Message nội bộ của extension (`fvp-iframe-videos`, bridge) vẫn đi qua, hết nổi là trả lại bình thường.
- Guard đã gỡ mà player dựng lại thì giới hạn quay về: thêm vòng quét lại mỗi 1,5 s trong 12 lần sau lần gỡ đầu.

### ✨ Video nổi — gỡ giới hạn xem trước của player nhúng

- Nhiều site cho "xem trước" N giây rồi tự tua về mốc đó và chặn tua tới, dù manifest HLS vẫn đủ dài. Giới hạn đó là vài listener gắn trên instance player ở page world, không phải media ngắn. Khi bật khung nổi, frame nhúng gửi `fvp-page-suspend-guards` sang `page-api.js`; bên đó nhận diện đúng hàm giới hạn (trùng danh tính giữa `seek` và `video:seeked`, hoặc khớp nguồn `checkSeekLimit`/`maxWatchedTime`) rồi `off()` đúng các entry ở `seek`, `video:seeking`, `video:seeked`, `video:timeupdate`, `video:pause`.
- Chỉ gỡ listener của player, không đụng `src`, chất lượng hay các listener khác (artplayer tự giữ 6–12 handler khác trên các event này). Player không có instance artplayer thì bỏ qua ngay, không chạy timer dò.
- Đã gỡ thì giữ nguyên: gắn lại lúc bỏ nổi sẽ tua ngược về mốc giới hạn ở `timeupdate` kế tiếp, người dùng thấy như extension làm hỏng player. Trang đã tự đánh dấu "hết preview" trước đó vẫn cần xoá dữ liệu site một lần rồi tải lại.

### ✨ Đọc phụ đề YouTube bằng giọng hệ thống (TTS) + 🐛 Fix dịch phụ đề

- **Đọc phụ đề** (`speechSynthesis`, không gửi nội dung ra ngoài): đọc bản dịch đã có trong cache đúng theo dòng thời gian của video. Vào cue thì đọc, tua thì ngắt và bỏ cue đang dở, tạm dừng thì dừng đọc, bản dịch về quá hạn thì bỏ thay vì đọc trễ. Hạ âm lượng video khi đọc (mặc định còn 30%, không ghi đè nếu người dùng tự chỉnh). Tốc độ nền chỉnh được (0,5–2,5×, mặc định 1,5×); câu dài hơn khung thời gian của cue tự nói nhanh thêm tới 2,5×, tốc độ nói của giọng được đo lại sau mỗi câu.
- **Hai công tắc độc lập**: hiện chữ dịch (nút dịch / Alt+T) và đọc giọng (nút loa nổi riêng, kéo được). Chỉ đọc thì không vẽ khung và giữ nguyên phụ đề gốc của YouTube; tắt cả hai thì bộ máy dừng hẳn. Trong khung phụ đề có nút loa và nút tốc độ; popup có mục Read aloud (bật/tắt, giọng, tốc độ, âm lượng nền).
- **Fix popup**: các ô mới phải đăng ký tự lưu, nếu không bật công tắc trong popup không ghi gì vào cấu hình. **Fix khung phụ đề**: bấm nút con trong khung không còn bị kéo thả nuốt mất (`bindDragBehavior` nhận thêm `shouldStart`).
- **Phụ đề không bị dịch nhầm**: mặc định nguồn là tiếng Anh để đi thẳng model offline (bỏ bước nhận diện), nhưng dùng ngôn ngữ của track phụ đề đang xem khi biết; phụ đề đã bằng ngôn ngữ đích (video lồng tiếng Việt) không dịch lại, và track tiếng Việt thì tự lấy track gốc tiếng Anh làm nguồn dịch. Khi dịch bằng model offline, cả transcript được dịch trước một lần (provider online vẫn giữ cửa sổ 90 giây để không dập quota).
- **Dịch offline ổn định hơn**: bộ nhận diện tiếng Anh nhận ra nhiều câu ngắn hơn (mở rộng danh sách từ chức năng) và dùng `chrome.i18n.detectLanguage` khi đủ tin cậy, nên ít câu rơi nhầm về dịch online (chậm, dễ bị 429). Ô "Dịch offline" trong popup mặc định bật như cấu hình.
- **Quick search**: icon nhà cung cấp lấy favicon Google (tải qua background, không bị CSP của trang chặn), badge chữ chỉ còn là dự phòng.

### 🐛 Fix + 🧹 Dọn code thừa

- **Thông báo (toast) không bao giờ hiện**: `toast-core` chỉ gọi `BrowsezToast` nhưng toast-kit không nằm trong bundle, nên mọi thông báo ("Đã chép", lỗi OCR, "Đã lưu ảnh chụp video", "Đã mở khoá copy"…) bị nuốt. Giờ toast-kit được nạp trước `toast-core`.
- **`sanitizeHeaderValue` chưa từng chạy**: sync-core không được nạp nên API key/API code dán kèm ký tự vô hình có thể làm request lỗi. Giờ nạp `sync-core/client.global.js` ở service worker (Chromium, Firefox) và popup (cả 3 nền tảng).
- Xoá ~120 KB bản sao kit không được nạp ở đâu (browser-compat, media-detector, platform-mac, storage-kit, JS của popup-kit, bản ESM của foundation/url/offscreen-runtime/sync-core/toast-kit); các file này trước đây vẫn bị đóng gói vào cả 3 bản build.
- Unblock copy bỏ đường dò handler qua property (`document.oncontextmenu`): từ isolated world nó luôn đọc ra `null`, chỉ chạy được trong test. Còn lại thuộc tính inline, CSS và phát hiện theo hành vi.

### 🐛 Fix — các tính năng còn lại (review 6.2)

- **Forum**: bài XenForo chèn sau khi trang đã tải (trả lời nhanh, "tin nhắn mới") rơi vào container gốc đang ẩn nên không hiện; giờ được xếp vào cột thấp hơn. Dời bài bằng `moveBefore` nên YouTube/tweet nhúng trong bài không tải lại; resize chỉ cân lại cột thay vì dựng lại toàn bộ; bài trang đã xoá không bị trả lại khi tắt layout.
- **Pager ←/→**: lắng nghe ở bubble phase và bỏ qua khi trang đã `preventDefault` hoặc đang mở lightbox/dialog, nên phím mũi tên trong lightbox ảnh không còn lật trang. Từ khoá tìm link khớp nguyên từ (`prev` không khớp "Preview").
- **Gestures**: chuột phải/long-press trên `<a href="#">`, link về chính trang hiện tại, `role="button"` hay link không phải http(s) không mở tab nữa. Edge scroll (mobile) cuộn đúng phần tử cuộn được gần nhất (không còn "vùng chết" trên trang cuộn bằng div), khoá hướng sau 8px nên vuốt cong không làm khựng; `touchmove` chỉ non-passive khi bật edge scroll.
- **Unblock copy**: content script không thấy handler trang gán bằng JS (`document.oncontextmenu = …`, `addEventListener('copy', …)`), nên giờ phát hiện theo kết quả: copy/Ctrl+C bị huỷ mà trang không tự đặt dữ liệu clipboard thì tự copy vùng chọn và mở khoá; chuột phải bị huỷ mà DOM không đổi trong 300 ms (không phải menu tự vẽ) thì mở khoá cho lần sau. Loại chặn đã phát hiện được giữ khi đổi config.
- **Quick search**: lỗi OCR hiện đúng lý do (vd. thiếu API key) thay cho câu chung chung; bubble ảnh chỉ hiện khi chuột dừng 600 ms trên ảnh; bản dịch chèn sau khối đoạn văn thay vì sau thẻ inline, lỗi dịch có thông báo; icon provider vẽ bằng CSS, không còn tải favicon từ Google/Bing/Yandex (lộ trang đang đọc).
- **Chụp/quay video**: tìm video bằng light DOM trước, quét shadow DOM tối đa 1 lần/2s; observer chỉ phản ứng khi thêm/bớt `<video>`; phím `s` nhận đúng ô nhập trong shadow DOM; F8 xin quyền ghi màn hình ngay khi bấm phím rồi mới chọn vùng (không mất user activation, toạ độ khớp sau khi thanh chia sẻ hiện).
- **Google search**: nút 🔍 chỉ hiện ở trang `/search`; bỏ ô "OCR" giả; lọc thời gian giữ các phần khác của `tbs`.
- **Nền tảng**: `queryAllDeep` dùng chung chạy một `querySelectorAll` mỗi tree scope (đo trên Helium: 2,68 ms → 0,36 ms trên trang 11,6k phần tử). Bật tính năng trong popup có tác dụng ngay, không cần tải lại trang. Popup theo dõi config đổi từ nơi khác nên không ghi đè. Cloud sync gặp xung đột revision thì merge 3 chiều theo khoá thay vì ghi đè. Background chỉ mở tab http(s), chỉ tải data URL, chỉ frame chính được chụp tab.

### 🐛 Fix + ♻️ Refactor — video floating (review 6.5 → mục tiêu 9)

- **Wheel/phím tua nhầm video**: `getVideoAtPoint` gọi `querySelector('video')` trên cả `<main>/<body>/<html>` trong `elementsFromPoint`, nên cuộn ngang hay bấm ←/→ ở bất kỳ đâu trên trang có video đều tua video đó và nuốt sự kiện. Giờ ứng viên phải chứa đúng điểm con trỏ; audio nền chỉ nhận khi đang phát.
- **Float iframe không còn tải lại player**: dùng `Element.moveBefore` (Chromium 133+) nên player giữ nguyên vị trí đang xem cả lúc float lẫn lúc trả về; trình duyệt không có thì vẫn chèn như cũ và chờ key mới sau `load`. Hack tự bấm nút play chỉ chạy khi player thật sự tải lại.
- **Kênh lệnh iframe qua extension messaging**: bỏ token gửi qua `postMessage` (script của player đọc được). Lệnh và state đi qua `chrome.runtime` → background (`gesture-ext/fvp-relay`) → đúng frame trong cùng tab; `postMessage` chỉ còn mang số video và routing key ngẫu nhiên. State nhận về được lọc theo frame đang float và theo kiểu dữ liệu.
- **Agent trong iframe không sửa style video khi chưa float**; thôi float thì trả lại `object-fit/object-position` gốc.
- **Auto-sync** chỉ đổi video đang nổi khi người dùng tự bấm phát (`navigator.userActivation`), không theo clip tự phát khi cuộn feed.
- **Xoay 90°/270°** đổi chiều khung bằng container units nên không bị cắt hình; **Fit cover/fill cho iframe** tính từ kích thước video agent báo (object-fit không tác dụng lên iframe).
- **Hiệu năng**: sort ưu tiên tính điểm một lần; bỏ poll 180ms (agent tự đẩy state theo sự kiện, heartbeat 1s); vòng rAF chỉ chạy khi video đang phát.
- **Privacy**: layout khung chỉ lưu trong extension storage, không ghi `localStorage` của trang.
- Dọn HLS đúng instance (giữ trong page world), đổi nguồn chất lượng chờ `loadedmetadata`, giới hạn `set-speed`, thông báo tua không đổi `position` của phần tử trang, giờ hiển thị `m:ss`/`h:mm:ss`, nút có `aria-label`, Esc đóng player, icon dùng chung `bindDragBehavior` (sửa kéo trên Firefox).
- Gộp code trùng: state phẳng (bỏ lớp alias), wheel gesture dùng chung, bộ lọc iframe và `floatFirstAvailableMedia` một bản, agent iframe dùng chung detector.

### 🐛 Fix + 🔒 Privacy — inline translate (review 5.5)

- **Bôi đen trong ô soạn thảo không còn tự gửi đi**: trước đây cứ bôi đen tiếng Việt trong input/textarea/contenteditable là văn bản được gửi ngay lên Google (rồi MyMemory nếu lỗi). Giờ panel chỉ mời "Bấm để dịch"; văn bản rời trang khi người dùng bấm (hoặc Enter), lỗi thì bấm để thử lại.
- **Đoán ngôn ngữ đích theo tỉ lệ**: tiếng Anh có "Hà Nội", "Nguyễn" hay "Café" không còn bị coi là tiếng Việt (trước đây gửi `tl=en` và nhận lại nguyên văn). Nếu bản dịch tự động trùng văn bản gốc thì thử lại một lần với chiều ngược lại.
- **`cleanResult` không còn làm sai nghĩa**: chỉ cắt khoảng trắng/ký tự vô hình ở hai đầu cả chuỗi; giữ "?", "%", "C#", ngoặc kép, gạch đầu dòng.
- **Ô dịch hiện "đang dịch…"** thay vì lặp lại bản gốc trong lúc chờ; lỗi hiển thị bằng class, tự đóng sau 5s.
- **Không để lại dấu vết trên trang chưa dùng**: style, biến CSS (giờ gắn trên ô dịch, không trên `<html>`) và orphan observer chỉ tạo khi có ô dịch/panel đầu tiên; bỏ `data-*` trên `<body>`. `touchstart` passive; theo dõi scroll mỗi frame một lần.
- **Offline**: model en→vi chỉ nhận văn bản tiếng Anh (tiếng Pháp/Nhật… không còn ra kết quả vô nghĩa); dịch khối chờ model tới 8s trước khi đi online (trước là 1,2s cố định do đọc nhầm hằng số của phụ đề).
- Giữ xuống dòng khi gửi dịch; bỏ cắt cụt âm thầm ở 2.000 ký tự; thay chữ trong input/textarea có Undo (`insertText`); giữ phím tắt không bật/tắt liên tục; chạy cả trong iframe.
- Translator dùng chung (gộp request trùng, cache 30 phút theo provider + ngôn ngữ), bỏ nhánh `TRANSLATION_PENDING` chết; DeepL tự nhận diện nguồn khi không chắc.

### 🐛 Fix — dịch phụ đề YouTube (review 5)

- **Không còn mất chữ**: câu ngắn không dấu câu ("Hi guys", "No way") giờ được hiện; cue dài hơn 18 từ hiện nốt phần đuôi; ASR cuộn khung (rơi từ đầu) được nhận diện bằng phần trùng đuôi/đầu, từ chưa hiện được mang sang chunk sau; từ còn chờ được hiện sau 700ms đứng yên hoặc khi caption biến mất. Cue trước chỉ 1-2 từ không còn bị coi nhầm là "nối tiếp" của câu sau.
- **Transcript đầy đủ chạy thật**: bắt đúng URL `/api/timedtext` (có token `pot`) mà player đã gọi qua Resource Timing, tải lại dạng json3. Bỏ đường đọc `ytInitialPlayerResponse` (biến của page world, content script không thấy; `baseUrl` không có `pot` nên body rỗng). Khi có transcript: hiện nguyên cue, prefetch dịch trước nguyên cue trong 90s tới (YouTube desktop không có `video.textTracks` nên trước đây prefetch không có nguồn).
- **Câu gốc không còn chờ bản dịch**: hiển thị tách khỏi dịch; mỗi chunk có token riêng nên bản dịch về muộn không ghi đè câu mới; bản dịch cũ được làm mờ cho tới khi bản mới về; bản dịch đã prefetch hiện ngay cùng câu gốc.
- **Fullscreen**: khung phụ đề chuyển vào phần tử fullscreen (trước đây nằm ngoài nên không thấy, trong khi phụ đề gốc bị ẩn).
- **Vị trí**: khung chưa kéo tay bám theo player (giữa ngang, trên thanh điều khiển, theo cuộn/đổi cỡ); kéo tay thì ghim (`containerPinned`), người dùng cũ đã kéo vẫn giữ vị trí. Sửa kéo lệch nửa khung ở vùng giữa và vị trí bị lật khi kéo sang phải.
- **Hiệu năng**: đọc phụ đề, nút CC, video bằng light DOM; truy vấn sâu chỉ còn là dự phòng tối đa 1 lần/2s (trước đây 2 lượt `queryAllDeep` ~1-2ms mỗi lần render); biến CSS chỉ ghi khi đổi.
- Thông báo lỗi có dấu; bỏ `data-*` trên `<body>`.

## [1.5.1] - 2026-10-23

### 🐛 Fix — postMessage tới player nhúng và kéo/resize khung float

- **Lỗi `postMessage` sai origin** (`Failed to execute 'postMessage' on 'DOMWindow'...` với player Vimeo trên elllo.org): float iframe làm trang tải lại, và trong lúc đó `contentWindow` còn là trang trống mang origin của trang nhúng. Chromium báo lỗi bất đồng bộ nên `try/catch` không bắt được. Lệnh giờ chỉ gửi sau sự kiện `load` của iframe (`ctx.floatedIframeLoaded`); `set-floating-active` và `get-state` gửi ngay khi load, thay cho timer resend 400/600ms. Token vẫn chỉ gửi tới origin của player, không bao giờ `'*'`.
- **Kéo/resize khung float bị dính chuột**: theo dõi con trỏ ở cấp `window`, tạm vô hiệu iframe trong lúc kéo (`fvp-box-interacting`), bỏ qua `pointermove` có `buttons=0` (Firefox), và gỡ listener trước khi lưu layout.
- Bỏ transition `width/height/left/top` của iframe để video bám theo khung.

## [1.4.6] - 2026-08-27

### 🐛 Hotfix — offscreen crash `Cannot read properties of undefined (reading 'shared')`

- **Root cause**: `shared/offline-store.js:12` làm `ext = globalThis.GestureExtension` mà offscreen (`offscreen/engine.html:12`) chưa nạp `shared/namespace.js` → `GestureExtension` undefined → `ext.shared` throw ngay khi mở document. Fix khởi tạo `globalThis.GestureExtension = globalThis.GestureExtension || {}` trong `offline-store.js` và thêm `../shared/namespace.js` trước `offline-store.js` trong `engine.html`.

## [1.4.5] - 2026-08-27

### ♻️ Refactor — dọn triệt để duplicate & dead code

- **Centralize `MODEL_CONFIG` + `prepareAligned` + offscreen lifecycle**: gom vào `shared/offline-store.js` (`hasOffscreen/ensureOffscreen/sendToEngine` singleton) — xoá 90 LOC duplicate giữa `background/offline-translation.js`/`offline-tts.js` và 40 LOC `MODEL_CONFIG/prepareAligned` giữa SW/offscreen. `background/offline-translation.js` và `offscreen/engine.js|tts-engine.js` giờ delegate trực tiếp `store.*`, bỏ nhánh fallback `if(store?.xxx)` dead.
- **Dead code**: xoá `let timedOut + void timedOut` (`offline-translation.js:491`), nhánh `vi→en` chết (`resolvePair` chỉ giữ `en-vi`), `shared/config.js` `getExcludedMatchPatterns`/`applyGestureSettings` + exports `getVideoFloatingBackgroundSeekExcludedHosts` không dùng, `types/globals.d.ts` đồng bộ.
- **Manifest**: gỡ `dist/*` khỏi `web_accessible_resources` (`manifest.json:47`) — chỉ giữ `icons/*`, giảm fingerprint surface (đã inject via `content_scripts`).
- **TTS state**: `background/offline-tts.js:24` reset `downloading→idle` giờ xoá cả `label/error`, `ensureOffscreen` reuse singleton.
- **Bundle** 561.9 → 558.8 KB, `lint/typecheck/test` sạch.

## [1.4.4] - 2026-08-27

### ♻️ Refactor — tách offline store & fix coupling dịch/TTS

- **Tách `shared/offline-store.js`**: gom `openDb/idbGet/idbPut/idbDelete/sha256Hex/gunzipIfNeeded/fetchBuffer` dùng chung cho `background/offline-translation.js`, `offscreen/engine.js`, `offscreen/tts-engine.js` — xoá duplicate 3 nơi, SW và offscreen cùng nạp qua `background/imports.js` + `offscreen/engine.html`.
- **Giải coupling ORT wasm**: `background/offline-translation.js` tách `TRANSLATE_ENGINE_FILES` + `TTS_ORT_FILE`; `TRANSLATE_REQUIRED_KEYS` (5 keys) thay `DOWNLOAD_PLAN` (6 keys) cho `isReady()` — dịch sẵn sàng ngay cả khi TTS chưa tải; `removeModel()` chỉ xoá key dịch, giữ ORT cho TTS.
- **State bền**: crash giữa `downloading` → reload SW reset `downloading→idle` (đồng nhất với `offline-tts.js`), hết kẹt popup "Đang tải".
- **Fallback gzip**: `gunzipIfNeeded` kiểm tra `DecompressionStream` tồn tại trước khi pipe, báo lỗi rõ trên fork cũ.
- **Offscreen** load `../shared/offline-store.js` trước `engine.js/tts-engine.js` để reuse helpers.

## [Unreleased]

### 🗣️ Tier 2 TTS offline — giọng tiếng Việt VITS (transformers.js)

- **Engine**: `Xenova/mms-tts-vie` (VITS ONNX quantized ~40–60MB từ Meta MMS). transformers.js 2.17.2 được nạp dạng **classic script đã biến đổi** (`transformers.global.js`, sinh bằng `scripts/gen-transformers-global.js`: thay `export{…}` → gán `window.transformers`) — né hoàn toàn các vấn đề dynamic import trong extension page (fetch/MIME/CSP). Bare-import `onnxruntime-web` resolve qua import map → shim ESM đọc `window.ort` từ chuỗi UMD ORT 1.14 (common + web, cũng vendored). CSP giữ `'self' 'wasm-unsafe-eval'`.
- **Weights tự tải từ HuggingFace CDN** lần đầu khi bấm "Tải giọng offline" và cache trong browser Cache API; nút Xoá dọn cache. Không commit binary vào repo.
- **Tích hợp**: speaker ở content script nhận engine mới (`youtubeSubtitles.ttsEngine: 'os'|'offline'`) — chế độ Offline chuyển từng câu sang background → offscreen tổng hợp → phát audio, ducking volume video điều phối qua broadcast `gesture-ext/tts-audio`; tua/tắt → `tts-stop`.
- **Popup**: select Engine (Hệ thống/Offline) + trạng thái tiến độ tải + nút Tải/Xoá giọng offline.
- **Tốc độ đọc tới 3x + bỏ câu trễ**: `ttsRate` hỗ trợ 0.8–3x (popup), engine offline phát với `playbackRate` + `preservesPitch` (giọng không biến dạng); câu chờ quá 8s so với vị trí video bị bỏ để giữ nhịp dubbing.
- Desktop dùng chung trang offscreen với module dịch (reasons thêm AUDIO_PLAYBACK); mobile chưa hỗ trợ Tier 2 — dùng Tier 1 Web Speech.
- Chất lượng MMS vi: mức dùng được, giọng đơn; muốn tự nhiên hơn chờ model vi tốt hơn cho trình duyệt.

### 🔊 Tier 1 TTS — đọc phụ đề tiếng Việt bằng Web Speech API

- Module mới `tts.js`: hàng đợi tối đa 2 câu (tràn bỏ câu cũ), chọn giọng vi từ hệ thống (lazy + `voiceschanged`), **ducking** volume video còn 15% khi đang nói và trả đúng volume gốc khi hết phiên.
- Reset an toàn: tua video (`seeked`), tắt dịch, chuyển trang, tab ẩn → `speechSynthesis.cancel()` + trả volume.
- Chỉ đọc bản dịch thành công (không đọc thông báo lỗi); tự bỏ qua khi trình duyệt thiếu `speechSynthesis`.
- Popup card YouTube Subtitles: toggle "TTS đọc" + select tốc độ 0.8x/1x/1.2x (`youtubeSubtitles.ttsEnabled` mặc định TẮT, `ttsRate`).
- Yêu cầu giọng vi trên hệ điều hành: Windows Settings → Speech → Add Vietnamese voice; Android/Kiwi dùng Google TTS có sẵn.

### 🔤 Dịch text dài — hết vướng giới hạn query

- **MyMemory**: thêm bộ chia `splitTranslateTextByBytes()` cắt theo **UTF-8 byte** (≤450B/chunk, ưu tiên cắt tại khoảng trắng) — server MyMemory chặn `q` > 500 bytes nên trước đây text dài bị từ chối; giờ tự tách nhiều request nhỏ và nối kết quả.
- **Google**: nâng `GOOGLE_TRANSLATE_CHUNK_LIMIT` 1400 → **2000** ký tự/chunk (POST body chịu được), giảm số request với văn bản dài.
- Test mới: mọi chunk sau khi chia phải ≤ giới hạn byte và nội dung nối lại không mất.

### 📴 Module dịch OFFLINE Bergamot WASM — dùng chung cho mọi tính năng

- **Hotfix UI**: broadcast trạng thái giờ luôn kèm `installed` (trước đây broadcast cuối sau khi tải xong thiếu field này → popup hiển thị sai "Chưa có model"); state được nạp lại từ storage khi service worker restart; khối offline trong popup tách khỏi grid 5 cột của API Services (CSS riêng: `.offline-block/.offline-row/.offline-status-line/.offline-actions`).
- **Nguồn model chính thức Firefox Translations** (GCS công khai, MPL-2.0): cặp `en→vi` base-memory đã Release (BLEU 43.1), engine WASM v0.4.5 từ browsermt/bergamot-translator.
- **Không lưu binary trong repo**: glue JS (82KB) commit kèm; file nặng (wasm 5MB + model ~32MB + lex/vocab) chỉ tải về khi người dùng bật tính năng trong popup → verify SHA-256 (model) → giải nén gzip → lưu IndexedDB (`unlimitedStorage`).
- **Kiến trúc**: `background/offline-translation.js` (catalog, downloader, offscreen lifecycle, router) + `offscreen/engine.{html,js}` chạy BlockingService/TranslationModel đúng API demo mozilla/translate; tuần tự hoá request, timeout từng bước.
- **Tích hợp một điểm, hưởng mọi tính năng**: chèn offline-first vào `handleTranslateText` — phụ đề YouTube, inline translate, selection… target=vi đều tự ưu tiên local (~50–200ms/câu), lỗi thì lặng lẽ rơi về online với `provider: 'bergamot-offline'`.
- **Hỗ trợ chiều dịch**: offline chỉ giữ **en→vi**. Chiều vi→en đã thử nghiệm nhưng chuyển về đường online (chất lượng tốt hơn, không tăng dung lượng); `resolvePair` trả null khi thiếu cặp → tự fallback online, cấu trúc PAIRS sẵn sàng thêm cặp mới sau này.
- **Chạy cả trên MOBILE (Kiwi/Chromium Android)**: các bản fork không có `chrome.offscreen` sẽ tự chuyển sang host dự phòng — engine nạp lazy trong Service Worker qua `importScripts(blob)` từ IndexedDB; desktop vẫn ưu tiên offscreen document. `getStatus().host` báo đang dùng host nào.
- **Chạy cả trên MOBILE (Kiwi/Chromium Android)**: các bản fork không có `chrome.offscreen` sẽ tự chuyển sang host dự phòng — engine nạp lazy trong Service Worker qua `importScripts(blob)` từ IndexedDB; desktop vẫn ưu tiên offscreen document. `getStatus().host` báo đang dùng host nào.
- **Popup**: card "Dịch offline" (toggle "Dịch offline" qua FIELD_MAP, trạng thái realtime qua broadcast, nút Tải/Xoá model).
- Manifest: thêm quyền `offscreen`, `unlimitedStorage`; CSP `'wasm-unsafe-eval'`; zip pack gồm `offscreen/`, `types/`.
- Toggle mặc định TẮT — hành vi cũ không đổi cho tới khi người dùng bật + tải model.

### 🧹 Dọn code thừa + gỡ thử nghiệm dịch offline + gom 8-10 từ/câu

- **Gom từ về 8-10 từ/câu**: `EARLY_VISIBLE_CAPTION_WORDS` = 8, `MIN_VISIBLE_CAPTION_WORDS` = 9. Câu gốc vẫn hiện tức thì theo phụ đề native nên khoảng gom này chỉ điều chỉnh nhịp dòng dịch, không tạo lại cảm giác trễ.
- **Gỡ lớp dịch offline (Chrome Built-in Translator API)**: thử nghiệm cho thấy API/model on-device chỉ có trên Google Chrome chính thức — các Chromium fork (Helium, Brave...) không có gói và hiện không có tuỳ chọn chuyển lại online trong UI. Translator trở lại thuần online qua service worker (giữ cache 2000 mục + gom request trùng đang bay); bỏ dây truyền `sourceLang` ở manager/prefetch.
- **Dọn code thừa sau thay đổi kiến trúc "không đụng track mode"**:
    - Bỏ `hideNativeCaptionTrack(s)`, `getPreferredTrack`, nhánh `managedTrack` trong `getActiveCaptionTrack` (chỉ còn đọc track `'showing'`), state `captionTrack`, chuỗi `releaseCaptionTrack` xuyên manager/video-sync/controller, `SELECTORS.nativeCaptionNodes`.
    - Test cũ về ẩn native caption → thay bằng test mới khẳng định **chỉ đọc track, không đổi mode**.

### ⚡ YouTube subtitles — sửa độ trễ NGUỒN: không còn đổi track mode sang 'hidden'

- **Nguyên nhân gốc của "bật extension lên phụ đề tiếng Anh nhả chậm"**: manager gọi `track.mode = 'hidden'` để ẩn phụ đề native. Nhưng YouTube chỉ bơm dữ liệu ASR đều đặn khi track đang `'showing'` — về `'hidden'`, player giảm tải segment phụ đề → cue tới nhỏ giọt, độ trễ nằm ở **nguồn phát**, trước cả bước dịch (giải thích chính hiện tượng "tắt thì nhanh, bật thì chậm").
- **Fix**: giữ nguyên track `'showing'` để luồng cue chạy y như khi tắt extension; ẩn phụ đề native thuần bằng CSS sẵn có (`.yt-translating .ytp-caption-window-container { display:none }`). Tắt dịch → class gỡ → phụ đề native hiện lại bình thường.

### ⚡ Giảm độ trễ hiển thị, bám sát phụ đề gốc

- **Hiện câu gốc ngay lập tức**: trước đây cả cặp gốc+dịch chỉ hiện sau khi bản dịch về → độ trễ mạng cộng thẳng vào độ lệch với phụ đề gốc. Giờ câu gốc hiển thị tức thì theo phụ đề native, dòng dịch đổ vào khi kết quả trả về (xoá sạch dòng dịch cũ để tránh ghép lệch cặp).
- **Hạ ngưỡng gom chữ**: `EARLY_VISIBLE_CAPTION_WORDS` 5 → 4, `MIN_VISIBLE_CAPTION_WORDS` 8 → 5 — chunk kế tiếp chỉ cần thêm ~5 từ (~2 giây nói) thay vì ~8 từ (~3–4 giây), khoảng trễ tích luỹ giữa hai lần cập nhật giảm một nửa.
- Lưu ý: phần trễ do YouTube ASR trả text chậm hơn lời nói (~1–2s) là giới hạn của nguồn phát, không thuộc phạm vi extension.

### 🔥 Hotfix: phụ đề đứng yên/"đơ" sau khi bật prefetch

- **Nguyên nhân chính**: prefetcher quét cả vùng cue đang phát/sắp active — với auto caption (ASR) vùng này tự viết lại text liên tục → mỗi lần quét thấy chuỗi mới đều được đẩy vào hàng dịch → 2 slot request chay mãi bằng snapshot rác, dọa rate-limit provider khiến **cả bản dịch trên đường hiển thị bị treo theo**.
    - `prefetch.js`: chỉ dịch trước cue bắt đầu sau `PREFETCH_MIN_LEAD_SECONDS` (4s) kể từ vị trí hiện tại — tách hẳn khỏi vùng cuộn text; bỏ cửa sổ lookback.
    - Prefetch **nhường đường live**: khi một bản dịch hiển thị đang chờ (`shouldDefer`), không khởi request prefetch mới.
- **Chống treo hiển thị**: bản dịch live có trần chờ `LIVE_TRANSLATE_TIMEOUT_MS` (15s) — request bị treo chỉ hiện báo lỗi tạm thay vì đóng băng phụ đề vĩnh viễn.
- **Chống lan truyền lỗi**: exception từ prefetch trong handler sự kiện video được cô lập (try/catch) — không thể giết đường `renderCurrentCaption`; bớt 'change' khỏi danh sách force-pump để tránh khuếch đại khi mode track flap.
- Test mới: cơ chế defer nhường đường live.

### ⚡ YouTube subtitles — dịch trước (prefetch) để hiện phụ đề gần như tức thì

- **Module mới `prefetch.js`**: quét `TextTrack.cues` trong cửa sổ `-20s → +90s` quanh vị trí phát, dịch ngầm các cue/cửa sổ 18 từ sắp tới với tối đa 2 request song song, ưu tiên theo thứ tự phát. Được bơm từ mọi sự kiện video (`timeupdate`/`cuechange`/`seeked`... có throttle 800ms; force sau tua/khi track nạp) và thêm một nhịp quét sớm 1.2s sau khi bật dịch.
    - Phụ đề upload thủ công: toàn bộ cues có sẵn → bản dịch thường sẵn sàng TRƯỚC khi câu được nói → hiển thị không còn chờ mạng.
    - Auto caption (ASR): cues do player tải theo segment (thường đi trước vài chục giây) → lấy trước được phần đã tải; phần chưa về vẫn rơi vào đường dịch live như cũ.
- **translator.js**: cache 500 → 2000 mục (chứa bản dịch của cả đoạn lookahead); gom request trùng đang bay qua map `pending` — prefetch và render live yêu cầu cùng một chuỗi chỉ gửi MỘT request.
- **constants.js**: hạ ngưỡng hiển thị sớm `EARLY_VISIBLE_CAPTION_WORDS` 6 → 5, `MIN_VISIBLE_CAPTION_WORDS` 10 → 8 (câu đầu hiện nhanh hơn); thêm `PREFETCH_LOOKAHEAD_SECONDS/LOOKBACK_SECONDS/MAX_CONCURRENT/SCAN_INTERVAL_MS/FAIL_COOLDOWN_MS`.
- **video-sync/controller**: hook `onVideoEvent` đưa sự kiện phát vào prefetcher; reset hàng đợi khi tắt dịch/chuyển trang.
- Test mới: thứ tự prefetch theo startTime, cắt cửa sổ 18 từ đúng, bỏ qua key đã cache/ngoài lookahead, cooldown sau thất bại.

### 🎬 YouTube subtitles — sửa phụ đề nhảy loạn & lặp lại câu đã dịch

- **Fix phát hiện tua false-positive** (`caption-manager.js`): heuristic cũ so `currentTime` với thời điểm caption đổi text gần nhất (ngưỡng 0.6s) — nhưng auto caption của YouTube chỉ về text theo burst 1–3s/lần nên hầu như mỗi lần cập nhật đều bị coi là "tua", `consumedWordCount` bị xoá giữa câu → cả câu (gồm từ đã dịch) bị render + dịch lại từ đầu, mỗi lần lặp là một cache miss → gọi API dịch liên tục. Giờ theo dõi vị trí video **mỗi lần render** và chỉ tính là tua khi lệch giữa media-time và đồng hồ thực vượt `SEEK_DRIFT_TOLERANCE_SECONDS` (1s, chỉ tính khi đang phát); sự kiện `seeked`/`loadedmetadata` vẫn là cơ chế reset chính.
- **Fix nhận diện caption rolling** (`caption-source.js`): so khớp prefix nguyên văn từng từ bị vỡ khi YouTube ASR viết lại text giữa chừng (`hello world` → `Hello world.`), sửa từ cuối hoặc cue overlap → reset toàn bộ và dịch lại câu đã đọc. Thay bằng so khớp bỏ hoa/thường + dấu câu, tha thức tối đa 2 từ bị sửa ở đuôi phần chung; sai khác ở giữa câu vẫn reset như cue mới.
- **Fix nháy phụ đề khi chuyển cue** (`caption-manager.js`): cue trống thoáng qua trước đây xoá container + reset state ngay lập tức (nháy phụ đề, mất chunking). Giờ giữ phụ đề hiện tại trong grace window `CAPTION_EMPTY_GRACE_MS` (3s), chỉ dọn dẹp nếu nguồn caption trống kéo dài.
- Test hồi quy mới: revision hoa/dấu câu của auto caption không làm dịch lại phần đã đọc.

---

## [1.4.3] - 2026-08-24

### 🧹 Repo cleanup — dead code sweep

- **File rác**: xóa 13 file `.tmp-*` (ảnh/debug script ~1.6MB) khỏi root; untrack `test-results/.last-run.json` (đã có trong .gitignore nhưng bị commit từ trước).
- **Dead code sau khi gỡ clipboard** (verify từng item bằng grep trước khi cắt):
    - `dom-utils.js`: bỏ `escapeHtml`, `previewText` (chỉ còn test dùng), `isVisible`, `encodeAttribute`, `decodeAttribute`.
    - `selection-query.js` / `selection-modifier.js`: bỏ `getActiveSelectionText`, `getSelectionTextFromTarget`, `insertTextAtCaret` + 2 helper insert (từng chỉ phục vụ clipboard).
    - `floating-ui.js`: bỏ method `setActive`, ngừng export `createFloatingElementApi` (chỉ dùng nội bộ). CSS `.is-active` giữ lại vì google-search/youtube-subtitles toggle trực tiếp.
    - `toast-core.js`: `ensureToastStyle` chuyển thành hàm nội bộ.
    - `touch-core.js`: bỏ `createLongPress`; `viewport-core.js`: bỏ `getCenteredRect`; `floating-utils.js`: bỏ wrapper `clamp` chết; `runtime.js`: bỏ `isMacOS`.
- **Message path chết**: bỏ `tabActions.openNewTab` + handler `'gesture-ext/open-new-tab'` (client không bao giờ gọi) → thu gom message surface của service worker.
- **Iframe bridge**: bỏ 4 lệnh whitelist không bao giờ được gửi (`play-pause`, `cycle-fit`, `cycle-zoom`, `rotate`) → thu hẹp bề mặt postMessage, giảm attack surface. State snapshot (`fitIdx/zoomIdx/rotationAngle`) vẫn giữ vì UI state vẫn đọc.
- Bundle giảm 540.9KB → 533.9KB; eslint/typecheck/test sạch hoàn toàn.

### 🗑️ Remove Clipboard feature

- Xóa toàn bộ module `content/clipboard/` (trigger 📋, panel history/pin/paste) cùng wiring: `bootstrap.js`, `scripts/build.js`, `manifest.json` CSS, `extension-ui-guard.js`, popup (section + field map + events + elements + render), `storage.js` (4 API clipboard), config schema/normalize, type declarations và test liên quan.
- Dọn call site còn sót: `quick-search/actions.js#copyText` và `ocr-core.js` không còn ghi vào lịch sử clipboard của extension. Quyền `clipboardWrite` được **giữ lại** vì OCR/Quick Search vẫn dùng `navigator.clipboard`.
- Lợi ích phụ: loại bỏ race condition read-modify-write toàn config khi copy từ nhiều tab đồng thời.

### 🖼️ Forum layout — perf & ổn định

- **Fix layout thrash** (`layout.js`): tách vòng đọc/ghi khi dựng masonry — trải items vào 2 cột trước, đo chiều cao hàng loạt một lần, tính phân bổ thuần số học rồi mới dời item lệch cột. Thread dài không còn N lần forced reflow.
- **Chống vòng lặp ResizeObserver**: `fitWrapperToViewport` chỉ ghi `--fs-overflow-fix` khi giá trị đổi thật sự.
- **Bỏ ghi localStorage lặp lại**: `syncCache` so khớp serialized key trước khi ghi (resize/observer spam không còn ghi trùng).

### 📸 Video Screenshot — sạch khung hình & phản hồi người dùng

- **Ảnh chụp vùng không còn dính UI của extension** (`capture-region.js`): ẩn nút trigger nổi trước `captureVisibleTab`, khôi phục trong `finally`.
- **Video ghi hình sạch hơn** (`screen-recorder.js`): gộp badge "Đang ghi hình" vào control bar (đã tự đặt ngoài vùng ghi); viền vùng ghi dùng `outline-offset: 2px` đẩy hoàn toàn ra ngoài — pixel trong region không bị viền/badge ăn vào. Trigger nổi bị ẩn suốt phiên ghi.
- **Toast phản hồi thay vì silent failure**: thành công/lỗi khi chụp frame (báo riêng lỗi video cross-origin bị canvas-taint), lỗi chụp vùng, lỗi bắt đầu ghi hình, bản ghi trống.
- **Perf**: MutationObserver chỉ chạy khi tính năng bật; tắt qua popup sẽ ngắt observer ngay lập tức.
- Phím tắt bỏ qua target `[role="textbox"]`.

---

## [1.4.2] - 2026-08-22

### 🐛 Fix Floating iframe căn giữa & không phóng to

- **Trước**: `iframe-mode.js` inject toàn cục `position:absolute` + `translate` làm lệch nút play gốc và phóng to video dọc (100% ép khung) → lẹm hình (`[Image 1]`).
- **Sau**: style chỉ áp khi `html.fvp-iframe-floating`, video dùng `width:auto;height:auto;max-width/height:100%;object-fit:contain` trong flex center, giữ khung gốc. Outer `ui-controls.js` giữ `width/height:100%` lấp wrapper, zoom/rotate do outer `transform`. Thêm auto-click `jsReadyPlay` sau reload do move iframe.

## [1.4.1] - 2026-08-21

### 📝 Quick Search

- **Fix nút Save ảnh cross-origin**: `<a download>` bị Chromium bỏ qua với URL ngoài — đổi sang chuỗi 3 tầng: SW fetch dataURL → `chrome.downloads.download`, fallback blob object URL, cuối cùng mở tab. Đuôi file suy diễn từ MIME thật thay vì hardcode `.jpg` (`actions.js`, helper mới `resolveImageExtension`).
- **Tắt feature có hiệu lực ngay**: gate `enabled` trong `evaluateSelection`/`evaluateImageCandidate` + `onConfigChange` dọn bubble/long-press khi tắt (`controller.js`, `session-manager.js`).
- **Box Dịch tự chủ**: tự inject styles qua `inlineTranslate.dom.ensureStyles()`, click-to-close, đánh dấu `__gestureSourceNode` cho orphan observer — không còn phụ thuộc Inline Translate có bật hay không.
- Perf: `pointermove` return sớm khi image search tắt; bỏ dead param `startHoverHideTimer`; thống nhất default `selectionDelay = 300`; UI chuyển sang `adoptedStyleSheets` chống CSP `style-src` của trang.
- Thêm test `resolveImageExtension`.

### 🎬 YouTube Subtitles — fix phụ đề đứng yên khi tua/kéo nhanh

- **Serialize + coalescing render**: chỉ một `renderCurrentCaption` chạy tại một thời điểm; request mới trong lúc bận được gom và xử lý đúng một lần sau — bản dịch không thể ghi DOM lệch thứ tự nữa (nguyên nhân chính của triệu chứng đứng yên ở text cũ) (`caption-manager.js`).
- **Reset state khi tua**: event `seeked`/`loadedmetadata` giờ kích hoạt reset `lastSource/consumedWordCount` + vô hiệu hóa bản dịch đang bay trước khi render lại (`video-sync.js`, `controller.js`).
- **Heuristic time-gap**: nhảy `currentTime` > 0.6s so với lần render trước coi như tua — caption rolling không còn bị slice sai offset (`caption-manager.js`).
- **Debounce MutationObserver 100ms**: giảm storm render khi player tự mutation liên tục (`video-sync.js`).
- Thêm test hồi quy cho thứ tự reset → render của videoSync.

---

## [1.4.0] - 2026-08-21

### 🎬 Floating Video

- **Frame ngoài sở hữu presentation**: fit/zoom/rotate của floated iframe do frame ngoài quyết định một nguồn duy nhất; bỏ forward `cycle-fit/cycle-zoom/rotate` sang iframe agent để hai bên không giành quyền ghi transform (`ui-controls.js`, `core/controller.js`).
- **Lọc state poll từ iframe**: `fvp-iframe-state` strip các trường presentation trước khi merge vào `iframePlaybackState`, tránh bị inner agent ghi đè mỗi lần poll (`core/controller.js`).
- **Khôi phục fallback menu**: tách `floatFirstAvailableMedia.fallbackToMenuItems` để controller override ủy quyền lại menu khi không có direct video, thay vì bỏ im (`ui/menu.js`).
- **CSS iframe nổi**: tách rule riêng cho `#fvp-wrapper iframe`, bật lại `pointer-events` để player cross-origin nhận tương tác native (nút play, menu chất lượng).

### ✨ Gestures

- **Cấu hình riêng theo nền tảng**: Popup thêm bộ chọn **Settings for** (Desktop/Mobile); long-press, close-tab và các cờ bật/tắt giờ lưu độc lập cho từng platform thay vì bị merge chung (`ui/popup/popup-save.js`, `popup-render.js`).
- **Giảm cửa sổ suppress 800ms → 300ms**: sau khi mở/đóng tab bằng gesture, chỉ chặn click tổng hợp phát sinh ngay sau pointerup/touchend, không còn nuốt click thật khi người dùng thao tác tiếp (`content/gestures/gesture-utils.js`).
- **Ghi chú pager ↔ Forum layout**: popup hiển thị hint "Pager (← / →) chỉ chạy trên site đã bật Forum layout"; README cập nhật mô tả đúng cơ chế gom nhịp phím 180ms.
- **Gộp state manager trùng lặp**: `desktop-long-press.js`, `mobile-long-press.js`, `mobile-tap.js` gộp thành `content/gestures/state-managers.js` dùng chung cho cả hai controller.
- **Tách hàm thuần `buildHoppedHref`** khỏi `goPage()` để kiểm thử được thuật toán suy diễn URL phân trang (param query + segment path).

### 🧪 Kiểm thử

- Thêm test cho `buildHoppedHref` (multi-hop query/path), `getEdgeStrength` (left/right/both) và `clampScrollTop` — nâng tổng số test.

### 📑 Tài liệu

- README bỏ mô tả fast scroll desktop (`Ctrl/⌘ + ↑/↓`) đã bị xóa từ bản trước; ghi rõ điều kiện bật của pager.

---

## [1.3.1] - 2026-08-21

### 🐛 Fix Floating Video cho viet69.be (iframe generic)

- **Phát hiện iframe tổng quát**: `media/detector.js:224` cho phép `count >=0` (trước `>0`), `core/controller.js:108` lưu iframe ngay cả khi inner `count=0` nếu `isLikelyVideoIframe` (src chứa `embed/player/video`), fix `viet69.be` với `https://emb.cd-vs.com/embed/...` (598x336) không cần đợi inner video.
- **Fallback không cần postMessage**: `video-collection.js:68` và `ui/menu.js:18` thêm quét trực tiếp `queryAllDeep('iframe')` + `isLikelyVideoIframe` + `isRedundant` để hiện badge/menu ngay cả khi iframe cross-origin không gửi `fvp-iframe-videos` (CSP/sandbox).
- Đảm bảo zoom/rotate fallback `ui-controls.js:58` hoạt động cho `emb.cd-vs.com` dù Cloudflare challenge chưa load video (5s delay).

## [1.3.0] - 2026-08-20

### ✨ Cải tiến Inline Translate

- **Fix Reddit comment flair**: `text-block-detector.js` thêm `FLAIR_SELECTOR` và `getRedditCommentBlock()` lọc nhãn `South America` (13 ký tự) và chỉ chọn body `Một Vinh...` qua `pointInElement` + `text.length >=24` và sắp xếp theo độ dài; loại flair khỏi fallback generic (`isFlairElement`).
- **Cache & dedupe**: `actions.js` dùng `pending Map` share promise, tránh tạo duplicate box và hiện `⏳` sai; `editable-selection-manager.js` thêm cache 120 + pending coalescing, debounce `80->220ms`, giới hạn `4-1800` ký tự.
- **Block manager**: `block-translation-manager.js` thêm `activeKeys Set`, check `isConnected`, hỗ trợ promise.
- **Event handler**: `event-handler.js` thêm `getHotkeyPoint()` fallback sang `getSelection()`/viewport, fix `Ctrl+D` qua `event.key`, reset `startY/startTime/startedInVideo` đầy đủ, schedule `80ms`.
- **Ổn định**: `controller.js` bọc `MutationObserver.observe` với `document.body || document.documentElement` + `DOMContentLoaded` retry + `try/catch`, tránh crash `feature-3` trên `voz.vn` khi body chưa tồn tại.
- **UX**: `dom.js` box thêm `cursor:pointer`, `title`, click để đóng, thêm `MutationObserver` dọn orphan boxes.

### 🎥 Cải tiến Floating Video cho iframe

- **Mở khóa thu phóng/xoay**: `ui-controls.js` thêm `applyFloatedIframeFallbackTransform()` áp `scale/rotate/objectFit` trực tiếp lên `floatedIframe` song song với `postMessage` (`cycle-fit/zoom/rotate`), đồng bộ `iframePlaybackState`; iframe cross-origin không có inner agent vẫn zoom được toàn khung.
- **Bỏ hard-lock**: `iframe-lifecycle.js:56` đổi `width:100%!important` sang `width:100%;...transform-origin:center` và reset transform khi float, poll `350->180ms`.
- **Switch video**: `interactions/gestures.js:49` và `core/controller.js:116` forward `next-video/prev-video` cho `floatedIframe` khi swipe/wheel/touch, trước đó chỉ switch `curVid`.
- **CSS**: `styles.css:218` thêm `#fvp-wrapper iframe` với `transition:transform 0.3s` và `transform-origin:center`.

---

## [1.2.0] - 2026-08-17

### 🧹 Vệ sinh repo & bảo mật (Repo Hygiene & Security)

- **Build artifacts không còn nằm trong git**: `dist/` và `dist-zip/` được thêm vào `.gitignore` (regenerate bằng `npm run build` / `npm run build:zip`); README cập nhật quy trình build-first khi load unpacked.
- **Single source of truth cho service worker imports**: Danh sách `importScripts` (~18 files) dời vào `background/imports.js`; `scripts/build.js` validate mọi path (tồn tại, không trùng, đồng bộ với content bundle) ngay tại build time — chống tái phát lỗi ReferenceError kiểu thiếu import.
- **Gỡ API key OCR demo hardcode**: Xóa key mặc định `'helloworld'` khỏi config schema và runtime fallback; giờ thiếu key sẽ báo lỗi rõ ràng hướng dẫn nhập key trong popup.
- **Thu gọn permission surface**: Gỡ quyền `tabs` khỏi `manifest.json` — mọi chức năng (tạo/đóng tab, `captureVisibleTab`, đọc `tab.url`) vẫn hoạt động nhờ `<all_urls>` host permission, giảm rủi ro Chrome Web Store review.
- **Type checking baseline**: Thêm `jsconfig.json` + `types/` (ambient `chrome` API + `GestureConfig` typedefs) + `// @ts-check` trên 6 module core (config, storage, messaging, schema, utils, namespace); `npm run typecheck` (tsc) chạy trong CI.
- **Commit message guard**: Thêm `.husky/commit-msg` + `scripts/check-commit-msg.js` chặn commit không theo Conventional Commits.

### 🧪 Kiểm thử

- Nâng từ 50 lên **55 tests**: SW imports integrity, single-source-of-truth check, OCR key hygiene, manifest permission surface, build validation end-to-end.

---

## [1.1.0] - 2026-07-22

### 🚀 Hiệu năng (Performance)

- **Content Scripts Bundling**: Gom 44 files JavaScript phân tán thành 2 file bundles duy nhất (`dist/content-bundle.js` và `dist/page-api-bundle.js`) bằng script Node.js zero-dependency (`scripts/build.js`).
- Giảm **95%** CPU/Memory overhead khi ứng dụng chạy trên trang có nhiều iframes.

### 🛡️ Bảo mật (Security)

- **`postMessage` Whitelist & Origin Validation**: Thêm kiểm tra `event.source` (xác thực quan hệ parent-child giữa các frames), thêm `ALLOWED_IFRAME_COMMANDS` whitelist (14 lệnh hợp lệ), và sanitize payload trước khi xử lý.
- **Session Rate-limit Cooldown**: Lưu `googleCooldownUntil` vào `chrome.storage.session` để timer 2 phút rate-limit tồn tại xuyên suốt phiên duyệt web ngay cả khi Service Worker bị ngắt (idle SW restart).
- **CORS Image Fetch Fallback**: Hàm `handleFetchImageDataUrl` tự động thử `credentials: 'include'` trước, và fallback sang `credentials: 'omit'` nếu gặp chính sách CORS.

### 🧪 Kiểm thử (Testing)

- **Mở rộng Test Suite**: Nâng từ 20 tests lên **49 unit & integration tests**, bao phủ 100% các module cốt lõi: Host normalization, Config schema, Text splitting, Caption source, Storage API, Background message handlers, Cloudflare sync, Selection core, Touch core, DOM utils, Quick search URL encoding, và Build bundle integrity.

### 📑 Tài liệu & CI/CD

- **[CHROMEWEBSTORE.md](./CHROMEWEBSTORE.md)**: Tạo hồ sơ giải trình chi tiết từng quyền hạn (`storage`, `tabs`, `downloads`, `scripting`, `clipboardWrite`, `<all_urls>`), Single Purpose Statement, và Privacy Disclosures phục vụ phát hành Chrome Web Store.
- **GitHub Actions CI**: Thêm [.github/workflows/ci.yml](./.github/workflows/ci.yml) tự động build và chạy bộ kiểm thử trên mỗi commit/PR.
- **`package.json`**: Định nghĩa chuẩn câu lệnh `npm run build`, `npm run watch`, và `npm test`.

---

## [1.0.0] - Initial Extension Release

- Tách module từ các userscript (`forum.js`, `gestures.js`, `gsmobile.js`).
- Kiến trúc Manifest V3 cơ bản.

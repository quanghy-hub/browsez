// ==UserScript==
// @name         Telegram Web K — Giãn khung chat (Resizable + AutoFit)
// @namespace    browsez.script
// @version      1.4.0
// @description  Giãn khung tin nhắn Telegram Web bản K, chỉnh độ rộng tay + auto-fit theo cửa sổ trình duyệt. Có panel nổi tiếng Việt.
// @author       browsez
// @match        https://web.telegram.org/k/*
// @match        https://web.telegram.org/a/*
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @license      MIT
// @compatible   firefox
// ==/UserScript==

(function () {
  'use strict';

  // ---------- Config & storage (ScriptCat = Tampermonkey-compatible) ----------
  const KEY = 'tk_wide_cfg_v1';
  const VER = '1.4.0';
  const SILENT_MAX = 1800; // trần px nội bộ chống loãng màn超 rộng (không hiện UI theo yêu cầu)
  const DEFAULTS = {
    enabled: true,
    widthPct: 85,      // % so với cột chat giữa (40–100), control duy nhất
    basePx: 0,         // rộng cột lúc chỉnh tay (dùng khi tắt Auto-fit)
    autoFit: true,     // auto-fit theo khung trình duyệt (resize)
    panelVisible: true
  };

  const store = {
    get(k, fb) {
      try {
        if (typeof GM_getValue === 'function') {
          const v = GM_getValue(k, fb);
          return v === undefined ? fb : v;
        }
      } catch (_) {}
      try {
        const raw = localStorage.getItem('__tk_wide_' + k);
        return raw === null ? fb : JSON.parse(raw);
      } catch (_) { return fb; }
    },
    set(k, v) {
      try { if (typeof GM_setValue === 'function') GM_setValue(k, v); } catch (_) {}
      try { localStorage.setItem('__tk_wide_' + k, JSON.stringify(v)); } catch (_) {}
    }
  };

  let cfg = Object.assign({}, DEFAULTS, store.get(KEY, {}));

  const save = () => store.set(KEY, cfg);

  // ---------- Đo + ép PX thật (fix lỗi "co hẹp") ----------
  // Cơ chế thật của Telegram K (source tweb):
  //  .bubbles-inner { max-width: calc(var(--chat-width) - padding) }  → --chat-width do JS kẹp
  //  .bubble { --max-width: 30rem } (=480px)
  //  .bubble-content-wrapper { max-width: min(var(--max-content-width,100%), var(--max-width)) }
  // => Muốn giãn PHẢI ghi đè 2 biến này + ép trực tiếp .bubble-content-wrapper.
  // Ép .bubble { max-width } đơn thuần KHÔNG có tác dụng (v1/v2 sai ở đây).
  const styleEl = document.createElement('style');
  styleEl.id = 'tk-wide-style';

  function keepStyleLast() {
    const head = document.head || document.documentElement;
    if (styleEl.parentNode !== head || head.lastChild !== styleEl) {
      head.appendChild(styleEl); // luôn đứng cuối <head> để thắng cascade
    }
  }

  function centerWidth() {
    const center =
      document.querySelector('#column-center') ||   // bản K
      document.querySelector('#MiddleColumn') ||    // bản A
      document.querySelector('.chat');
    const w = center && center.clientWidth ? center.clientWidth
      : document.documentElement.clientWidth;
    return w || 1000;
  }

  // Trả về { container, bubble } theo PX — chỉ theo %, không có trần px trên UI
  function computePx() {
    if (!cfg.enabled) return null;
    const live = centerWidth();
    // Tắt Auto-fit: đóng băng theo rộng cột lúc chỉnh tay, không đo lại khi resize
    const base = cfg.autoFit ? live : (cfg.basePx || live);
    const container = Math.min(Math.round(base * cfg.widthPct / 100), SILENT_MAX);
    // bubble chừa chỗ avatar/padding/giờ (~120px), tối thiểu 340px
    const bubble = Math.max(340, container - 120);
    return { container, bubble };
  }

  let lastPx = null;

  function apply() {
    keepStyleLast();
    const px = computePx();
    if (!px) { styleEl.textContent = ''; lastPx = null; updateReadout(); return; }
    lastPx = px;
    const C = px.container + 'px', B = px.bubble + 'px';
    styleEl.textContent = `
/* === TK Wide v3 by browsez/script: ghi đè biến gốc --chat-width / --max-width === */
/* 1. Gốc: --chat-width là biến Telegram JS dùng để kẹp khung chat + ô nhập */
#column-center,
#column-center .chat {
  --chat-width: ${C} !important;
  --chat-input-max-width: ${C} !important;
}
/* 2. Khung chứa tin nhắn: thắng calc(var(--chat-width) - ...) */
#column-center .bubbles-inner {
  max-width: ${C} !important;
  width: 100% !important;
  margin-left: auto !important;
  margin-right: auto !important;
}
/* 3. QUYẾT ĐỊNH: --max-width mặc định 30rem (480px) + ép trực tiếp wrapper
   (wrapper mới là element bị kẹp, không phải .bubble) */
#column-center .bubble {
  --max-width: ${B} !important;
}
#column-center .bubble-content-wrapper {
  max-width: ${B} !important;
}
#column-center .bubble-content {
  max-width: 100% !important;
}
#column-center .bubble .message,
#column-center .bubble .reply {
  max-width: 100% !important;
  overflow-wrap: anywhere !important;
}
/* 4. Media: chỉ NỚI trần (420px mặc định), không ép width 100% (tránh vỡ ảnh nhỏ) */
#column-center .bubble:not(.sticker):not(.emoji-big):not(.round) .attachment {
  max-width: ${B} !important;
}
/* --- Bản A (/a/) --- */
#MiddleColumn .messages-container,
#MiddleColumn .Message-list,
#MiddleColumn .message-list-container {
  max-width: ${C} !important;
}
#MiddleColumn .Message,
#MiddleColumn .message-content {
  max-width: ${B} !important;
}
`;
    updateReadout();
  }

  // Re-apply khi Telegram render lại DOM (SPA) + khi resize (auto-fit đo lại)
  let raf = 0;
  const scheduleApply = () => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(apply);
  };
  new MutationObserver(() => { keepStyleLast(); scheduleApply(); }).observe(document.documentElement, {
    childList: true, subtree: true
  });
  window.addEventListener('resize', () => { if (cfg.autoFit && cfg.enabled) scheduleApply(); }, { passive: true });

  // Đọc số PX thật lên panel để user thấy có tác dụng
  function updateReadout() {
    const el = document.querySelector('#tk-wide-val');
    if (!el) return;
    if (!cfg.enabled || !lastPx) { el.textContent = cfg.widthPct + '% (tắt)'; return; }
    el.textContent = `${cfg.widthPct}% ≈ ${lastPx.container}px → bubble ${lastPx.bubble}px`;
  }

  // ---------- Panel nổi gọn (1 hàng %, không pixel) ----------
  // Class prefix tkw-* để không đụng class .row/.tgl... của Telegram K
  // (đụng tên là panel bị đè thành dọc như ảnh user gửi).
  function buildPanel() {
    const dup = document.getElementById('tk-wide-panel');
    if (dup) { if (dup.dataset.ver === VER) return; dup.remove(); } // gỡ panel bản cũ / script trùng

    const panel = document.createElement('div');
    panel.id = 'tk-wide-panel';
    panel.dataset.ver = VER;
    panel.innerHTML = `
      <div id="tk-wide-head">
        <span>↔ Giãn khung chat</span>
        <button data-act="hide" title="Ẩn panel (mở lại từ menu ScriptCat)">–</button>
      </div>
      <button class="tkw-tgl" data-act="on"><span class="tkw-dot"></span><span>Bật giãn khung</span></button>
      <button class="tkw-tgl" data-act="fit"><span class="tkw-dot"></span><span>Auto-fit trình duyệt</span></button>
      <div class="tkw-row">
        <button data-act="dec" title="Hẹp lại">−</button>
        <input id="tk-wide-pct" type="number" min="40" max="100" step="5"><span class="tkw-unit">%</span>
        <button data-act="inc" title="Rộng ra">+</button>
      </div>
      <div class="tkw-read"><b id="tk-wide-val"></b></div>
      <div class="tkw-row">
        <button data-act="reset">Reset</button>
        <button data-act="hide">Ẩn</button>
      </div>
    `;

    Object.assign(panel.style, {
      position: 'fixed', right: '12px', bottom: '12px', zIndex: '2147483647',
      width: '230px', padding: '10px 12px', fontSize: '13px', fontFamily: 'system-ui, sans-serif',
      background: 'rgba(20,22,28,.94)', color: '#fff', borderRadius: '12px',
      boxShadow: '0 8px 28px rgba(0,0,0,.35)', userSelect: 'none'
    });

    const css = document.createElement('style');
    css.textContent = `
      #tk-wide-panel { font-family: system-ui, sans-serif !important; }
      #tk-wide-panel .tkw-row { display:flex !important; flex-direction:row !important; flex-wrap:nowrap !important; align-items:center !important; justify-content:center !important; gap:8px !important; margin:8px 0 !important; }
      #tk-wide-panel .tkw-row > * { flex:0 0 auto !important; width:auto !important; margin:0 !important; }
      #tk-wide-panel button { background:#2a2e38; color:#fff; border:1px solid #555; border-radius:8px; padding:3px 10px; cursor:pointer; font-size:13px; line-height:1.5; opacity:1; }
      #tk-wide-panel button:hover { background:#3a4050; }
      #tk-wide-panel button:active { transform: translateY(1px); }
      #tk-wide-panel .tkw-row button { min-width:36px; font-size:15px; }
      #tk-wide-panel .tkw-tgl { display:flex; align-items:center; gap:8px; width:100%; margin:6px 0; text-align:left; }
      #tk-wide-panel .tkw-tgl .tkw-dot { flex:0 0 auto; width:12px; height:12px; border-radius:50%; background:#666; border:1px solid #888; }
      #tk-wide-panel .tkw-tgl.on .tkw-dot { background:#35c759; border-color:#35c759; }
      #tk-wide-panel input[type=number] { width:56px; background:#111; color:#fff; border:1px solid #555; border-radius:6px; padding:2px 4px; font-size:13px; text-align:center; opacity:1; }
      #tk-wide-panel .tkw-unit { opacity:.8; }
      #tk-wide-panel .tkw-read { margin:6px 0; font-size:12px; opacity:.9; text-align:center; }
      #tk-wide-head { display:flex; justify-content:space-between; align-items:center; font-weight:600; cursor:move; }
    `;
    panel.appendChild(css);
    document.body.appendChild(panel);

    const $ = (id) => panel.querySelector('#' + id);
    const pct = $('tk-wide-pct');

    const sync = () => {
      pct.value = cfg.widthPct;
      panel.querySelector('[data-act="on"]').classList.toggle('on', cfg.enabled);
      panel.querySelector('[data-act="fit"]').classList.toggle('on', cfg.autoFit);
      panel.style.display = cfg.panelVisible ? 'block' : 'none';
      updateReadout();
    };
    sync();

    const setPct = (v) => {
      cfg.widthPct = Math.min(100, Math.max(40, Math.round(v) || DEFAULTS.widthPct));
      if (!cfg.autoFit) cfg.basePx = centerWidth(); // đóng băng nền đo lúc chỉnh tay
      save(); scheduleApply(); sync();
    };
    const hide = () => { cfg.panelVisible = false; save(); sync(); };

    pct.onchange = () => setPct(+pct.value);
    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b || !panel.contains(b)) return;
      const act = b.dataset.act;
      if (act === 'on') { cfg.enabled = !cfg.enabled; save(); apply(); sync(); }
      else if (act === 'fit') { cfg.autoFit = !cfg.autoFit; if (!cfg.autoFit) cfg.basePx = centerWidth(); save(); apply(); sync(); }
      else if (act === 'inc') setPct(cfg.widthPct + 5);
      else if (act === 'dec') setPct(cfg.widthPct - 5);
      else if (act === 'reset') { cfg = Object.assign({}, DEFAULTS, { panelVisible: true }); save(); apply(); sync(); }
      else if (act === 'hide') hide();
    });

    // kéo panel bằng head
    const head = panel.querySelector('#tk-wide-head');
    let sx = 0, sy = 0, ox = 0, oy = 0, drag = false;
    head.addEventListener('mousedown', (e) => {
      drag = true; sx = e.clientX; sy = e.clientY;
      const r = panel.getBoundingClientRect(); ox = r.left; oy = r.top;
      panel.style.left = ox + 'px'; panel.style.top = oy + 'px';
      panel.style.right = 'auto'; panel.style.bottom = 'auto';
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      panel.style.left = (ox + e.clientX - sx) + 'px';
      panel.style.top = (oy + e.clientY - sy) + 'px';
    });
    window.addEventListener('mouseup', () => { drag = false; });

    // menu ScriptCat để mở lại panel
    try {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand('Hiện panel Giãn khung', () => {
          cfg.panelVisible = true; save(); sync();
        });
        GM_registerMenuCommand('Bật/Tắt giãn khung', () => {
          cfg.enabled = !cfg.enabled; save(); apply(); sync();
        });
      }
    } catch (_) {}
  }

  const boot = () => { keepStyleLast(); apply(); buildPanel(); updateReadout(); };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
  // Telegram render chậm (SPA) + cột chat lúc đầu width=0 → đo lại vài lần
  window.addEventListener('load', scheduleApply);
  setTimeout(scheduleApply, 1500);
  setTimeout(scheduleApply, 3000);
  setTimeout(scheduleApply, 6000);

  // Debug: mở Console (F12) gõ __tkWide() để kiểm tra script có chạy không
  try {
    window.__tkWide = function () {
      apply();
      return {
        version: VER, cfg, px: lastPx,
        columnFound: !!document.querySelector('#column-center'),
        styleActive: styleEl.textContent.length
      };
    };
    console.log('[TK Wide] loaded v' + VER + ' — gõ __tkWide() để kiểm tra');
  } catch (_) {}
})();

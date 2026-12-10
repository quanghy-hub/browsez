'use strict';

try {
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  ) {
    document.documentElement.classList.add('is-android');
    const h = window.screen && window.screen.height;
    if (typeof h === 'number' && h > 0) {
      document.documentElement.style.setProperty('--popup-h', `${h}px`);
    }
  }
} catch (_e) {
  /* Sizing is progressive enhancement; CSS fallbacks still apply. */
}

const $ = (id) => document.getElementById(id);

let items = [];

function send(msg) {
  return chrome.runtime.sendMessage(msg);
}

function hostOf(u) {
  try {
    return new URL(u).host;
  } catch (_e) {
    return '';
  }
}

function setStatus(msg) {
  $('clipStatus').textContent = msg || '';
}

function render() {
  const query = $('clipSearch').value.trim().toLowerCase();
  const list = $('clipList');
  list.textContent = '';
  const shown = query
    ? items.filter((it) => it.text.toLowerCase().includes(query))
    : items;
  for (const item of shown) {
    const li = document.createElement('li');
    li.className = 'clip-item';

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'clip-item-main';
    main.textContent = item.text;
    main.title = item.text;
    main.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(item.text);
        window.close();
      } catch (_e) {
        setStatus('Không ghi được vào bộ nhớ tạm của trình duyệt.');
      }
    });

    const meta = document.createElement('span');
    meta.className = 'clip-meta';
    meta.textContent = hostOf(item.sourceUrl);

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'clip-del';
    del.textContent = '×';
    del.setAttribute('aria-label', 'Xóa mục này');
    del.addEventListener('click', async (event) => {
      event.stopPropagation();
      const res = await send({ type: 'clip-delete', id: item.id });
      if (res && res.ok) {
        items = res.items || [];
        render();
      }
    });

    li.append(main, meta, del);
    list.append(li);
  }
  $('clipEmpty').hidden = shown.length !== 0;
}

function fillSettings(settings) {
  if (!settings) return;
  $('clipWorkerUrl').value = settings.workerUrl || '';
  $('clipApiCode').value = settings.apiCode || '';
  $('clipPassphrase').value = settings.passphrase || '';
}

async function doSync() {
  const btn = $('clipSyncNow');
  btn.disabled = true;
  try {
    const res = await send({ type: 'clip-sync' });
    if (res) {
      if (Array.isArray(res.items)) items = res.items;
      render();
      setStatus(res.status || res.error || '');
    }
  } catch (_e) {
    setStatus('Lỗi đồng bộ: không gọi được extension nền.');
  } finally {
    btn.disabled = false;
  }
}

async function init() {
  const res = await send({ type: 'clip-init' });
  if (!res) return;
  items = Array.isArray(res.items) ? res.items : [];
  fillSettings(res.settings);
  setStatus(res.status || '');
  render();
  if (res.settings && res.settings.apiCode && res.settings.passphrase) {
    await doSync();
  }
}

$('clipSearch').addEventListener('input', render);

$('clipClear').addEventListener('click', async () => {
  const res = await send({ type: 'clip-clear' });
  if (res && res.ok) {
    items = res.items || [];
    render();
    setStatus('Đã xóa hết lịch sử clipboard (đồng bộ khi bấm Đồng bộ ngay).');
  }
});

$('clipSaveSettings').addEventListener('click', async () => {
  const res = await send({
    type: 'clip-save-settings',
    settings: {
      workerUrl: $('clipWorkerUrl').value,
      apiCode: $('clipApiCode').value,
      passphrase: $('clipPassphrase').value,
    },
  });
  if (res && res.ok) setStatus('Đã lưu cài đặt đồng bộ.');
});

$('clipSyncNow').addEventListener('click', doSync);

init().catch(() => {
  setStatus('Không kết nối được với nền ClipSync. Hãy đóng và mở lại popup.');
  render();
});

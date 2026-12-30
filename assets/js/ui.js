/** 行测经纬 · 界面基础工具：图标、转义、时间和可访问浮层。 */

const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9.5 21v-6h5v6"/>',
  library: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="M8 7h8M8 11h6"/>',
  review: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  analytics: '<path d="M3 3v18h18"/><path d="M8 17v-5M13 17V8M18 17v-8"/>',
  settings: '<path d="M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1"/><circle cx="15" cy="6" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="17" cy="18" r="2"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4.2-4.2"/>',
  check: '<path d="m5 12.5 4.3 4.3L19 7"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  chevronLeft: '<path d="m15 6-6 6 6 6"/>',
  arrowRight: '<path d="M4 12h16M14 6l6 6-6 6"/>',
  arrowLeft: '<path d="M20 12H4M10 6l-6 6 6 6"/>',
  arrowUpRight: '<path d="M7 17 17 7M8 7h9v9"/>',
  bookmark: '<path d="M6 4h12v17l-6-4-6 4V4z"/>',
  note: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
  editKey: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.2 2"/>',
  flame: '<path d="M12 22c4 0 7-2.7 7-6.8 0-4.6-4.3-7.3-4-11.2-2.7 1.2-4.5 3.1-4.5 5.5-1.1-.5-1.8-1.5-2.1-2.8C6.8 8.5 5 10.8 5 14.2 5 18.3 8 22 12 22z"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  sparkles: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/><path d="m19 15 .8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8Z"/>',
  download: '<path d="M12 3v12M7 11l5 5 5-5M4 20h16"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5M4 20h16"/>',
  shieldCheck: '<path d="M12 22s8-3.8 8-10V5l-8-3-8 3v7c0 6.2 8 10 8 10Z"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  database: '<ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"/><path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"/>',
  hardDrive: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 13h18"/><path d="M7 17h.01M11 17h5"/>',
  monitor: '<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.2 3 14.8 0 18M12 3c-3 3.2-3 14.8 0 18"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/>',
  alert: '<path d="M12 3 2.8 19.5h18.4L12 3z"/><path d="M12 9v5M12 17h.01"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  rotateCcw: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  play: '<path d="m9 5 11 7-11 7V5z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M20 15.5A8.5 8.5 0 0 1 8.5 4 8.5 8.5 0 1 0 20 15.5Z"/>',
  auto: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17Z" fill="currentColor" stroke="none"/>',
  star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9L12 3z"/>',
  checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12.2 2.8 2.8L16.2 9"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2z"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5 9-5z"/><path d="m3 12 9 5 9-5M3 16l9 5 9-5"/>',
  bookOpen: '<path d="M2 4.5h6a4 4 0 0 1 4 4V21a3 3 0 0 0-3-3H2z"/><path d="M22 4.5h-6a4 4 0 0 0-4 4V21a3 3 0 0 1 3-3h7z"/>',
  pen: '<path d="M12 20h9"/><path d="m16.5 3.5 4 4L8 20H4v-4Z"/>',
  listCheck: '<path d="m3 7 2 2 4-4M3 17l2 2 4-4M13 7h8M13 17h8"/>',
  sliders: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  cloud: '<path d="M7 18h10a4 4 0 0 0 .7-7.9A6 6 0 0 0 6.1 8.7 4.5 4.5 0 0 0 7 18Z"/>',
};

export function icon(name, size = 20, extraClass = '') {
  const body = ICONS[name] || ICONS.info;
  return `<svg class="icon ${extraClass}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${body}</svg>`;
}

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
}

export function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function pct(value, digits = 0) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}

export function formatNumber(value) {
  return Number(value || 0).toLocaleString('zh-CN');
}

export function formatAnswer(answer) {
  if (!answer) return '未设置';
  return [...String(answer)].join('、');
}

export function typeLabel(type) {
  return type === 'multi' ? '多选题' : type === 'tf' ? '判断题' : '单选题';
}

export function typeHint(type) {
  if (type === 'multi') return '本题为多选题，可选择多个选项，选好后提交。';
  if (type === 'tf') return '本题为判断题，请判断表述是否正确。';
  return '本题为单选题，选出最合适的一项。';
}

export function formatDateTime(ts, withYear = false) {
  if (!Number.isFinite(Number(ts))) return '—';
  const d = new Date(Number(ts));
  const base = `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return withYear ? `${d.getFullYear()}年${base}` : base;
}

export function formatFullDateTime(ts) {
  if (!Number.isFinite(Number(ts))) return '—';
  const d = new Date(Number(ts));
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 把题干按自然段输出成安全 HTML，保留段落节奏。 */
export function stemHtml(text) {
  const parts = String(text || '')
    .replace(/\r\n/g, '\n')
    .split(/\n+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!parts.length) return '<p></p>';
  return parts.map((p) => `<p>${escapeHtml(p)}</p>`).join('');
}

export function highlightText(text, terms) {
  const source = String(text ?? '');
  const list = [...new Set((terms || []).filter(Boolean))].sort((a, b) => b.length - a.length);
  if (!list.length) return escapeHtml(source);
  let regex;
  try {
    regex = new RegExp(`(${list.map(escapeRegExp).join('|')})`, 'gi');
  } catch {
    return escapeHtml(source);
  }
  return source
    .split(regex)
    .map((part, index) => (index % 2 === 1 ? `<mark>${escapeHtml(part)}</mark>` : escapeHtml(part)))
    .join('');
}

export function makeSnippet(text, terms, radius = 34, max = 126) {
  const source = String(text ?? '');
  const lower = source.toLowerCase();
  let index = -1;
  for (const term of terms || []) {
    const found = lower.indexOf(String(term).toLowerCase());
    if (found >= 0 && (index < 0 || found < index)) index = found;
  }
  if (index < 0) index = 0;
  let start = Math.max(0, index - radius);
  const end = Math.min(source.length, start + max);
  if (end - start < max) start = Math.max(0, end - max);
  return `${start > 0 ? '…' : ''}${source.slice(start, end)}${end < source.length ? '…' : ''}`;
}

export function subjectClass(bank) {
  return bank?.theme?.key === 'cinnabar' ? 'subject-cinnabar' : 'subject-pine';
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------
export function showToast(message, type = 'success', duration = 2800) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  while (region.children.length >= 3) region.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const iconName = type === 'error' ? 'alert' : type === 'info' ? 'info' : 'checkCircle';
  el.innerHTML = `${icon(iconName, 17)}<span></span>`;
  el.querySelector('span').textContent = message;
  region.appendChild(el);
  const remove = () => {
    if (!el.isConnected) return;
    el.classList.add('is-leaving');
    setTimeout(() => el.remove(), 240);
  };
  const timer = setTimeout(remove, Math.max(1400, duration));
  el.addEventListener('click', () => {
    clearTimeout(timer);
    remove();
  });
}

// ---------------------------------------------------------------------------
// 可访问模态框：焦点陷阱、Esc 关闭、点击遮罩关闭、关闭后归还焦点
// ---------------------------------------------------------------------------
let activeModal = null;

export function isModalOpen() {
  return Boolean(activeModal);
}

export function closeModal({ restoreFocus = true } = {}) {
  if (!activeModal) return;
  const current = activeModal;
  activeModal = null;
  document.removeEventListener('keydown', current.keyHandler, true);
  try {
    current.onClose?.();
  } finally {
    const root = document.getElementById('modal-root');
    if (root) root.innerHTML = '';
    document.body.classList.remove('modal-open');
    if (restoreFocus && current.previous && current.previous.isConnected) {
      try {
        current.previous.focus({ preventScroll: true });
      } catch {
        // 忽略焦点归还失败。
      }
    }
  }
}

/**
 * @param {object} options
 * @param {string} options.html 模态面板内部 HTML
 * @param {string} options.labelledBy 面板内标题元素 id
 * @param {string} [options.panelClass]
 * @param {string} [options.backdropClass]
 * @param {string} [options.initialFocus] 打开后聚焦的选择器
 * @param {function} [options.onClose]
 * @param {function} [options.onKeydown] 页面级按键处理（Esc 已由模态框处理）
 */
export function openModal({
  html,
  labelledBy,
  panelClass = '',
  backdropClass = '',
  initialFocus = '',
  onClose = null,
  onKeydown = null,
}) {
  closeModal({ restoreFocus: false });
  const root = document.getElementById('modal-root');
  const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  root.innerHTML = `<div class="modal-backdrop ${backdropClass}" data-modal-backdrop><div class="modal-panel ${panelClass}" role="dialog" aria-modal="true" aria-labelledby="${labelledBy}" tabindex="-1">${html}</div></div>`;
  document.body.classList.add('modal-open');
  const backdrop = root.firstElementChild;
  const panel = backdrop.querySelector('.modal-panel');

  backdrop.addEventListener('click', (event) => {
    const closer = event.target.closest('[data-modal-close]');
    if (closer && panel.contains(closer)) {
      closeModal();
      return;
    }
    if (event.target === backdrop) closeModal();
  });

  const focusables = () =>
    [...panel.querySelectorAll('a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])')].filter(
      (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden',
    );

  const keyHandler = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeModal();
      return;
    }
    if (typeof onKeydown === 'function') {
      onKeydown(event);
      if (event.defaultPrevented) return;
    }
    if (event.key === 'Tab') {
      const list = focusables();
      if (!list.length) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement;
      if (!panel.contains(active)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      } else if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', keyHandler, true);
  activeModal = { previous, keyHandler, onClose, panel, backdrop };

  const target = (initialFocus && panel.querySelector(initialFocus)) || panel.querySelector('[autofocus]') || panel;
  requestAnimationFrame(() => {
    if (panel.isConnected) {
      try {
        target.focus({ preventScroll: true });
      } catch {
        // 忽略自动聚焦失败。
      }
    }
  });
  return panel;
}

export function trapFocusInModal() {
  return activeModal?.panel || null;
}

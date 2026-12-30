/**
 * 行测经纬 · 应用控制器
 * 负责数据装载、路由、七个视图与交互事件。数据规则在 domain.js，保存在 store.js。
 */
import {
  prepareBanks,
  normalizeState,
  getReference,
  getLastAttempt,
  recordAttempt,
  setReference,
  saveNote,
  toggleBookmark,
  buildSet,
  questionLocation,
  getBankStats,
  getGlobalStats,
  getChapterStats,
  buildActivity,
  mergeStates,
  countState,
  makeBackup,
  orderAnswer,
  RECORD_SCHEMA,
  BACKUP_SCHEMA,
  APP_ID,
} from './domain.js';
import { RecordStore, APP_VERSION, storageDescription } from './store.js';
import {
  icon,
  escapeHtml,
  pct,
  formatNumber,
  formatAnswer,
  typeLabel,
  typeHint,
  formatDateTime,
  formatFullDateTime,
  pad2,
  stemHtml,
  highlightText,
  makeSnippet,
  subjectClass,
  showToast,
  isModalOpen,
  closeModal,
  openModal,
} from './ui.js';

// ---------------------------------------------------------------------------
// 运行状态
// ---------------------------------------------------------------------------
const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
const REVIEW_TABS = ['wrong', 'corrected', 'bookmarked', 'noted'];
const REVIEW_PAGE_SIZE = 12;
const DRAFT_PREFIX = 'xingce-jingwei/drafts-v1/';
const DRAFT_SCHEMA = 'xingce-jingwei.drafts/v1';

let manifest = null;
let banks = [];
let bankById = new Map();
let store = null;
let appRoot = null;
let viewRoot = null;
let currentView = null;
let session = null;
let refModal = null;
let pendingImport = null;
let searchUi = null;
let reviewSearchTimer = null;
let routePath = '/';
let eventsBound = false;

const libraryUi = { filter: {}, open: {} };
const reviewUi = {
  tab: 'wrong',
  bank: 'all',
  chapter: 'all',
  type: 'all',
  q: '',
  sort: 'recent',
  page: 1,
};

const SUBJECT_TABS = (name) => (name === 'library' || name === 'solve' || name === 'complete' ? '/library' : `/${name}`);

function setView(name) {
  currentView = { name };
}

function setActiveNav(path) {
  routePath = path;
  const normalized = path === '/solve' || path === '/bank' || path === '/library' || path === '/complete'
    ? '/library'
    : path === '/' ? '/' : `/${path.split('/')[1] || ''}`;
  document.querySelectorAll('[data-nav]').forEach((link) => {
    const active = link.dataset.nav === normalized;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
}

function setDocumentTitle(title) {
  document.title = title ? `${title} · 行测经纬` : '行测经纬 · 行测练习工作台';
}

function replaceHash(hash) {
  try {
    history.replaceState(null, '', `${location.pathname}${location.search}${hash}`);
  } catch {
    // 极少数环境禁止改写历史记录，此时不影响页面内状态。
  }
}

function parseRoute() {
  const raw = (location.hash || '#/').replace(/^#/, '') || '/';
  const cut = raw.indexOf('?');
  const pathPart = cut >= 0 ? raw.slice(0, cut) : raw;
  const queryPart = cut >= 0 ? raw.slice(cut + 1) : '';
  let path = pathPart.startsWith('/') ? pathPart : `/${pathPart}`;
  path = path.replace(/\/+$/, '') || '/';
  return { path, params: new URLSearchParams(queryPart) };
}

function solveHref(bankId, spec = 'all', qid = '') {
  const params = new URLSearchParams();
  params.set('set', spec || 'all');
  if (qid) params.set('q', qid);
  return `#/solve/${encodeURIComponent(bankId)}?${params.toString()}`;
}

function reviewHref(params = {}) {
  const query = new URLSearchParams();
  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value);
  });
  const text = query.toString();
  return text ? `#/review?${text}` : '#/review';
}

function breadcrumb(items) {
  return `<nav class="breadcrumb" aria-label="面包屑">${items
    .map((item, index) => {
      const sep = index > 0 ? icon('chevronRight', 13) : '';
      return `${sep}${item.href ? `<a href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a>` : `<span aria-current="page">${escapeHtml(item.label)}</span>`}`;
    })
    .join('')}</nav>`;
}

function loadDrafts(bankId) {
  try {
    const raw = JSON.parse(localStorage.getItem(`${DRAFT_PREFIX}${bankId}`) || 'null');
    if (!raw || raw.schema !== DRAFT_SCHEMA || !raw.drafts || typeof raw.drafts !== 'object') return {};
    return raw.drafts;
  } catch {
    return {};
  }
}

function saveDrafts(bankId, drafts) {
  try {
    localStorage.setItem(`${DRAFT_PREFIX}${bankId}`, JSON.stringify({ schema: DRAFT_SCHEMA, updatedAt: Date.now(), drafts }));
  } catch {
    // 草稿只是未提交作答的缓冲；无存储权限时不阻断做题。
  }
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  if (total < 1) return '不到 1 秒';
  if (total < 60) return `${total} 秒`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes} 分 ${seconds} 秒`;
}

function pctWidth(value) {
  return `${Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100)}%`;
}

// ---------------------------------------------------------------------------
// 应用外壳
// ---------------------------------------------------------------------------
const NAV_ITEMS = [
  { path: '/', label: '今日书桌', short: '书桌', icon: 'home' },
  { path: '/library', label: '题库总览', short: '题库', icon: 'library' },
  { path: '/review', label: '复盘', short: '复盘', icon: 'rotateCcw' },
  { path: '/analytics', label: '学习数据', short: '数据', icon: 'analytics' },
];

function renderAppShell() {
  appRoot = document.getElementById('app');
  const navLinks = NAV_ITEMS.map(
    (item) =>
      `<a class="nav-link" data-nav="${item.path}" href="#${item.path}">${icon(item.icon, 17)}<span>${item.label}</span></a>`,
  ).join('');
  const tabLinks = [
    ...NAV_ITEMS,
    { path: '/settings', label: '数据与设置', short: '设置', icon: 'settings' },
  ]
    .map(
      (item) =>
        `<a class="tab-link" data-nav="${item.path}" href="#${item.path}"><span class="tab-icon">${icon(item.icon, 21)}</span><span>${item.short}</span></a>`,
    )
    .join('');

  appRoot.innerHTML = `
    <div class="site-shell">
      <header class="site-header">
        <div class="header-inner">
          <a class="brand" href="#/" aria-label="行测经纬 · 返回今日书桌">
            <span class="brand-seal" aria-hidden="true">行</span>
            <span class="brand-text">
              <span class="brand-name">行测经纬</span>
              <span class="brand-en">XINGCE ATLAS</span>
            </span>
          </a>
          <nav class="primary-nav" aria-label="主导航">${navLinks}</nav>
          <div class="header-tools">
            <button type="button" class="search-trigger" data-action="open-search" aria-label="搜索题目与笔记" title="搜索题目与笔记（快捷键 /）">
              ${icon('search', 17)}<span class="search-label">搜题、笔记…</span><kbd>/</kbd>
            </button>
            <a class="icon-btn header-settings" data-nav="/settings" href="#/settings" aria-label="数据与设置" title="数据与设置">${icon('settings', 19)}</a>
            <button type="button" class="save-state" id="save-state" data-status="saved" data-action="save-state-click" aria-live="polite">
              <span class="save-dot" aria-hidden="true"></span><span id="save-state-label">已保存</span>
            </button>
          </div>
        </div>
      </header>
      <div id="view-root" tabindex="-1"></div>
      <footer class="site-footer">
        <div class="container footer-inner">
          <div class="footer-brand">
            <span class="footer-mark" aria-hidden="true">行</span>
            <strong>行测经纬</strong>
            <span class="footer-motto">把零散的题，练成自己的经纬。</span>
          </div>
          <div class="footer-meta">
            <span class="footer-shortcuts"><kbd>A</kbd>–<kbd>D</kbd> 选择 <span class="sep">·</span> <kbd>Enter</kbd> 提交 <span class="sep">·</span> <kbd>/</kbd> 搜题</span>
            <span>© ${new Date().getFullYear()} 行测经纬</span>
          </div>
        </div>
      </footer>
      <nav class="mobile-tabbar" aria-label="移动端主导航">${tabLinks}</nav>
    </div>`;
  viewRoot = document.getElementById('view-root');
  updateHeaderState();
}

function updateHeaderState() {
  if (!store || !appRoot) return;
  const button = document.getElementById('save-state');
  const label = document.getElementById('save-state-label');
  if (!button || !label) return;
  button.dataset.status = store.status;
  if (store.status === 'saved') {
    label.textContent = '已保存';
    button.title = store.mode === 'disk' ? '记录已写入项目文件夹，点击查看保存位置' : '记录已保存在当前浏览器，点击查看说明';
  } else if (store.status === 'saving') {
    label.textContent = '保存中…';
    button.title = '正在保存学习记录';
  } else {
    label.textContent = '保存失败';
    button.title = store.lastError ? `${store.lastError}（点击重试）` : '保存失败，点击重试';
  }
  const meta = document.getElementById('storage-save-meta');
  if (meta) meta.textContent = saveMetaText();
}

function saveMetaText() {
  if (!store) return '';
  const status = store.status === 'saved' ? '已保存' : store.status === 'saving' ? '保存中…' : '保存失败';
  return `${status} · ${formatDateTime(store.lastSavedAt, true)} · ${store.mode === 'disk' ? '项目文件夹' : '当前浏览器'}`;
}

function applyPreferences() {
  if (!store) return;
  const settings = store.state.settings;
  const root = document.documentElement;
  const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
  const dark = settings.theme === 'dark' || (settings.theme === 'auto' && prefersDark);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.dataset.themePref = settings.theme;
  root.dataset.font = ['compact', 'comfortable', 'large'].includes(settings.fontScale) ? settings.fontScale : 'comfortable';
  root.dataset.qfont = settings.questionFont === 'sans' ? 'sans' : 'serif';
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', dark ? '#111715' : '#f3efe5');
}

function showNoticeModal() {
  const html = `
    <div class="modal-head">
      <div>
        <p class="eyebrow is-plain">已恢复标答</p>
        <h2 class="modal-title" id="notice-modal-title">你的标记，已经带过来了</h2>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭提示">${icon('x', 18)}</button>
    </div>
    <div class="modal-body">
      <p class="modal-desc" style="margin-top:0;color:var(--ink-2);font-size:14px;line-height:1.9">
         从旧版学习记录的本地存档中，已恢复 <strong>32 道黑马言语的标答</strong>（第 1 组热身 10 题、正式题前 22 题）；
        时政一条线原有的 336 道标答全部保留。没有标答的题目依然可以作答，之后可随时补录。
      </p>
      <div class="import-safe" style="margin-top:14px">${icon('shieldCheck', 15)} 此次迁移只补回参考答案，不覆盖或删除现有作答、笔记、收藏。旧版完整归档保留在项目的 archive 文件夹中。</div>
      <p class="settings-footnote">网站已更名为「行测经纬」，只保留电脑端完整工作台；需要多端时，直接同步整个文件夹即可。</p>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-primary" data-modal-close>知道了，开始刷题</button>
    </div>`;
  openModal({
    html,
    labelledBy: 'notice-modal-title',
    initialFocus: '.modal-footer .btn',
    onClose: () => {
      if (!store.state.settings.noticeDismissed) {
        store.state.settings.noticeDismissed = true;
        store.commit();
      }
    },
  });
}

// ---------------------------------------------------------------------------
// 首页
// ---------------------------------------------------------------------------
function describeFilterLabel(key) {
  return { all: '全部', fresh: '未练', wrong: '待回顾', corrected: '已订正', bookmarked: '收藏' }[key] || '全部';
}

function questionMatchesFilter(q, subject, filter) {
  const attempts = subject?.attempts?.[q.id];
  const last = attempts?.length ? attempts[attempts.length - 1] : null;
  if (filter === 'fresh') return !attempts?.length;
  if (filter === 'wrong') return last?.correct === false;
  if (filter === 'corrected') return last?.correct === true && attempts.some((a) => a.correct === false);
  if (filter === 'bookmarked') return Boolean(subject?.bookmarks?.[q.id]);
  return true;
}

function getNextDeskLink() {
  const last = store.state.session?.lastLocation;
  const lastBank = bankById.get(store.state.session?.lastSubjectId);
  if (typeof last === 'string' && last.startsWith('#/solve/') && lastBank) {
    const query = last.split('?')[1] || '';
    const params = new URLSearchParams(query);
    const qid = params.get('q') || '';
    const ctx = qid ? lastBank.index.get(qid) : null;
    return {
      href: last,
      title: '继续上次练习',
      sub: ctx ? `${lastBank.shortTitle} · 第 ${ctx.question.number} 题` : lastBank.shortTitle,
      icon: 'play',
    };
  }
  const firstBank = banks[0];
  const firstQuestion = firstBank?.questions?.[0];
  return {
    href: firstBank ? solveHref(firstBank.id, 'all') : '#/library',
    title: firstBank ? `从「${firstBank.shortTitle}」开始` : '浏览题库',
    sub: firstQuestion ? `第 1 题 · ${firstQuestion.tags?.[0] || '进入第一组练习'}` : '查看全部题库',
    icon: 'play',
  };
}

function renderHomeView() {
  setView('home');
  setActiveNav('/');
  setDocumentTitle('');
  if (isModalOpen()) closeModal({ restoreFocus: false });
  document.body.classList.remove('is-solving');

  const state = store.state;
  const stats = getGlobalStats(state, banks);
  const activity = buildActivity(state, banks, Date.now(), 12);
  const goal = state.settings.dailyGoal || 20;
  const today = activity.todayQuestions;
  const progress = Math.min(1, goal ? today / goal : 0);
  const circumference = 2 * Math.PI * 44;
  const offset = circumference * (1 - progress);
  const goalDone = today >= goal;
  const next = getNextDeskLink();
  const now = new Date();
  const dateText = `${now.getMonth() + 1}月${now.getDate()}日 · ${WEEKDAYS[now.getDay()]}`;

  const bankCards = banks
    .map((bank, index) => {
      const bankStats = getBankStats(state, bank);
      const freshCount = bank.questions.reduce(
        (count, q) => count + (state.subjects?.[bank.id]?.attempts?.[q.id]?.length ? 0 : 1),
        0,
      );
      const secondary = bankStats.wrongLast > 0
        ? `<a class="btn btn-ghost btn-bank-secondary" href="${reviewHref({ bank: bank.id, tab: 'wrong' })}">重刷待回顾 ${icon('rotateCcw', 16)}</a>`
        : freshCount > 0
          ? `<a class="btn btn-ghost btn-bank-secondary" href="${solveHref(bank.id, 'fresh')}">只练未做过的题 ${icon('arrowRight', 16)}</a>`
          : '';
      return `
        <article class="bank-card ${subjectClass(bank)}">
          <span class="bank-watermark" aria-hidden="true">${escapeHtml(bank.theme?.motif || '题')}</span>
          <div class="bank-card-top">
            <span class="subject-badge">${escapeHtml(bank.category || '行测题库')}</span>
            <span class="bank-index">No.${pad2(index + 1)} / ${escapeHtml(bank.theme?.kicker || 'QUESTION BANK')}</span>
          </div>
          <h3 class="bank-title">${escapeHtml(bank.title)}</h3>
          <p class="bank-subtitle">${escapeHtml(bank.subtitle || '')}${bank.description ? '' : ''}</p>
          <p class="bank-desc">${escapeHtml(bank.description || '')}</p>
          <div class="bank-stats">
            <div class="bank-stat"><span>题量</span><strong>${formatNumber(bankStats.total)}</strong></div>
            <div class="bank-stat"><span>已练</span><strong>${formatNumber(bankStats.attemptedQuestions)}</strong></div>
            <div class="bank-stat"><span>正确率</span><strong>${bankStats.accuracy === null ? '—' : pct(bankStats.accuracy)}</strong></div>
            <div class="bank-stat"><span>标答</span><strong>${formatNumber(bankStats.references)}</strong></div>
          </div>
          <div class="bank-progress-label">
            <span>练习覆盖 <strong>${pct(bankStats.coverage)}</strong></span>
            <span>${bankStats.attemptedQuestions} / ${bankStats.total} 题</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pctWidth(bankStats.coverage)}"></div></div>
          ${bank.note ? `<div class="bank-note">${icon('info', 14)}<span>${escapeHtml(bank.note)}</span></div>` : ''}
          <div class="bank-actions">
            <a class="btn btn-bank" href="${solveHref(bank.id, 'all')}">开始练习 ${icon('arrowRight', 17)}</a>
            ${secondary}
          </div>
          <div class="bank-card-foot">
            <span>${bank.chapters.length} 个章节 · ${bankStats.totalAttempts} 次作答</span>
            <span>${bankStats.notes} 条笔记 · ${bankStats.bookmarks} 个收藏</span>
          </div>
        </article>`;
    })
    .join('');

  viewRoot.innerHTML = `
    <div class="container page-enter">
      <section class="home-hero" aria-labelledby="hero-title">
        <div class="hero-copy">
          <p class="eyebrow">行测练习工作台 · ${formatNumber(stats.total)} 道题</p>
          <h1 class="hero-title" id="hero-title">
            <span class="hero-line">把零散的题，</span>
            <span class="hero-line">练成自己的<em class="hero-em">经纬</em>。</span>
          </h1>
          <p class="hero-lead">安静的一张书桌，清楚的每一点进步。黑马言语与时政一条线都在这里，每次作答、订正与思考，都会妥善留下。</p>
          <div class="hero-actions">
            <a class="btn btn-primary btn-lg" href="${escapeHtml(next.href)}">${goalDone ? '再练一组' : '开始今天的练习'} ${icon('arrowRight', 18)}</a>
            <a class="btn btn-ghost btn-lg" href="#/library">浏览全部题库 ${icon('arrowUpRight', 17)}</a>
          </div>
          <div class="hero-assurances">
            <span>${icon('shieldCheck', 15)}作答即时保存</span>
            ${store?.mode === 'disk'
              ? `<span>${icon('upload', 15)}可随文件夹同步到夸克</span>`
              : `<span>${icon('globe', 15)}在线版记录只存本机浏览器</span><span>${icon('download', 15)}可在设置中导出备份</span>`}
          </div>
        </div>
        <aside class="desk-card" aria-label="今日书桌">
          <div class="desk-head">
            <div>
              <p class="desk-overline">今日书桌 · Daily Desk</p>
              <p class="desk-day">${dateText}</p>
              <p class="desk-weekday">今日 · 宜静心做题</p>
            </div>
            <div class="desk-stamp" aria-hidden="true">今日精进</div>
          </div>
          <div class="goal-row">
            <div class="goal-ring" role="img" aria-label="今日已练 ${today} 道，目标 ${goal} 道">
              <svg viewBox="0 0 120 120" aria-hidden="true" focusable="false">
                <circle class="ring-track" cx="60" cy="60" r="44"></circle>
                <circle class="ring-fill" cx="60" cy="60" r="44" stroke-dasharray="${circumference.toFixed(2)}" stroke-dashoffset="${offset.toFixed(2)}"></circle>
              </svg>
              <div class="goal-ring-text"><strong>${today}</strong><span>/ ${goal} 题</span></div>
            </div>
            <div class="goal-copy">
              <h3>${goalDone ? '今天的目标，达成了。' : today > 0 ? '手感正在回来。' : '先做一题，慢慢进入状态。'}</h3>
              <p>今日已练 <strong>${today}</strong> 道不同的题${goalDone ? '，可以收工，也可以再走走。' : `，再完成 ${Math.max(0, goal - today)} 道就达到今日目标。`}</p>
            </div>
          </div>
          <div class="desk-progress-label"><span>今日目标</span><span><strong>${Math.round(progress * 100)}%</strong> · 目标可在「数据与设置」调整</span></div>
          <div class="progress-track"><div class="progress-fill" style="width:${pctWidth(progress)}"></div></div>
          <div class="desk-stats">
            <div class="desk-stat"><strong>${formatNumber(stats.attemptedQuestions)}</strong><span>已练题目</span></div>
            <div class="desk-stat"><strong>${stats.accuracy === null ? '—' : pct(stats.accuracy)}</strong><span>作答正确率</span></div>
            <div class="desk-stat"><strong>${activity.currentStreak}</strong><span>连续练习天数</span></div>
          </div>
          <a class="desk-next" href="${escapeHtml(next.href)}">
            <span class="desk-next-text">${icon(next.icon, 17)}<span><strong>${escapeHtml(next.title)}</strong><span>${escapeHtml(next.sub)}</span></span></span>
            ${icon('arrowRight', 16, 'arrow')}
          </a>
        </aside>
      </section>

      <section class="section" aria-labelledby="home-banks-title">
        <div class="section-head">
          <div>
            <p class="eyebrow">题库 · Question Banks</p>
            <h2 class="section-title" id="home-banks-title">一条线，一张书桌</h2>
            <p class="section-desc">两套题本放在同一个网站里，不必来回切换入口。热身、正式题和标答各自归档，按自己的节奏往前推。</p>
          </div>
          <a class="text-link" href="#/library">按章节选题 ${icon('arrowRight', 15)}</a>
        </div>
        <div class="bank-grid">${bankCards}</div>
      </section>

      <section class="section" aria-labelledby="home-tools-title">
        <div class="section-head">
          <div>
            <p class="eyebrow">常用入口 · Shortcuts</p>
            <h2 class="section-title" id="home-tools-title">做完题之后，也别忘了回头看</h2>
          </div>
        </div>
        <div class="module-grid">
          <a class="module-card" href="${reviewHref({ tab: 'wrong' })}">
            <div class="module-head"><span class="module-icon">${icon('rotateCcw', 20)}</span><span class="module-count">${stats.wrongLast} 道待回顾</span></div>
            <h3>复盘</h3>
            <p>答错的、订正过的、收藏的和写过笔记的题集中回看，把“错了”变成“会了”。</p>
            <span class="module-foot">打开复盘 ${icon('arrowRight', 15)}</span>
          </a>
          <a class="module-card" href="#/analytics">
            <div class="module-head"><span class="module-icon">${icon('analytics', 20)}</span><span class="module-count">${formatNumber(stats.totalAttempts)} 次作答</span></div>
            <h3>学习数据</h3>
            <p>用热力图、章节进度和正确率看见积累的形状。数据只记录真实作答，不催你赶路。</p>
            <span class="module-foot">查看数据 ${icon('arrowRight', 15)}</span>
          </a>
          <a class="module-card" href="#/settings">
            <div class="module-head"><span class="module-icon">${icon('settings', 20)}</span><span class="module-count">${store.mode === 'disk' ? '电脑工作台' : '在线静态版'}</span></div>
            <h3>数据与设置</h3>
            <p>调整阅读字体和今日目标，导出学习备份，查看把整个文件夹同步到夸克网盘的步骤。</p>
            <span class="module-foot">打开设置 ${icon('arrowRight', 15)}</span>
          </a>
        </div>
      </section>
    </div>`;
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// 题库总览
// ---------------------------------------------------------------------------
function getChapterOpen(bankId, chapterId) {
  const key = `${bankId}:${chapterId}`;
  if (Object.prototype.hasOwnProperty.call(libraryUi.open, key)) return Boolean(libraryUi.open[key]);
  return false;
}

function chapterHasOpenDefault(bank, chapterIndex) {
  return chapterIndex === 0;
}

function filteredBankView(bank, filter) {
  const subject = store.state.subjects?.[bank.id];
  const chapters = [];
  let count = 0;
  for (const chapter of bank.chapters) {
    const parts = [];
    for (const part of chapter.parts) {
      const questions = part.questions.filter((q) => questionMatchesFilter(q, subject, filter));
      if (questions.length) {
        parts.push({ part, questions });
        count += questions.length;
      }
    }
    if (parts.length) chapters.push({ chapter, parts });
  }
  return { chapters, count };
}

function bankFilterCounts(bank, stats) {
  return {
    all: stats.total,
    fresh: bank.questions.reduce(
      (count, q) => count + (store.state.subjects?.[bank.id]?.attempts?.[q.id]?.length ? 0 : 1),
      0,
    ),
    wrong: stats.wrongLast,
    corrected: stats.corrected,
    bookmarked: stats.bookmarks,
  };
}

function renderLibraryView() {
  setView('library');
  setActiveNav('/library');
  setDocumentTitle('题库总览');
  if (isModalOpen()) closeModal({ restoreFocus: false });
  document.body.classList.remove('is-solving');

  const state = store.state;
  const sections = banks
    .map((bank, bankIndex) => {
      const stats = getBankStats(state, bank);
      const filter = libraryUi.filter[bank.id] || 'all';
      const counts = bankFilterCounts(bank, stats);
      const filtered = filteredBankView(bank, filter);
      const firstUnresolved = bank.questions.find((q) => !getReference(state, bank, q.id));
      const pills = ['all', 'fresh', 'wrong', 'corrected', 'bookmarked']
        .map(
          (key) =>
            `<button type="button" class="filter-pill${filter === key ? ' is-active' : ''}" data-action="lib-filter" data-bank="${escapeHtml(bank.id)}" data-filter="${key}" aria-pressed="${filter === key}">${describeFilterLabel(key)}<span class="pill-count">${counts[key]}</span></button>`,
        )
        .join('');

      const chapterCards = filtered.chapters
        .map(({ chapter, parts }) => {
          const originalIndex = bank.chapters.findIndex((c) => c.id === chapter.id);
          const openKey = `${bank.id}:${chapter.id}`;
          const isOpen = Object.prototype.hasOwnProperty.call(libraryUi.open, openKey)
            ? Boolean(libraryUi.open[openKey])
            : chapterHasOpenDefault(bank, originalIndex);
          const chapterStats = getChapterStats(state, bank, chapter);
          const partHtml = parts
            .map(({ part, questions }) => {
              const chips = questions
                .map((q) => {
                  const attempts = state.subjects?.[bank.id]?.attempts?.[q.id];
                  const last = attempts?.length ? attempts[attempts.length - 1] : null;
                  let cls = '';
                  let status = '未作答';
                  if (last) {
                    cls = last.correct === true ? ' is-correct' : last.correct === false ? ' is-wrong' : ' is-pending';
                    status = last.correct === true ? '答对' : last.correct === false ? '答错，待回顾' : '待判定';
                  }
                  const bookmark = Boolean(state.subjects?.[bank.id]?.bookmarks?.[q.id]);
                  const note = Boolean(state.subjects?.[bank.id]?.notes?.[q.id]?.text?.trim());
                  const ref = Boolean(getReference(state, bank, q.id));
                  const title = `第 ${q.number} 题 · ${typeLabel(q.type)} · ${status}${ref ? '' : ' · 暂无标答'}${bookmark ? ' · 已收藏' : ''}${note ? ' · 有笔记' : ''}`;
                  return `<button type="button" class="q-chip${cls}" data-action="open-question" data-href="${escapeHtml(solveHref(bank.id, `group:${chapter.id}:${part.kind}`, q.id))}" aria-label="${escapeHtml(title)}" title="${escapeHtml(title)}">${escapeHtml(q.number)}${bookmark ? '<span class="chip-star" aria-hidden="true">★</span>' : ''}${note ? '<span class="chip-note" aria-hidden="true"></span>' : ''}</button>`;
                })
                .join('');
              const partStats = chapterStats.parts?.[part.kind];
              const meta = `${questions.length} 题${filter === 'all' && partStats ? ` · 已练 ${partStats.attemptedQuestions} · 标答 ${partStats.references}` : ''}`;
              return `
                <div class="chapter-part">
                  <div class="part-head">
                    <span class="part-label">${escapeHtml(part.label || (part.kind === 'warmup' ? '热身' : '正式题'))}</span>
                    <span class="part-meta">${meta}</span>
                  </div>
                  <div class="q-grid">${chips}</div>
                </div>`;
            })
            .join('');
          return `
            <div class="chapter-card${isOpen ? ' is-open' : ''}" data-chapter="${escapeHtml(chapter.id)}">
              <button type="button" class="chapter-toggle" data-action="lib-toggle" data-bank="${escapeHtml(bank.id)}" data-chapter="${escapeHtml(chapter.id)}" aria-expanded="${isOpen}">
                <span class="chapter-no">${pad2(chapter.number || originalIndex + 1)}</span>
                <span class="chapter-main">
                  <span class="chapter-title-line"><h3>${escapeHtml(chapter.title)}</h3>${filter !== 'all' ? `<span class="subject-badge">${describeFilterLabel(filter)} · ${parts.reduce((n, p) => n + p.questions.length, 0)} 题</span>` : ''}</span>
                  <p class="chapter-sub">${escapeHtml(chapter.subtitle || '')}${chapter.subtitle ? ' · ' : ''}${chapterStats.total} 题 · ${chapterStats.parts?.warmup?.total ? `热身 ${chapterStats.parts.warmup.total} 题 · ` : ''}正式题 ${chapterStats.parts?.formal?.total || 0} 题</p>
                </span>
                <span class="chapter-progress">
                  <span class="chapter-progress-text"><span>已练 ${chapterStats.attemptedQuestions}/${chapterStats.total}</span><span>${chapterStats.accuracy === null ? '正确率 —' : pct(chapterStats.accuracy)}</span></span>
                  <span class="progress-track"><span class="progress-fill" style="display:block;width:${pctWidth(chapterStats.coverage)}"></span></span>
                </span>
                <span class="chapter-chevron">${icon('chevronDown', 18)}</span>
              </button>
              ${isOpen ? `<div class="chapter-body">${partHtml}</div>` : ''}
            </div>`;
        })
        .join('');

      const emptyFilter = filtered.count === 0
        ? `<div class="empty-state" style="padding:32px 20px;margin-bottom:12px"><div class="empty-icon">${icon('compass', 26)}</div><h3>这个筛选下还没有题目</h3><p>换个筛选条件，或者先去做几道题，这里就会留下痕迹。</p><button type="button" class="btn btn-ghost btn-sm" data-action="lib-filter" data-bank="${escapeHtml(bank.id)}" data-filter="all">查看全部题目</button></div>`
        : '';

      return `
        <section class="bank-section ${subjectClass(bank)}" id="bank-${escapeHtml(bank.id)}" data-bank-section="${escapeHtml(bank.id)}" aria-labelledby="bank-title-${escapeHtml(bank.id)}" style="margin-top:${bankIndex === 0 ? '20px' : '30px'}">
          <div class="bank-hero">
            <span class="bank-hero-watermark" aria-hidden="true">${escapeHtml(bank.theme?.motif || '题')}</span>
            <div class="bank-hero-content">
              <p class="eyebrow">${escapeHtml(bank.category || '行测题库')} · ${escapeHtml(bank.theme?.kicker || '')}</p>
              <h2 class="bank-hero-title" id="bank-title-${escapeHtml(bank.id)}">${escapeHtml(bank.title)}</h2>
              <p class="bank-hero-sub">${escapeHtml(bank.description || '')}</p>
              <div class="bank-hero-actions">
                <a class="btn btn-on-bank btn-lg" href="${solveHref(bank.id, 'all')}">从第一题开始 ${icon('arrowRight', 17)}</a>
                ${stats.wrongLast > 0 ? `<a class="btn btn-on-bank-ghost btn-lg" href="${solveHref(bank.id, 'wrong')}">重刷待回顾 · ${stats.wrongLast} 题</a>` : ''}
                ${counts.fresh > 0 ? `<a class="btn btn-on-bank-ghost btn-lg" href="${solveHref(bank.id, 'fresh')}">只练未做的 · ${counts.fresh} 题</a>` : ''}
              </div>
              <div class="bank-hero-stats">
                <div class="hero-stat"><span>总题量</span><strong>${bankStatsValue(stats.total)}</strong><small>题</small></div>
                <div class="hero-stat"><span>已练</span><strong>${bankStatsValue(stats.attemptedQuestions)}</strong><small>/ ${stats.total}</small></div>
                <div class="hero-stat"><span>正确率</span><strong>${stats.accuracy === null ? '—' : pct(stats.accuracy)}</strong><small>${stats.judgedAttempts ? `${stats.judgedAttempts} 次已判定` : '还没作答'}</small></div>
                <div class="hero-stat"><span>待回顾</span><strong>${bankStatsValue(stats.wrongLast)}</strong><small>${stats.corrected ? `已订正 ${stats.corrected} 题` : '保持节奏'}</small></div>
              </div>
            </div>
          </div>

          <div class="overview-toolbar">
            <div class="filter-pills" role="group" aria-label="${escapeHtml(bank.shortTitle)} 题目筛选">${pills}</div>
            <span class="overview-hint">${icon('info', 15)}点击题号直接跳到该题，星标为收藏，右下角圆点为笔记</span>
          </div>

          ${stats.unanswered > 0
            ? `<div class="ref-callout">
                <div class="ref-callout-main">
                  ${icon('editKey', 20)}
                  <div><strong>${stats.unanswered} 道题暂无标答</strong><p>没有标答的题也可以直接作答，提交后会先记入待判定；遇到确定的答案，可在题目右上角补录，原有标答不会被覆盖或清除。</p></div>
                </div>
                ${firstUnresolved ? `<a class="btn btn-ghost btn-sm" href="${escapeHtml(solveHref(bank.id, `group:${firstUnresolved.chapterId || bank.index.get(firstUnresolved.id).chapter.id}:${bank.index.get(firstUnresolved.id).part.kind}`, firstUnresolved.id))}">去处理第一道 ${icon('arrowRight', 15)}</a>` : ''}
              </div>`
            : ''}

          ${emptyFilter}
          <div class="chapter-list">${chapterCards}</div>
          <div class="q-legend" aria-label="题号颜色说明">
            <span><i class="legend-dot"></i>未作答</span>
            <span><i class="legend-dot correct"></i>最近一次答对</span>
            <span><i class="legend-dot wrong"></i>最近一次答错</span>
            <span><i class="legend-dot pending"></i>待判定（暂无标答）</span>
            <span>★ 收藏</span>
            <span>右下角小点：有笔记</span>
          </div>
        </section>`;
    })
    .join('');

  viewRoot.innerHTML = `
    <div class="container page-enter">
      <div class="page-head">
        ${breadcrumb([{ label: '今日书桌', href: '#/' }, { label: '题库总览' }])}
        <div class="page-title-row">
          <div>
            <h1 class="page-title">题库总览</h1>
            <p class="page-sub">两套题本、${formatNumber(getGlobalStats(state, banks).total)} 道题，都在这一页里。展开章节，点题号即可进入；筛选按钮会保留你的作答痕迹，但不会改动题目。</p>
          </div>
          <a class="btn btn-primary" href="${solveHref(banks[0]?.id || '', 'all')}" style="${banks[0] ? '' : 'display:none'}">继续练习 ${icon('arrowRight', 16)}</a>
        </div>
      </div>
      ${sections}
    </div>`;
  window.scrollTo(0, 0);
}

function bankStatsValue(value) {
  return formatNumber(value);
}

function scrollToBankSection(bankId) {
  const target = document.querySelector(`[data-bank-section="${bankId}"]`);
  if (!target) return;
  const header = document.querySelector('.site-header');
  const offset = (header ? header.getBoundingClientRect().height : 64) + 16;
  const top = target.getBoundingClientRect().top + window.scrollY - offset;
  window.scrollTo({ top: Math.max(0, top), behavior: 'auto' });
}

// ---------------------------------------------------------------------------
// 刷题工作台
// ---------------------------------------------------------------------------
function describeSpec(bank, spec) {
  if (!spec || spec === 'all') return '全部题目';
  if (spec === 'wrong') return '待回顾 · 最近一次答错的题';
  if (spec === 'corrected') return '已订正 · 答错后重新做对的题';
  if (spec === 'bookmarked') return '收藏题目';
  if (spec === 'fresh') return '未做过的题';
  if (spec === 'noted') return '写过笔记的题';
  if (spec.startsWith('group:')) {
    const [, chapterId, partKind] = spec.split(':');
    const chapter = bank.chapters.find((c) => c.id === chapterId);
    if (!chapter) return '章节练习';
    const part = partKind ? chapter.parts.find((p) => p.kind === partKind) : null;
    return `第 ${chapter.number} 组 · ${chapter.title}${part ? ` · ${part.label || part.kind}` : ''}`;
  }
  return '练习';
}

function loadQuestionState() {
  if (!session) return;
  const q = session.questions[session.index];
  const recorded = session.results.get(q.id);
  if (recorded) {
    session.selected = new Set(recorded.answer.split(''));
    session.submitted = true;
  } else {
    const draft = session.drafts?.[q.id];
    const keys = Array.isArray(draft?.selected) ? draft.selected : [];
    session.selected = new Set(keys.filter((key) => q.options.some((o) => o.key === key)));
    session.submitted = false;
  }
  session.questionEnteredAt = Date.now();
}

function currentSolveLocation() {
  if (!session) return '#/library';
  const q = session.questions[session.index];
  return solveHref(session.bank.id, session.spec, q.id);
}

function persistSolveLocation() {
  if (!session) return;
  store.state.session.lastLocation = currentSolveLocation();
  store.state.session.lastSubjectId = session.bank.id;
  store.commit();
}

function startSolveRoute(bankId, params) {
  const bank = bankById.get(bankId);
  if (!bank) {
    renderNotFoundView();
    return;
  }
  const spec = params?.get('set') || 'all';
  const questions = buildSet(store.state, bank, spec);
  if (!questions.length) {
    renderEmptySetView(bank, spec);
    return;
  }
  const requestedQid = params?.get('q') || '';
  let index = requestedQid ? questions.findIndex((q) => q.id === requestedQid) : 0;
  if (index < 0 && requestedQid) {
    // 题目存在但不在当前集合里（例如标答更新后错题集合变化），改为在练整个题库中定位。
    const inBank = bank.index.has(requestedQid);
    if (inBank) {
      // 不在这里调用 buildSet('all') 覆盖用户明确选择的集合，只回退到集合第一题。
      index = 0;
    } else index = 0;
  }
  if (index < 0) index = 0;

  session = {
    bank,
    spec,
    questions,
    index,
    selected: new Set(),
    submitted: false,
    results: new Map(),
    drafts: loadDrafts(bank.id),
    questionEnteredAt: Date.now(),
    startedAt: Date.now(),
  };
  loadQuestionState();
  replaceHash(currentSolveLocation());
  persistSolveLocation();
  setView('solve');
  renderSolveView();
  window.scrollTo(0, 0);
}

function renderEmptySetView(bank, spec) {
  setView('static');
  setActiveNav('/library');
  setDocumentTitle('这里暂时没有题目');
  document.body.classList.remove('is-solving');
  let title = '这个集合里暂时没有题目';
  let text = '做完的题如果答错，会自动进入待回顾；全部订正后，这个集合就会变空。也可以回到题库挑选新的章节。';
  if (spec === 'fresh') {
    title = '题库已经被你练过一遍了';
    text = '这里没有未做过的题。可以回到题库重刷任意章节，或者打开「待回顾」巩固错题。';
  } else if (spec === 'wrong' || spec === 'corrected') {
    title = spec === 'wrong' ? '没有待回顾的错题' : '还没有已订正的题';
    text = spec === 'wrong' ? '最近一次作答全部正确，暂时没有需要回看的错题。保持这个手感。' : '答错后重新作答并答对，题目就会出现在这里。';
  } else if (spec === 'bookmarked') {
    title = '还没有收藏题目';
    text = '做题时点击题目右上角的「收藏」，值得反复看的题会留在这里。';
  } else if (spec === 'noted') {
    title = '还没有写过笔记的题';
    text = '做题时点击「笔记」，把解题线索和易混点记下来，之后可以在这里回看。';
  }
  viewRoot.innerHTML = `
    <div class="container page-enter">
      <div class="page-head">${breadcrumb([{ label: '今日书桌', href: '#/' }, { label: '题库总览', href: '#/library' }, { label: bank.shortTitle, href: `#/bank/${bank.id}` }, { label: '练习' }])}</div>
      <div class="empty-state">
        <div class="empty-icon">${icon('bookOpen', 26)}</div>
        <h3>${title}</h3>
        <p>${text}</p>
        <div class="form-actions" style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="#/library">浏览题库</a>
          ${spec === 'wrong' ? `<a class="btn btn-ghost" href="#/review?tab=corrected">看看已订正</a>` : `<a class="btn btn-ghost" href="${solveHref(bank.id, 'all')}">开始 ${escapeHtml(bank.shortTitle)}自由练习</a>`}
        </div>
      </div>
    </div>`;
  window.scrollTo(0, 0);
}

function goToQuestion(nextIndex, { normalizeHash = true } = {}) {
  if (!session) return;
  const bounded = Math.max(0, Math.min(session.questions.length - 1, Number(nextIndex) || 0));
  if (bounded === session.index) return;
  session.index = bounded;
  loadQuestionState();
  const locationNow = currentSolveLocation();
  if (normalizeHash) replaceHash(locationNow);
  store.state.session.lastLocation = locationNow;
  store.state.session.lastSubjectId = session.bank.id;
  store.commit();
  renderSolveView();
  window.scrollTo(0, 0);
}

function goPrevQuestion() {
  if (!session || session.index <= 0) return;
  goToQuestion(session.index - 1);
}

function goNextQuestion() {
  if (!session || !session.submitted) return;
  if (session.index < session.questions.length - 1) {
    goToQuestion(session.index + 1);
  } else {
    finishSession();
  }
}

function updateSelectionDom(q) {
  if (!session) return;
  const card = document.getElementById('question-card');
  if (card) {
    card.querySelectorAll('.option[data-key]').forEach((btn) => {
      const key = btn.dataset.key;
      const on = session.selected.has(key);
      btn.classList.toggle('is-selected', on);
      btn.setAttribute('aria-checked', String(on));
      const mark = btn.querySelector('.option-mark');
      if (mark) {
        if (on) {
          mark.className = 'option-mark selected-only';
          mark.innerHTML = `${icon('check', 13)}已选`;
        } else {
          mark.remove();
        }
      }
    });
  }
  const count = session.selected.size;
  document.querySelectorAll('[data-action="submit"]').forEach((button) => {
    button.disabled = count === 0;
  });
}

function selectOption(key) {
  if (!session || session.submitted) return;
  const q = session.questions[session.index];
  if (!q.options.some((o) => o.key === key)) return;
  if (q.type === 'multi') {
    if (session.selected.has(key)) session.selected.delete(key);
    else session.selected.add(key);
  } else {
    session.selected = new Set([key]);
  }
  const ordered = q.options.filter((o) => session.selected.has(o.key)).map((o) => o.key);
  session.drafts[q.id] = { selected: ordered, at: Date.now() };
  saveDrafts(session.bank.id, session.drafts);
  updateSelectionDom(q);
}

function submitCurrentQuestion() {
  if (!session || session.submitted) return;
  const q = session.questions[session.index];
  if (!session.selected.size) {
    showToast('请先选择答案，再提交。', 'info');
    return;
  }
  const raw = q.options.filter((o) => session.selected.has(o.key)).map((o) => o.key).join('');
  const now = Date.now();
  const durationMs = Math.max(0, now - session.questionEnteredAt);
  let attempt;
  try {
    attempt = recordAttempt(store.state, session.bank, q.id, raw, now, durationMs);
  } catch (error) {
    showToast(error?.message || '提交失败，请重试。', 'error');
    return;
  }
  const result = { answer: attempt.answer, correct: attempt.correct, at: attempt.at, durationMs: attempt.durationMs || 0 };
  session.results.set(q.id, result);
  session.selected = new Set(attempt.answer.split(''));
  session.submitted = true;
  if (session.drafts) delete session.drafts[q.id];
  try {
    localStorage.removeItem(`${DRAFT_PREFIX}${session.bank.id}`);
  } catch {
    // 清不掉草稿不影响正式记录。
  }
  saveDrafts(session.bank.id, session.drafts || {});
  store.commit();
  renderSolveView();
  // 提交后把焦点放到下一步按钮，键盘用户可直接按 Enter 继续。
  requestAnimationFrame(() => {
    const focusTarget = document.querySelector('.solve-main [data-action="next"], .solve-main [data-action="finish"], .desktop-action-row [data-action="next"]');
    if (focusTarget) {
      try {
        focusTarget.focus({ preventScroll: true });
      } catch {
        // 忽略焦点切换失败。
      }
    }
  });
}

function renderSolveView() {
  if (!session) return;
  setView('solve');
  setActiveNav('/library');
  const { bank, questions, index } = session;
  const q = questions[index];
  const ctx = bank.index.get(q.id);
  const subject = store.state.subjects?.[bank.id];
  const reference = getReference(store.state, bank, q.id);
  const note = subject?.notes?.[q.id]?.text?.trim() || '';
  const bookmarked = Boolean(subject?.bookmarks?.[q.id]);
  const submitted = session.submitted;
  const selected = session.selected;
  const correctSet = new Set((reference || '').split(''));
  const result = session.results.get(q.id);
  const isLast = index === questions.length - 1;
  const isMulti = q.type === 'multi';
  const progress = questions.length ? ((index + 1) / questions.length) * 100 : 0;

  document.body.classList.add('is-solving');
  setDocumentTitle(`${bank.shortTitle} 第 ${q.number} 题`);
  const solvedCount = session.results.size;
  const correctCount = [...session.results.values()].filter((r) => r.correct === true).length;
  const partLabel = ctx.part.label || (ctx.part.kind === 'warmup' ? '热身' : '正式题');
  const sourceTags = (q.tags || []).map((tag) => `<span class="source-tag">${escapeHtml(tag)}</span>`).join('');
  const pageLabel = q.page ? `<span>原书第 ${escapeHtml(q.page)} 页</span>` : '';

  const optionsHtml = q.options
    .map((option) => {
      const key = option.key;
      const isChosen = selected.has(key);
      const isRef = correctSet.has(key);
      let cls = 'option';
      let mark = '';
      if (isMulti) cls += ' is-multi';
      if (submitted) {
        cls += ' is-locked';
        if (reference) {
          if (isRef) {
            cls += ' is-correct';
            mark = `<span class="option-mark correct">${icon('check', 13)}正确答案</span>`;
          } else if (isChosen) {
            cls += ' is-wrong';
            mark = `<span class="option-mark wrong">${icon('x', 13)}你的选择</span>`;
          } else {
            cls += ' is-muted';
          }
        } else if (isChosen) {
          cls += ' is-selected';
          mark = `<span class="option-mark selected-only">你的选择</span>`;
        }
      } else if (isChosen) {
        cls += ' is-selected';
        mark = `<span class="option-mark selected-only">${icon('check', 13)}已选</span>`;
      }
      return `<button type="button" class="${cls}" data-action="option" data-key="${escapeHtml(key)}" role="${isMulti ? 'checkbox' : 'radio'}" aria-checked="${isChosen}" ${submitted ? 'aria-disabled="true"' : ''}>
        <span class="option-key">${escapeHtml(key)}</span>
        <span class="option-text">${escapeHtml(option.text)}</span>
        ${mark}
      </button>`;
    })
    .join('');

  let feedbackHtml = '';
  if (submitted && result) {
    const meta = `用时 ${formatDuration(result.durationMs)} · ${formatDateTime(result.at)} 已保存`;
    if (result.correct === true) {
      feedbackHtml = `
        <div class="feedback correct" role="status">
          <div class="feedback-icon">${icon('check', 20)}</div>
          <div class="feedback-body">
            <h3 class="feedback-title">回答正确</h3>
            <p class="feedback-text">你的答案 <strong>${formatAnswer(result.answer)}</strong> 与参考答案一致。</p>
            <p class="feedback-meta">${meta}</p>
            <div class="feedback-actions"><button type="button" class="btn btn-ghost" data-action="note" data-bank="${escapeHtml(bank.id)}" data-qid="${escapeHtml(q.id)}">${icon('note', 15)} ${note ? '编辑笔记' : '记一笔笔记'}</button></div>
          </div>
        </div>`;
    } else if (result.correct === false) {
      feedbackHtml = `
        <div class="feedback wrong" role="status">
          <div class="feedback-icon">${icon('x', 20)}</div>
          <div class="feedback-body">
            <h3 class="feedback-title">这题先记下，回头再来</h3>
            <p class="feedback-text">你的答案 <strong>${formatAnswer(result.answer)}</strong>，参考答案 <strong>${formatAnswer(reference)}</strong>。已自动收进「待回顾」。</p>
            <p class="feedback-meta">${meta}</p>
            <div class="feedback-actions">
              <button type="button" class="btn btn-ghost" data-action="note" data-bank="${escapeHtml(bank.id)}" data-qid="${escapeHtml(q.id)}">${icon('note', 15)} ${note ? '编辑笔记' : '记下错因'}</button>
              <a class="link-quiet" href="${reviewHref({ bank: bank.id, tab: 'wrong' })}">去复盘看这道题</a>
            </div>
          </div>
        </div>`;
    } else {
      feedbackHtml = `
        <div class="feedback pending" role="status">
          <div class="feedback-icon">${icon('clock', 20)}</div>
          <div class="feedback-body">
            <h3 class="feedback-title">已记录，等待参考答案</h3>
            <p class="feedback-text">这道题暂时没有标答。你的作答 <strong>${formatAnswer(result.answer)}</strong> 已保存，之后补录标答会自动判定。</p>
            <p class="feedback-meta">${meta}</p>
            <div class="feedback-actions">
              <button type="button" class="btn btn-primary" data-action="edit-ref">${icon('editKey', 15)} 补录标答</button>
              <button type="button" class="btn btn-ghost" data-action="note" data-bank="${escapeHtml(bank.id)}" data-qid="${escapeHtml(q.id)}">${icon('note', 15)} ${note ? '编辑笔记' : '写笔记'}</button>
            </div>
          </div>
        </div>`;
    }
  }

  const originLabel = reference
    ? `<span class="origin-answer">标答来源：${subject?.answerOverrides?.[q.id] ? '手动补录' : '原题记录'}</span>`
    : `<span class="origin-answer">这道题还没有标答，可先作答后补录</span>`;

  const actionButtons = submitted
    ? `${isLast
        ? `<button type="button" class="btn btn-primary" data-action="finish">完成本组 ${icon('check', 16)}</button>`
        : `<button type="button" class="btn btn-primary" data-action="next">下一题 ${icon('arrowRight', 16)}</button>`}`
    : `<button type="button" class="btn btn-primary" data-action="submit" ${selected.size ? '' : 'disabled'}>提交答案 ${icon('check', 16)}</button>
       <button type="button" class="btn btn-ghost" data-action="skip">先跳过</button>`;

  const sheetCells = questions
    .map((qq, i) => {
      const r = session.results.get(qq.id);
      let cls = 'sheet-cell';
      if (i === index) cls += ' is-current';
      let status = '未作答';
      if (r?.correct === true) {
        cls += ' is-correct';
        status = '答对';
      } else if (r?.correct === false) {
        cls += ' is-wrong';
        status = '答错';
      } else if (r) {
        cls += ' is-pending';
        status = '待判定';
      }
      return `<button type="button" class="${cls}" data-action="sheet-jump" data-index="${i}" aria-label="第 ${i + 1} 题，${status}${i === index ? '，当前题' : ''}" ${i === index ? 'aria-current="true"' : ''}>${i + 1}</button>`;
    })
    .join('');

  viewRoot.innerHTML = `
    <div class="container solve-page page-enter">
      <div class="solve-top">
        <a class="solve-back" href="#/bank/${escapeHtml(bank.id)}">${icon('arrowLeft', 17)} 返回题库</a>
        <div class="solve-top-context">${icon('layers', 14)}<strong>${escapeHtml(bank.shortTitle)}</strong><span class="dot-sep">·</span><span>${escapeHtml(ctx.chapter.title)}</span><span class="dot-sep">·</span><span>${escapeHtml(partLabel)}</span></div>
      </div>
      <div class="solve-shell ${subjectClass(bank)}">
        <div class="solve-main">
          <div class="solve-progress">
            <span class="solve-progress-text">第 <strong>${index + 1}</strong> / ${questions.length} 题</span>
            <div class="progress-track"><div class="progress-fill" style="width:${progress}%"></div></div>
            <span class="solve-session">已答 <strong>${solvedCount}</strong> · 答对 <strong>${correctCount}</strong></span>
          </div>

          <article class="question-card" id="question-card" data-qid="${escapeHtml(q.id)}" aria-labelledby="question-label">
            <div class="q-meta-row">
              <div class="q-tags">
                <span class="q-type-badge">${typeLabel(q.type)}</span>
                <span class="q-num-badge" id="question-label">第 ${q.number} 题</span>
                ${q.originalNo && String(q.originalNo) !== String(q.number) ? `<span class="origin-answer">原题 ${escapeHtml(q.originalNo)}</span>` : ''}
              </div>
              <div class="q-tools">
                <button type="button" class="q-tool-btn${bookmarked ? ' is-active' : ''}" data-action="bookmark" data-bank="${escapeHtml(bank.id)}" data-qid="${escapeHtml(q.id)}" aria-pressed="${bookmarked}" title="${bookmarked ? '取消收藏' : '收藏本题'}">${icon('bookmark', 17)}<span>${bookmarked ? '已收藏' : '收藏'}</span></button>
                <button type="button" class="q-tool-btn" data-action="edit-ref" title="${reference ? '核对或更正标答' : '补录标答'}">${icon('editKey', 17)}<span>${reference ? '标答' : '补录标答'}</span></button>
                <button type="button" class="q-tool-btn${note ? ' has-note' : ''}" data-action="note" data-bank="${escapeHtml(bank.id)}" data-qid="${escapeHtml(q.id)}" title="${note ? '编辑笔记' : '写笔记'}">${icon('note', 17)}<span>${note ? '笔记' : '写笔记'}</span></button>
              </div>
            </div>
            <div class="q-source">
              <span class="source-tags">${sourceTags || `<span class="source-tag">${escapeHtml(ctx.chapter.title)}</span><span class="source-tag">${escapeHtml(partLabel)}</span>`}</span>
              ${pageLabel}
            </div>
            <div class="q-stem">${stemHtml(q.stem)}</div>
            <div class="q-hint">${icon('info', 14)}${typeHint(q.type)}</div>
            <div class="options" role="${isMulti ? 'group' : 'radiogroup'}" aria-label="选项">${optionsHtml}</div>
            <div class="q-origin-row">
              ${originLabel}
              <button type="button" class="ref-link" data-action="edit-ref">${reference ? '核对 / 更正' : '补录标答'}</button>
            </div>
            ${feedbackHtml}
          </article>

          <div class="desktop-action-row">
            <div class="action-group">
              <button type="button" class="btn btn-ghost" data-action="prev" ${index === 0 ? 'disabled' : ''}>${icon('chevronLeft', 16)} 上一题</button>
            </div>
            <div class="action-group">${actionButtons}</div>
          </div>
        </div>

        <aside class="solve-side" aria-label="答题卡">
          <div class="answer-sheet">
            <div class="sheet-head">
              <div><h3>答题卡</h3><p>${escapeHtml(describeSpec(bank, session.spec))}</p></div>
            </div>
            <div class="sheet-grid">${sheetCells}</div>
            <div class="sheet-legend">
              <span><i class="sheet-dot correct"></i>答对</span>
              <span><i class="sheet-dot wrong"></i>答错</span>
              <span><i class="sheet-dot pending"></i>待判定</span>
            </div>
            <div class="sheet-tip">
              <div class="tip-line"><kbd>A</kbd>–<kbd>D</kbd> 选择 · <kbd>Enter</kbd> 提交</div>
              <div class="tip-line"><kbd>←</kbd><kbd>→</kbd> 在已作答的题之间切换</div>
              <div class="tip-line">选中答案后先存草稿；提交后才记入正式记录。</div>
            </div>
          </div>
        </aside>
      </div>

      <div class="solver-mobile-bar">
        <button type="button" class="mobile-bar-icon" data-action="prev" aria-label="上一题" ${index === 0 ? 'disabled' : ''}>${icon('chevronLeft', 20)}</button>
        <button type="button" class="mobile-bar-icon" data-action="open-sheet" aria-label="打开答题卡">${icon('grid', 20)}</button>
        ${submitted
          ? isLast
            ? `<button type="button" class="btn btn-primary mobile-bar-primary" data-action="finish">完成本组 ${icon('check', 16)}</button>`
            : `<button type="button" class="btn btn-primary mobile-bar-primary" data-action="next">下一题 ${icon('arrowRight', 16)}</button>`
          : `<button type="button" class="btn btn-primary mobile-bar-primary" data-action="submit" ${selected.size ? '' : 'disabled'}>提交答案</button>`}
      </div>
    </div>`;
}

function openSheetModal() {
  if (!session) return;
  const { bank, questions, index } = session;
  const cells = questions
    .map((qq, i) => {
      const r = session.results.get(qq.id);
      let cls = 'sheet-cell';
      if (i === index) cls += ' is-current';
      let status = '未作答';
      if (r?.correct === true) { cls += ' is-correct'; status = '答对'; }
      else if (r?.correct === false) { cls += ' is-wrong'; status = '答错'; }
      else if (r) { cls += ' is-pending'; status = '待判定'; }
      return `<button type="button" class="${cls}" data-action="sheet-jump" data-index="${i}" aria-label="第 ${i + 1} 题，${status}${i === index ? '，当前题' : ''}">${i + 1}</button>`;
    })
    .join('');
  const html = `
    <div class="modal-head">
      <div>
        <h2 class="modal-title" id="sheet-modal-title">答题卡</h2>
        <p class="modal-desc">${escapeHtml(bank.shortTitle)} · ${escapeHtml(describeSpec(bank, session.spec))} · 已答 ${session.results.size} / ${questions.length}</p>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭答题卡">${icon('x', 18)}</button>
    </div>
    <div class="modal-body">
      <div class="sheet-modal-grid">${cells}</div>
      <div class="sheet-legend" style="margin-top:14px">
        <span><i class="sheet-dot correct"></i>答对</span>
        <span><i class="sheet-dot wrong"></i>答错</span>
        <span><i class="sheet-dot pending"></i>待判定</span>
      </div>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-ghost" data-modal-close>继续作答</button>
      <button type="button" class="btn btn-primary" data-action="finish-from-modal">完成本组</button>
    </div>`;
  openModal({ html, labelledBy: 'sheet-modal-title', panelClass: 'modal-wide', initialFocus: '.sheet-modal-grid .is-current, .sheet-modal-grid .sheet-cell' });
}

function finishSession() {
  if (!session) return;
  if (session.results.size === 0) {
    showToast('这一组还没有作答记录，先做一题再完成吧。', 'info');
    return;
  }
  showCompleteView();
}

function showCompleteView() {
  if (!session) return;
  const { bank, spec, questions, results } = session;
  const values = [...results.values()];
  const total = questions.length;
  const attempted = values.length;
  const correct = values.filter((r) => r.correct === true).length;
  const wrong = values.filter((r) => r.correct === false).length;
  const pending = values.filter((r) => r.correct === null).length;
  const skipped = Math.max(0, total - attempted);
  const judged = correct + wrong;
  const accuracy = judged ? correct / judged : null;
  const title = judged && wrong === 0 && pending === 0 && skipped === 0
    ? '这一组，稳稳拿下。'
    : wrong === 0
      ? '这一组，做完了。'
      : '这一组，又扎实了一点。';
  const subParts = [`本组 ${total} 道，已作答 ${attempted} 道`];
  if (skipped) subParts.push(`跳过 ${skipped} 道`);
  if (pending) subParts.push(`${pending} 道待判定`);
  if (wrong) subParts.push(`答错的 ${wrong} 道已收进待回顾`);
  else if (judged) subParts.push('没有答错');
  const sub = `${subParts.join('，')}。每个答案都已保存，可以重做本组，也可以回看复盘。`;

  store.state.session.lastLocation = null;
  store.state.session.lastSubjectId = bank.id;
  store.commit();
  session = null;
  refModal = null;
  document.body.classList.remove('is-solving');
  setView('complete');
  setActiveNav('/library');
  setDocumentTitle('本组完成');
  replaceHash(`#/bank/${encodeURIComponent(bank.id)}`);
  viewRoot.innerHTML = `
    <div class="container page-enter">
      <div class="complete-card ${subjectClass(bank)}">
        <div class="complete-seal">${icon('checkCircle', 28)}</div>
        <p class="complete-kicker">SET COMPLETE · 本组完成</p>
        <h1 class="complete-title">${title}</h1>
        <p class="complete-sub">${escapeHtml(sub)}</p>
        <div class="complete-stats">
          <div class="complete-stat ${accuracy !== null && accuracy < 0.6 ? 'bad' : 'good'}"><strong>${accuracy === null ? '—' : pct(accuracy)}</strong><span>已判定正确率</span></div>
          <div class="complete-stat good"><strong>${correct}</strong><span>答对</span></div>
          <div class="complete-stat ${wrong ? 'bad' : ''}"><strong>${wrong}</strong><span>答错</span></div>
        </div>
        <div class="complete-actions">
          <button type="button" class="btn btn-primary" data-action="restart-set" data-bank="${escapeHtml(bank.id)}" data-spec="${escapeHtml(spec)}">${icon('rotateCcw', 16)} 重做本组</button>
          ${wrong > 0 ? `<a class="btn btn-ghost" href="${reviewHref({ bank: bank.id, tab: 'wrong' })}">回看错题 ${icon('arrowRight', 16)}</a>` : ''}
          <a class="btn btn-ghost" href="#/bank/${escapeHtml(bank.id)}">返回题库</a>
        </div>
      </div>
    </div>`;
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// 浮层：笔记、标答核对、原题详情
// ---------------------------------------------------------------------------
function openNoteFor(bankId, qid, onSaved) {
  const bank = bankById.get(bankId);
  const ctx = bank?.index.get(qid);
  if (!ctx) return;
  const existing = store.state.subjects?.[bank.id]?.notes?.[qid]?.text || '';
  const savedText = existing;
  const excerpt = makeSnippet(ctx.question.stem, [], 70, 220);
  const html = `
    <div class="modal-head">
      <div>
        <p class="eyebrow is-plain">${escapeHtml(bank.shortTitle)} · 第 ${ctx.question.number} 题</p>
        <h2 class="modal-title" id="note-modal-title">${existing ? '编辑笔记' : '写下这道题的思路'}</h2>
        <p class="modal-desc">把易混点、解题线索或错因记在这里。笔记保存在学习记录里，不会随题库更新丢失。</p>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭笔记">${icon('x', 18)}</button>
    </div>
    <div class="modal-body">
      <div class="ref-preview" aria-label="题目节选">${escapeHtml(excerpt)}</div>
      <label for="note-editor" class="sr-only">题目笔记</label>
      <textarea id="note-editor" class="note-editor" maxlength="10000" spellcheck="false" placeholder="例如：这题错在把“并列”看成了“递进”……">${escapeHtml(existing)}</textarea>
      <div class="note-meta">
        <span>${icon('shieldCheck', 13)} 关闭时自动保存 · 最多 10000 字</span>
        <span id="note-count">${existing.length} / 10000</span>
      </div>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-primary" data-modal-close>${icon('check', 16)} 完成</button>
    </div>`;
  let panel;
  panel = openModal({
    html,
    labelledBy: 'note-modal-title',
    initialFocus: '#note-editor',
    onClose: () => {
      const editor = panel?.querySelector('#note-editor');
      const value = editor ? editor.value : savedText;
      if (value !== savedText) {
        saveNote(store.state, bank, qid, value);
        store.commit();
        showToast(value.trim() ? '笔记已保存。' : '笔记已清空。', 'success');
        if (typeof onSaved === 'function') onSaved();
      }
    },
  });
}

function refSelectedHintFor(bank, q) {
  const answer = q.options.filter((o) => refModal?.selected.has(o.key)).map((o) => o.key).join('');
  if (!answer) return q.type === 'multi' ? '尚未选择答案。多选题请选出全部正确选项。' : '尚未选择答案。';
  return `已选择：${formatAnswer(answer)}`;
}

function updateRefModalDom() {
  if (!refModal) return;
  const { q, selected } = refModal;
  document.querySelectorAll('.ref-option').forEach((button) => {
    const on = selected.has(button.dataset.refKey);
    button.classList.toggle('is-selected', on);
    button.setAttribute('aria-checked', String(on));
  });
  const hint = document.getElementById('ref-selected-hint');
  if (hint) hint.textContent = refSelectedHintFor(refModal.bank, q);
  const saveButton = document.querySelector('[data-action="ref-save"]');
  if (saveButton) saveButton.disabled = selected.size === 0;
}

function openReferenceModal(bankId, qid, onSaved) {
  const bank = bankById.get(bankId);
  const ctx = bank?.index.get(qid);
  if (!ctx) return;
  const q = ctx.question;
  const subject = store.state.subjects?.[bank.id];
  const current = getReference(store.state, bank, q.id);
  const original = q.answer || '';
  const override = subject?.answerOverrides?.[q.id];
  const isMulti = q.type === 'multi';
  refModal = { bank, q, selected: new Set(current.split('').filter((k) => q.options.some((o) => o.key === k))), onSaved };

  const optionHtml = q.options
    .map((option) => {
      const on = refModal.selected.has(option.key);
      return `<button type="button" class="ref-option${on ? ' is-selected' : ''}" data-action="ref-option" data-ref-key="${escapeHtml(option.key)}" role="${isMulti ? 'checkbox' : 'radio'}" aria-checked="${on}">
        <span class="ref-option-key">${escapeHtml(option.key)}</span><span class="ref-option-text">${escapeHtml(option.text)}</span>
      </button>`;
    })
    .join('');

  const audit = (subject?.answerAudit || []).filter((item) => item.qid === q.id).slice(-3).reverse();
  const auditHtml = audit.length
    ? `<div class="ref-history"><strong>这道题的标答补录记录</strong><ul>${audit.map((item) => `<li>${formatDateTime(item.at, true)}：${formatAnswer(item.from || '')} → ${formatAnswer(item.to || '')}</li>`).join('')}</ul></div>`
    : '';
  const statusLine = current
    ? `${override ? '当前是手动补录的标答' : '当前为原题记录中的标答'}，如需修改请重新选择。`
    : '这道题暂无标答。请选择你确认的答案。';
  const preview = makeSnippet(q.stem, [], 70, 210);

  const html = `
    <div class="modal-head">
      <div>
        <p class="eyebrow is-plain">${escapeHtml(bank.shortTitle)} · 第 ${q.number} 题 · ${typeLabel(q.type)}</p>
        <h2 class="modal-title" id="ref-modal-title">${current ? '核对 / 更正标答' : '补录参考答案'}</h2>
        <p class="modal-desc">${escapeHtml(statusLine)}${original ? ` 原题记录为 ${formatAnswer(original)}。` : ''}</p>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭标答窗口">${icon('x', 18)}</button>
    </div>
    <div class="modal-body">
      <div class="ref-preview" aria-label="题目节选">${escapeHtml(preview)}</div>
      <div class="ref-options" role="${isMulti ? 'group' : 'radiogroup'}" aria-label="选择参考答案">${optionHtml}</div>
      <p class="ref-selected-hint" id="ref-selected-hint" aria-live="polite">${escapeHtml(refSelectedHintFor(bank, q))}</p>
      <div class="ref-note">${icon('shieldCheck', 14)}<span>这里只修改参考答案，不会清除你的作答、笔记或收藏。已经判定的历史作答保留当时的结论；暂无标答时的作答会按新标答重新判定。</span></div>
      ${auditHtml}
    </div>
    <div class="modal-footer">
      ${original && current !== original ? `<button type="button" class="btn btn-ghost" data-action="ref-restore">恢复原题标答（${formatAnswer(original)}）</button>` : ''}
      <button type="button" class="btn btn-ghost" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary" data-action="ref-save" ${current ? '' : 'disabled'}>${icon('check', 16)} 保存标答</button>
    </div>`;
  openModal({
    html,
    labelledBy: 'ref-modal-title',
    initialFocus: current ? `.ref-option[data-ref-key="${current[0]}"]` : '.ref-option',
    onClose: () => {
      refModal = null;
    },
  });
}

function saveRefModal() {
  if (!refModal) return;
  const { bank, q, selected, onSaved } = refModal;
  const raw = q.options.filter((o) => selected.has(o.key)).map((o) => o.key).join('');
  let answer = '';
  try {
    answer = orderAnswer(q.type, raw, q.options.map((o) => o.key));
  } catch {
    answer = '';
  }
  if (!answer) {
    showToast(q.type === 'multi' ? '多选题请至少选择一个选项。' : '请先选择一个选项。', 'info');
    return;
  }
  try {
    const result = setReference(store.state, bank, q.id, answer);
    refModal = null;
    closeModal({ restoreFocus: false });
    if (!result.changed) {
      showToast('参考答案没有变化，无需保存。', 'info');
      return;
    }
    store.commit();
    if (typeof onSaved === 'function') onSaved();
    const pendingText = result.resolvedPending ? `，${result.resolvedPending} 次待判定作答已重新判定` : '';
    showToast(`标答已保存为 ${formatAnswer(result.to)}${pendingText}。`, 'success', 3400);
  } catch (error) {
    showToast(error?.message || '标答保存失败，请检查输入。', 'error', 3600);
  }
}

function syncSessionResultAfterReference(bankId, qid) {
  if (!session || session.bank.id !== bankId) return;
  const local = session.results.get(qid);
  if (!local) return;
  const last = getLastAttempt(store.state, bankId, qid);
  if (last) {
    local.answer = last.answer;
    local.correct = last.correct;
  }
}

function openQuestionDetail(bankId, qid) {
  const bank = bankById.get(bankId);
  const ctx = bank?.index.get(qid);
  if (!ctx) return;
  const q = ctx.question;
  const subject = store.state.subjects?.[bank.id];
  const reference = getReference(store.state, bank, q.id);
  const referenceSet = new Set(reference.split(''));
  const last = getLastAttempt(store.state, bank.id, q.id);
  const lastSet = new Set((last?.answer || '').split(''));
  const note = subject?.notes?.[q.id]?.text || '';
  const lastLabel = !last
    ? '尚有没作答'
    : last.correct === true
      ? `最近一次答对（${formatAnswer(last.answer)}）`
      : last.correct === false
        ? `最近一次答错（${formatAnswer(last.answer)}）`
        : `已作答，等待标答（${formatAnswer(last.answer)}）`;

  const optionsHtml = q.options
    .map((option) => {
      const correct = referenceSet.has(option.key);
      const wrong = lastSet.has(option.key) && reference && !correct;
      const cls = `detail-option${correct ? ' is-correct' : ''}${wrong ? ' is-wrong' : ''}${lastSet.has(option.key) ? ' is-chosen' : ''}`;
      let mark = '';
      if (correct) mark = `<span class="option-mark correct">${icon('check', 13)}标答</span>`;
      else if (wrong) mark = `<span class="option-mark wrong">${icon('x', 13)}你的选择</span>`;
      else if (lastSet.has(option.key)) mark = `<span class="option-mark selected-only">你的选择</span>`;
      return `<div class="${cls}">
        <span class="option-key">${escapeHtml(option.key)}</span>
        <span class="option-text">${escapeHtml(option.text)}</span>
        ${mark}
      </div>`;
    })
    .join('');

  const html = `
    <div class="modal-head">
      <div>
        <p class="eyebrow is-plain">${escapeHtml(bank.shortTitle)} · ${escapeHtml(ctx.chapter.title)} · ${escapeHtml(ctx.part.label || '')}</p>
        <h2 class="modal-title" id="detail-modal-title">第 ${q.number} 题 · ${typeLabel(q.type)}</h2>
        <p class="modal-desc">${q.page ? `原书第 ${escapeHtml(q.page)} 页 · ` : ''}${(q.tags || []).length ? q.tags.map((t) => escapeHtml(t)).join(' / ') : '原题全文与当前记录'}</p>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="关闭原题">${icon('x', 18)}</button>
    </div>
    <div class="modal-body">
      <div class="detail-stem">${stemHtml(q.stem)}</div>
      <div class="detail-options">${optionsHtml}</div>
      <div class="detail-status">
        <span>你的记录：<strong>${escapeHtml(lastLabel)}</strong></span>
        <span>参考答案：<strong>${reference ? escapeHtml(formatAnswer(reference)) : '暂无标答'}</strong>${reference && subject?.answerOverrides?.[q.id] ? '（手动补录）' : ''}</span>
      </div>
      ${note ? `<div class="detail-note-label">${icon('note', 14)} 我的笔记</div><div class="review-note" style="max-height:none">${escapeHtml(note)}</div>` : ''}
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-ghost" data-action="detail-note" data-bank="${escapeHtml(bank.id)}" data-qid="${escapeHtml(q.id)}">${icon('note', 16)} ${note ? '编辑笔记' : '写笔记'}</button>
      <a class="btn btn-primary" href="${escapeHtml(questionLocation(bank, q.id))}" data-modal-close>重新作答 ${icon('arrowRight', 16)}</a>
    </div>`;
  openModal({
    html,
    labelledBy: 'detail-modal-title',
    panelClass: 'modal-wide',
    initialFocus: '.modal-footer .btn-primary',
  });
}

// ---------------------------------------------------------------------------
// 复盘
// ---------------------------------------------------------------------------
function reviewTabCounts(stats) {
  return { wrong: stats.wrongLast, corrected: stats.corrected, bookmarked: stats.bookmarks, noted: stats.notes };
}

function reviewTabLabel(tab) {
  return { wrong: '待回顾', corrected: '已订正', bookmarked: '收藏', noted: '笔记' }[tab] || '待回顾';
}

function collectReviewItems(tab) {
  const state = store.state;
  const items = [];
  for (const bank of banks) {
    const subject = state.subjects?.[bank.id];
    if (!subject) continue;
    for (const q of bank.questions) {
      const last = getLastAttempt(state, bank.id, q.id);
      const note = subject.notes?.[q.id];
      const bookmark = subject.bookmarks?.[q.id];
      if (tab === 'wrong') {
        if (last?.correct === false) items.push({ bank, q, last, note, time: last.at });
      } else if (tab === 'corrected') {
        const attempts = subject.attempts?.[q.id] || [];
        if (last?.correct === true && attempts.some((a) => a.correct === false)) items.push({ bank, q, last, note, time: last.at });
      } else if (tab === 'bookmarked') {
        if (bookmark) {
          const at = Number(bookmark);
          items.push({ bank, q, last, note, bookmarkAt: Number.isFinite(at) ? at : 0, time: Number.isFinite(at) ? at : 0 });
        }
      } else if (tab === 'noted') {
        if (note?.text?.trim()) items.push({ bank, q, last, note, time: note.updatedAt || 0 });
      }
    }
  }
  return items;
}

function reviewTerms() {
  return reviewUi.q.trim().split(/\s+/).filter(Boolean);
}

function filterAndSortReviewItems(items, terms) {
  const filtered = items.filter((item) => {
    const { bank, q, note } = item;
    if (reviewUi.bank !== 'all' && bank.id !== reviewUi.bank) return false;
    if (reviewUi.chapter !== 'all') {
      const ctx = bank.index.get(q.id);
      if (`${bank.id}::${ctx?.chapter?.id}` !== reviewUi.chapter) return false;
    }
    if (reviewUi.type !== 'all' && q.type !== reviewUi.type) return false;
    if (!terms.length) return true;
    const ctx = bank.index.get(q.id);
    const haystack = [
      q.stem,
      ...(q.options || []).map((o) => o.text),
      note?.text || '',
      bank.shortTitle || '',
      ctx?.chapter?.title || '',
      `第${q.number}题`,
    ]
      .join('\n')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term.toLowerCase()));
  });
  const sorted = [...filtered];
  if (reviewUi.sort === 'earliest') {
    sorted.sort((a, b) => a.time - b.time);
  } else if (reviewUi.sort === 'number') {
    sorted.sort((a, b) => (a.bank.order || 0) - (b.bank.order || 0) || a.q.number - b.q.number);
  } else {
    sorted.sort((a, b) => b.time - a.time);
  }
  return sorted;
}

function reviewSelectOptions(scopeBanks, includeBankPrefix) {
  const options = [];
  for (const bank of scopeBanks) {
    for (const chapter of bank.chapters) {
      const value = `${bank.id}::${chapter.id}`;
      const label = `${includeBankPrefix ? `${bank.shortTitle} · ` : ''}第 ${chapter.number} 组 ${chapter.title}`;
      options.push({ value, label });
    }
  }
  return options;
}

function renderReviewView() {
  setView('review');
  setActiveNav('/review');
  setDocumentTitle('复盘');
  if (isModalOpen()) closeModal({ restoreFocus: false });
  document.body.classList.remove('is-solving');
  const state = store.state;
  const stats = getGlobalStats(state, banks);
  const counts = reviewTabCounts(stats);
  if (!REVIEW_TABS.includes(reviewUi.tab)) reviewUi.tab = 'wrong';
  const activeTab = reviewUi.tab;
  const terms = reviewTerms();
  const allItems = collectReviewItems(activeTab);
  const chapterScope = reviewUi.bank === 'all' ? banks : banks.filter((b) => b.id === reviewUi.bank);
  const chapterOptions = reviewSelectOptions(chapterScope, reviewUi.bank === 'all');
  if (reviewUi.chapter !== 'all' && !chapterOptions.some((option) => option.value === reviewUi.chapter)) reviewUi.chapter = 'all';
  const filtered = filterAndSortReviewItems(allItems, terms);
  const pages = Math.max(1, Math.ceil(filtered.length / REVIEW_PAGE_SIZE));
  reviewUi.page = Math.max(1, Math.min(pages, Number(reviewUi.page) || 1));
  const pageStart = (reviewUi.page - 1) * REVIEW_PAGE_SIZE;
  const pageItems = filtered.slice(pageStart, pageStart + REVIEW_PAGE_SIZE);

  const tabsHtml = REVIEW_TABS.map(
    (tab) =>
      `<button type="button" class="tab-btn${tab === activeTab ? ' is-active' : ''}" data-action="review-tab" data-tab="${tab}" aria-pressed="${tab === activeTab}">${reviewTabLabel(tab)}<span class="tab-count">${counts[tab]}</span></button>`,
  ).join('');

  const bankSelect = `<select data-review-filter="bank" aria-label="按题库筛选"><option value="all"${reviewUi.bank === 'all' ? ' selected' : ''}>全部题库</option>${banks.map((bank) => `<option value="${escapeHtml(bank.id)}"${reviewUi.bank === bank.id ? ' selected' : ''}>${escapeHtml(bank.shortTitle)}</option>`).join('')}</select>`;
  const chapterSelect = `<select data-review-filter="chapter" aria-label="按章节筛选"><option value="all"${reviewUi.chapter === 'all' ? ' selected' : ''}>全部章节</option>${chapterOptions.map((option) => `<option value="${escapeHtml(option.value)}"${reviewUi.chapter === option.value ? ' selected' : ''}>${escapeHtml(option.label)}</option>`).join('')}</select>`;
  const typeSelect = `<select data-review-filter="type" aria-label="按题型筛选"><option value="all"${reviewUi.type === 'all' ? ' selected' : ''}>全部题型</option><option value="single"${reviewUi.type === 'single' ? ' selected' : ''}>单选题</option><option value="multi"${reviewUi.type === 'multi' ? ' selected' : ''}>多选题</option><option value="tf"${reviewUi.type === 'tf' ? ' selected' : ''}>判断题</option></select>`;
  const sortSelect = `<select data-review-filter="sort" aria-label="排序方式"><option value="recent"${reviewUi.sort === 'recent' ? ' selected' : ''}>最近记录在前</option><option value="earliest"${reviewUi.sort === 'earliest' ? ' selected' : ''}>最早记录在前</option><option value="number"${reviewUi.sort === 'number' ? ' selected' : ''}>按题库题号</option></select>`;

  const cardsHtml = pageItems
    .map((item) => {
      const { bank, q, last, note, time, bookmarkAt } = item;
      const ctx = bank.index.get(q.id);
      const reference = getReference(state, bank, q.id);
      const snippet = highlightText(makeSnippet(q.stem, terms, 70, 200), terms);
      const tagParts = [];
      if (activeTab === 'wrong') {
        tagParts.push(`<span class="ans-tag yours-wrong">你的答案 ${formatAnswer(last.answer)}</span>`);
        tagParts.push(`<span class="ans-tag key">标答 ${reference ? formatAnswer(reference) : '待补录'}</span>`);
      } else if (activeTab === 'corrected') {
        tagParts.push(`<span class="ans-tag yours-correct">最近作答 ${formatAnswer(last.answer)} · 已答对</span>`);
        tagParts.push(`<span class="ans-tag key">标答 ${reference ? formatAnswer(reference) : '待补录'}</span>`);
      } else if (activeTab === 'bookmarked') {
        if (last) {
          const cls = last.correct === true ? 'yours-correct' : last.correct === false ? 'yours-wrong' : 'pending';
          const label = last.correct === true ? '答对' : last.correct === false ? '答错' : '待判定';
          tagParts.push(`<span class="ans-tag ${cls}">最近作答 ${formatAnswer(last.answer)} · ${label}</span>`);
        } else {
          tagParts.push('<span class="ans-tag pending">尚未作答</span>');
        }
        tagParts.push(`<span class="ans-tag note">${icon('bookmark', 13)}收藏于 ${formatDateTime(bookmarkAt)}</span>`);
      } else if (activeTab === 'noted') {
        if (last) {
          const cls = last.correct === true ? 'yours-correct' : last.correct === false ? 'yours-wrong' : 'pending';
          const label = last.correct === true ? '答对' : last.correct === false ? '答错' : '待判定';
          tagParts.push(`<span class="ans-tag ${cls}">最近作答 ${label}</span>`);
        } else {
          tagParts.push('<span class="ans-tag pending">尚未作答</span>');
        }
        tagParts.push(`<span class="ans-tag note">${icon('note', 13)}更新于 ${formatDateTime(note.updatedAt)}</span>`);
      }
      if (activeTab !== 'noted' && note?.text?.trim()) {
        tagParts.push(`<span class="ans-tag note">${icon('note', 13)}有笔记</span>`);
      }
      const noteHtml = note?.text?.trim()
        ? `<div class="review-note">${highlightText(makeSnippet(note.text, terms, activeTab === 'noted' ? 100 : 50, activeTab === 'noted' ? 280 : 160), terms)}</div>`
        : '';
      const timeLabel = activeTab === 'wrong' || activeTab === 'corrected'
        ? `${formatDateTime(time, true)} 作答`
        : activeTab === 'bookmarked'
          ? `${formatDateTime(bookmarkAt, true)} 收藏`
          : `${formatDateTime(time, true)} 更新笔记`;
      return `
        <article class="review-card ${subjectClass(bank)}">
          <div class="review-card-main">
            <div class="review-meta">
              <span class="subject-badge">${escapeHtml(bank.shortTitle)}</span>
              <span class="meta-strong">第 ${q.number} 题</span><span>·</span><span>${escapeHtml(ctx.chapter.title)}</span><span>·</span><span>${typeLabel(q.type)}</span>
              <span class="meta-time">${icon('clock', 13)} ${escapeHtml(timeLabel)}</span>
            </div>
            <div class="review-stem">${snippet}</div>
            <div class="review-info">${tagParts.join('')}</div>
            ${noteHtml}
          </div>
          <div class="review-actions">
            <a class="btn btn-primary" href="${escapeHtml(questionLocation(bank, q.id))}">重新作答 ${icon('arrowRight', 15)}</a>
            <button type="button" class="btn btn-ghost" data-action="review-detail" data-bank="${escapeHtml(bank.id)}" data-qid="${escapeHtml(q.id)}">${icon('bookOpen', 15)} 查看原题</button>
          </div>
        </article>`;
    })
    .join('');

  let listRegion = '';
  if (!allItems.length) {
    const emptyCopy = {
      wrong: ['还没有待回顾的错题', '做完的题如果答错，会自动出现在这里。先去做一组练习，把错题攒成进步的线索。'],
      corrected: ['还没有已订正的题', '答错之后重新作答并答对，题目会归到这里。它记录的是你把薄弱处补上的那一刻。'],
      bookmarked: ['还没有收藏题目', '做题时点击右上角的「收藏」，值得反复看的题会留在这里，方便随时回来。'],
      noted: ['还没有写下笔记', '做题时点「笔记」，把解题线索、易混点和错因记下来，之后可以在这里集中翻看。'],
    }[activeTab];
    listRegion = `<div class="empty-state"><div class="empty-icon">${icon(activeTab === 'bookmarked' ? 'bookmark' : activeTab === 'noted' ? 'note' : 'rotateCcw', 26)}</div><h3>${emptyCopy[0]}</h3><p>${emptyCopy[1]}</p><a class="btn btn-primary" href="#/library">去题库练一组 ${icon('arrowRight', 16)}</a></div>`;
  } else if (!filtered.length) {
    listRegion = `<div class="empty-state"><div class="empty-icon">${icon('search', 26)}</div><h3>没有符合筛选条件的题目</h3><p>换个关键词，或者放宽题库、章节、题型的筛选条件试试。</p><button type="button" class="btn btn-primary" data-action="clear-review-filters">${icon('rotateCcw', 16)} 清空筛选</button></div>`;
  } else {
    const pagination = pages > 1
      ? `<nav class="review-pagination" aria-label="复盘分页">
          <button type="button" class="btn btn-ghost" data-action="review-page" data-page="${reviewUi.page - 1}" ${reviewUi.page <= 1 ? 'disabled' : ''}>${icon('chevronLeft', 16)} 上一页</button>
          <span>第 <strong>${reviewUi.page}</strong> / ${pages} 页</span>
          <button type="button" class="btn btn-ghost" data-action="review-page" data-page="${reviewUi.page + 1}" ${reviewUi.page >= pages ? 'disabled' : ''}>下一页 ${icon('chevronRight', 16)}</button>
        </nav>`
      : '';
    listRegion = `<div class="review-count-line">共找到 <strong>${filtered.length}</strong> 道题，当前显示第 ${pageStart + 1}–${pageStart + pageItems.length} 道${terms.length ? `，关键词：${terms.map((t) => `「${escapeHtml(t)}」`).join(' ')}` : ''}</div>
      <div class="review-list">${cardsHtml}</div>${pagination}`;
  }

  viewRoot.innerHTML = `
    <div class="container page-enter">
      <div class="page-head">
        ${breadcrumb([{ label: '今日书桌', href: '#/' }, { label: '复盘' }])}
        <div class="page-title-row">
          <div>
            <h1 class="page-title">复盘</h1>
            <p class="page-sub">错题不是污点，是下一次做对的线索。把答错的、订正过的、收藏的和写过笔记的题放在一处，慢慢回看。</p>
          </div>
          <a class="btn btn-ghost" href="#/library">${icon('layers', 16)} 去题库练新题</a>
        </div>
      </div>
      <div class="review-tabs" role="group" aria-label="复盘分类">${tabsHtml}</div>
      <div class="review-toolbar">
        <div class="review-filters">
          <label class="review-select">${icon('layers', 15)}${bankSelect}</label>
          <label class="review-select">${icon('bookOpen', 15)}${chapterSelect}</label>
          <label class="review-select">${typeSelect}</label>
          <label class="review-select">${sortSelect}</label>
          <label class="review-search-box">${icon('search', 15)}<input id="review-search-input" type="search" value="${escapeHtml(reviewUi.q)}" placeholder="搜索题干、选项或笔记…" autocomplete="off" aria-label="在复盘中搜索"></label>
        </div>
        <button type="button" class="btn btn-ghost btn-sm" data-action="clear-review-filters">${icon('rotateCcw', 14)} 清空筛选</button>
      </div>
      ${listRegion}
    </div>`;
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// 学习数据
// ---------------------------------------------------------------------------
function renderNotFoundView() {
  setView('notfound');
  setActiveNav('/');
  setDocumentTitle('页面未找到');
  if (isModalOpen()) closeModal({ restoreFocus: false });
  document.body.classList.remove('is-solving');
  viewRoot.innerHTML = `
    <div class="container page-enter" style="padding-top:40px">
      <div class="empty-state">
        <div class="empty-icon">${icon('compass', 26)}</div>
        <h3>没有找到这个页面</h3>
        <p>地址可能输错了，或者这组题已经结束。回到题库总览，重新选一组继续练。</p>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap">
          <a class="btn btn-primary" href="#/library">前往题库总览 ${icon('arrowRight', 16)}</a>
          <a class="btn btn-ghost" href="#/">回到今日书桌</a>
        </div>
      </div>
    </div>`;
  window.scrollTo(0, 0);
}

function renderAnalyticsView() {
  setView('analytics');
  setActiveNav('/analytics');
  setDocumentTitle('学习数据');
  if (isModalOpen()) closeModal({ restoreFocus: false });
  document.body.classList.remove('is-solving');
  const state = store.state;
  const stats = getGlobalStats(state, banks);
  const activity = buildActivity(state, banks, Date.now(), 12);
  const goal = Math.max(1, Number(state.settings?.dailyGoal) || 20);
  const goalDone = Math.min(goal, activity.todayQuestions);
  const todayRate = activity.todayQuestions >= goal ? 100 : Math.round((activity.todayQuestions / goal) * 100);

  const metricCards = [
    {
      label: '已作答题目',
      icon: 'layers',
      value: formatNumber(stats.attemptedQuestions),
      small: `/ ${formatNumber(stats.total)}`,
      sub: `题库覆盖 ${pct(stats.coverage, 1)}，累计提交 ${formatNumber(stats.totalAttempts)} 次`,
    },
    {
      label: '累计正确率',
      icon: 'target',
      value: stats.accuracy === null ? '—' : pct(stats.accuracy, 1),
      small: '',
      sub: stats.judgedAttempts ? `已判定 ${formatNumber(stats.judgedAttempts)} 次，答对 ${formatNumber(stats.correctAttempts)} 次` : '还没有可以判定的作答，补录标答后会自动计算',
    },
    {
      label: '待回顾错题',
      icon: 'rotateCcw',
      value: formatNumber(stats.wrongLast),
      small: '道',
      sub: `已订正 ${formatNumber(stats.corrected)} 道 · 待判定 ${formatNumber(stats.pendingLast)} 道`,
    },
    {
      label: '今日练习',
      icon: 'flame',
      value: formatNumber(activity.todayQuestions),
      small: `/ ${goal} 题`,
      sub: activity.todayQuestions >= goal ? '今日目标已经完成，保持自己的节奏。' : `今日目标完成 ${todayRate}%，还差 ${Math.max(0, goal - activity.todayQuestions)} 题`,
    },
  ];
  const metricsHtml = metricCards
    .map(
      (card) => `
      <div class="metric-card">
        <span class="metric-glyph">${icon(card.icon, 24)}</span>
        <div class="metric-label">${icon(card.icon, 15)} ${card.label}</div>
        <div class="metric-value">${card.value}${card.small ? `<small>${card.small}</small>` : ''}</div>
        <p class="metric-sub">${card.sub}</p>
      </div>`,
    )
    .join('');

  const heatmapHtml = activity.columns
    .map(
      (column) =>
        `<div class="heatmap-col">${column
          .map((day) => {
            const cls = `heat-cell${day.isToday ? ' is-today' : ''}${day.isFuture ? ' is-future' : ''}`;
            const tip = day.isFuture ? `${day.label} · 尚未到来` : `${day.label} · 练习 ${day.unique} 题，作答 ${day.count} 次`;
            return `<span class="${cls}" data-level="${day.intensity}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}"></span>`;
          })
          .join('')}</div>`,
    )
    .join('');

  const insights = [];
  if (!stats.totalAttempts) {
    insights.push('现在还是一张干净的书桌。从任意题库的热身开始，提交第一题后，这里会记录你的练习节奏和正确率。');
  } else {
    if (stats.wrongLast) insights.push(`有 ${stats.wrongLast} 道题最近一次答错。到「复盘 · 待回顾」里逐题看错因，再重新作答。`);
    if (stats.corrected) insights.push(`已经有 ${stats.corrected} 道错题被重新答对，这些题在「复盘 · 已订正」里可以随时回看。`);
    if (stats.pendingLast) insights.push(`还有 ${stats.pendingLast} 道题已作答但暂无标答，可以在做题页点「补录标答」，旧作答会自动重新判定。`);
    if (activity.currentStreak > 1) insights.push(`已经连续练习 ${activity.currentStreak} 天。比起一次做很多，稳定的节奏更容易把方法留下来。`);
    if (!insights.length) insights.push('最近的作答状态不错。继续按章节推进，遇到拿不准的题记得收藏或写下思路。');
    if (activity.todayQuestions >= goal) insights.push(`今天已经练了 ${activity.todayQuestions} 道题，完成每日 ${goal} 题的目标。`);
  }
  const insightsHtml = insights.map((text) => `<div class="insight-item">${icon('sparkles', 16)}<span>${escapeHtml(text)}</span></div>`).join('');

  const bankBreakdownHtml = banks
    .map((bank) => {
      const s = getBankStats(state, bank);
      return `
        <div class="bank-breakdown">
          <div class="bank-breakdown-head">
            <div class="bank-breakdown-title"><span class="subject-badge">${escapeHtml(bank.shortTitle)}</span><span>${escapeHtml(bank.title)}</span></div>
            <div class="bank-breakdown-stats">已答 ${formatNumber(s.attemptedQuestions)} / ${formatNumber(s.total)} 题 · 正确率 ${s.accuracy === null ? '—' : pct(s.accuracy, 1)}</div>
          </div>
          <div class="bar-row">
            <span class="bar-label">覆盖</span>
            <div class="progress-track"><div class="progress-fill fill-coverage" style="width:${pctWidth(s.coverage)}"></div></div>
            <span class="bar-value">${pct(s.coverage, 1)}</span>
          </div>
          <div class="bar-row">
            <span class="bar-label">正确率</span>
            <div class="progress-track"><div class="progress-fill fill-accuracy" style="width:${pctWidth(s.accuracy || 0)}"></div></div>
            <span class="bar-value">${s.accuracy === null ? '—' : pct(s.accuracy, 1)}</span>
          </div>
        </div>`;
    })
    .join('');

  const chapterGroupsHtml = banks
    .map((bank) => {
      const rows = bank.chapters
        .map((chapter) => {
          const s = getChapterStats(state, bank, chapter);
          return `
            <div class="chapter-stat-row">
              <div class="cs-name"><span class="chapter-no">${pad2(chapter.number)}</span><strong title="${escapeHtml(chapter.title)}">${escapeHtml(chapter.title)}</strong></div>
              <div class="cs-bar"><div class="progress-track"><div class="progress-fill" style="width:${pctWidth(s.coverage)}"></div></div></div>
              <div class="cs-num">已答 ${formatNumber(s.attemptedQuestions)} / ${formatNumber(s.total)}</div>
              <div class="cs-rate">${s.accuracy === null ? '—' : pct(s.accuracy)}</div>
            </div>`;
        })
        .join('');
      return `<div class="chapter-stat-group"><div class="chapter-stat-bank-title"><span class="subject-badge">${escapeHtml(bank.shortTitle)}</span>按组进度与正确率</div><div class="chapter-stat-list">${rows}</div></div>`;
    })
    .join('');

  viewRoot.innerHTML = `
    <div class="container page-enter">
      <div class="page-head">
        ${breadcrumb([{ label: '今日书桌', href: '#/' }, { label: '学习数据' }])}
        <div class="page-title-row">
          <div>
            <h1 class="page-title">学习数据</h1>
            <p class="page-sub">这里只统计你真实提交过的作答。数据随着做题自动更新，不需要手动维护表格。</p>
          </div>
          <a class="btn btn-ghost" href="#/review">${icon('bookmark', 16)} 去复盘</a>
        </div>
      </div>
      <div class="metric-grid">${metricsHtml}</div>
      <div class="analytics-grid">
        <section class="panel">
          <div class="panel-head">
            <div><h2 class="panel-title">练习节律</h2><p class="panel-sub">最近 12 周，每一格代表一天。颜色越深，当天练过的不同题目越多；同一天反复重做不会把颜色刷深。</p></div>
            <span class="panel-badge">${icon('flame', 14)} 最佳连续 ${activity.bestStreak} 天</span>
          </div>
          <div class="heatmap-wrap" role="img" aria-label="最近 12 周练习热力图">
            <div class="heatmap-weekdays" aria-hidden="true"><span>一</span><span></span><span>三</span><span></span><span>五</span><span></span><span>日</span></div>
            <div class="heatmap-grid">${heatmapHtml}</div>
          </div>
          <div class="heatmap-footer">
            <span class="heat-legend">少 <i data-level="0"></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i> 多 <span style="margin-left:5px">（每格 1 / 5 / 10 / 20 题）</span></span>
            <span>累计活跃 ${activity.totalActiveDays} 天</span>
          </div>
          <div class="streak-grid">
            <div class="streak-box"><strong>${activity.currentStreak}<small>天</small></strong><span>当前连续</span></div>
            <div class="streak-box"><strong>${activity.bestStreak}<small>天</small></strong><span>最长连续</span></div>
            <div class="streak-box"><strong>${activity.todayAttempts}<small>次</small></strong><span>今日作答次数</span></div>
          </div>
        </section>
        <section class="panel">
          <div class="panel-head">
            <div><h2 class="panel-title">学习提示</h2><p class="panel-sub">根据当前记录自动生成，只提醒下一步可以做什么。</p></div>
          </div>
          <div class="insight-list">${insightsHtml}</div>
        </section>
        <section class="panel panel-wide">
          <div class="panel-head"><div><h2 class="panel-title">题库进度</h2><p class="panel-sub">覆盖 = 至少作答一次的题目占比；正确率 = 已判定作答中答对的比例，包含重新作答。</p></div></div>
          <div class="bank-breakdown-list">${bankBreakdownHtml}</div>
        </section>
        <section class="panel panel-wide">
          <div class="panel-head"><div><h2 class="panel-title">各组掌握情况</h2><p class="panel-sub">按原题库的分组统计，方便把时间留给还没有练到的组。</p></div></div>
          ${chapterGroupsHtml}
        </section>
      </div>
    </div>`;
  window.scrollTo(0, 0);
}

// ---------------------------------------------------------------------------
// 数据与设置
// ---------------------------------------------------------------------------
const THEME_OPTIONS = [
  { value: 'light', label: '日间' },
  { value: 'dark', label: '夜间' },
  { value: 'auto', label: '跟随系统' },
];
const FONT_OPTIONS = [
  { value: 'comfortable', label: '舒适' },
  { value: 'compact', label: '紧凑' },
  { value: 'large', label: '大号' },
];
const QUESTION_FONT_OPTIONS = [
  { value: 'serif', label: '宋体' },
  { value: 'sans', label: '黑体' },
];

function segmentedHtml(action, options, current) {
  return `<div class="segmented" role="group">${options
    .map(
      (option) =>
        `<button type="button" class="${option.value === current ? 'is-active' : ''}" data-action="${action}" data-value="${escapeHtml(option.value)}" aria-pressed="${option.value === current}">${escapeHtml(option.label)}</button>`,
    )
    .join('')}</div>`;
}

function updateSetting(patch) {
  if (!store) return;
  Object.assign(store.state.settings, patch);
  store.commit();
  applyPreferences();
  updateHeaderState();
  refreshPreserveScroll();
}

function exportBackupFile() {
  try {
    const backup = makeBackup(store.state, Date.now());
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const now = new Date();
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}`;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `行测经纬-学习备份-${stamp}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showToast('学习备份已生成并开始下载。', 'success');
  } catch (error) {
    showToast(`导出失败：${error?.message || '浏览器未能生成文件'}`, 'error', 3600);
  }
}

async function handleBackupFile(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024) {
    showToast('备份文件超过 12 MB，不像是本网站导出的学习备份。没有导入任何内容。', 'error', 4200);
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(await file.text());
  } catch {
    showToast('这个文件不是有效的 JSON，未导入任何内容。', 'error', 3600);
    return;
  }
  let incomingRaw = null;
  if (parsed && typeof parsed === 'object') {
    if (parsed.app === APP_ID && parsed.schema === BACKUP_SCHEMA && parsed.state && typeof parsed.state === 'object') incomingRaw = parsed.state;
    else if (parsed.app === APP_ID && parsed.schema === RECORD_SCHEMA) incomingRaw = parsed;
  }
  if (!incomingRaw) {
    showToast('没有识别到「行测经纬」的学习备份结构，未导入任何内容。', 'error', 4000);
    return;
  }
  let incoming;
  try {
    incoming = normalizeState(incomingRaw, banks);
  } catch {
    showToast('备份里的记录格式无法读取，未导入任何内容。', 'error', 3600);
    return;
  }
  const currentCounts = countState(store.state, banks);
  const incomingCounts = countState(incoming, banks);
  pendingImport = { incoming, fileName: file.name || '学习备份.json' };
  const summaryBox = (title, counts) => `
    <div class="import-box">
      <span>${title}</span>
      <strong>${formatNumber(counts.attempts)} 次作答</strong>
      <small>已答 ${formatNumber(counts.attemptedQuestions)} 题 · 错题 ${formatNumber(counts.wrong)} 道 · 收藏 ${formatNumber(counts.bookmarks)} 道</small>
      <small>笔记 ${formatNumber(counts.notes)} 条 · 标答补录 ${formatNumber(counts.overrides)} 条</small>
    </div>`;
  const html = `
    <div class="modal-head">
      <div>
        <p class="eyebrow is-plain">合并导入 · 不覆盖现有记录</p>
        <h2 class="modal-title" id="import-modal-title">导入学习备份</h2>
        <p class="modal-desc">文件：${escapeHtml(pendingImport.fileName)}。确认后会把备份与当前记录逐项合并，不会清空现在已有的作答。</p>
      </div>
      <button type="button" class="modal-close" data-modal-close aria-label="取消导入">${icon('x', 18)}</button>
    </div>
    <div class="modal-body">
      <div class="import-summary">${summaryBox('本机当前记录', currentCounts)}${summaryBox('备份中的记录', incomingCounts)}</div>
      <div class="import-safe">${icon('shieldCheck', 14)} 合并规则：作答记录按时间和答案去重后合并；收藏取并集；同一道题的笔记和标答修改保留更新时间较新的一份；现有记录里独有的内容全部保留。</div>
      <div class="ref-note">${icon('info', 14)}<span>只导入学习记录，不导入或覆盖题库正文。确认前不会写入任何数据。</span></div>
    </div>
    <div class="modal-footer">
      <button type="button" class="btn btn-ghost" data-modal-close>取消</button>
      <button type="button" class="btn btn-primary" data-action="confirm-import">${icon('check', 16)} 确认合并导入</button>
    </div>`;
  openModal({
    html,
    labelledBy: 'import-modal-title',
    initialFocus: '.modal-footer .btn-ghost',
    onClose: () => {
      pendingImport = null;
    },
  });
}

async function confirmImport() {
  if (!pendingImport) return;
  const incoming = pendingImport.incoming;
  try {
    const merged = mergeStates(store.state, incoming, banks, Date.now());
    const mergedCounts = countState(merged, banks);
    await store.replaceState(merged, { immediate: true });
    pendingImport = null;
    closeModal({ restoreFocus: false });
    applyPreferences();
    updateHeaderState();
    refreshPreserveScroll();
    showToast(`备份已合并：当前共有 ${formatNumber(mergedCounts.attempts)} 次作答、${formatNumber(mergedCounts.notes)} 条笔记。`, 'success', 3800);
  } catch (error) {
    showToast(`导入保存失败：${error?.message || '请稍后再试'}`, 'error', 4200);
  }
}

function renderSettingsView() {
  setView('settings');
  setActiveNav('/settings');
  setDocumentTitle('数据与设置');
  if (isModalOpen()) closeModal({ restoreFocus: false });
  document.body.classList.remove('is-solving');
  const state = store.state;
  const settings = state.settings;
  const desc = storageDescription(store.mode);
  const counts = countState(state, banks);
  const stats = getGlobalStats(state, banks);
  const activity = buildActivity(state, banks, Date.now(), 12);
  const goal = Math.max(1, Number(settings.dailyGoal) || 20);
  const saveStateText = store.status === 'error' ? '上次保存没有成功，请点击重试。' : store.mode === 'disk' ? '自动保存到项目文件夹。' : '自动保存在当前浏览器。';

  viewRoot.innerHTML = `
    <div class="container page-enter">
      <div class="page-head">
        ${breadcrumb([{ label: '今日书桌', href: '#/' }, { label: '数据与设置' }])}
        <div class="page-title-row">
          <div>
            <h1 class="page-title">数据与设置</h1>
            <p class="page-sub">调整阅读与练习节奏，管理学习记录。数据先留在自己的设备里，再由你决定什么时候同步到夸克。</p>
          </div>
        </div>
      </div>
      <div class="settings-layout">
        <section class="settings-card span-2">
          <div class="settings-head">
            <div class="settings-icon">${icon('sliders', 20)}</div>
            <div><h2>阅读与外观</h2><p>选择眼睛更舒服的主题、题目字号与字体。偏好保存在本机浏览器，下次打开继续生效。</p></div>
          </div>
          <div class="setting-row">
            <div class="setting-info"><strong>界面主题</strong><span>日间清爽，夜间降低亮度；跟随系统会随电脑或手机的深浅色自动切换。</span></div>
            ${segmentedHtml('set-theme', THEME_OPTIONS, settings.theme)}
          </div>
          <div class="setting-row">
            <div class="setting-info"><strong>题目字号</strong><span>舒适适合长时间阅读；紧凑一屏看更多；大号适合手机或阅读小字时使用。</span></div>
            ${segmentedHtml('set-font', FONT_OPTIONS, settings.fontScale)}
          </div>
          <div class="setting-row">
            <div class="setting-info"><strong>题目字体</strong><span>宋体更接近纸质试卷，黑体在屏幕上更利落。选项和解析保持易读的界面字体。</span></div>
            ${segmentedHtml('set-qfont', QUESTION_FONT_OPTIONS, settings.questionFont)}
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-head">
            <div class="settings-icon">${icon('target', 20)}</div>
            <div><h2>学习节奏</h2><p>用一个不费力的每日目标，提醒自己每天回来做几道题。</p></div>
          </div>
          <div class="setting-row">
            <div class="setting-info"><strong>每日做题目标</strong><span>今日已练 ${activity.todayQuestions} 题，目标 ${goal} 题。目标按自然日统计做过的不重复题目。</span></div>
            <div class="goal-stepper" role="group" aria-label="调整每日做题目标">
              <button type="button" data-action="goal-step" data-step="-5" aria-label="减少 5 题" ${goal <= 5 ? 'disabled' : ''}>${icon('minus', 15)}</button>
              <strong id="goal-stepper-value">${goal}</strong>
              <button type="button" data-action="goal-step" data-step="-1" aria-label="减少 1 题" ${goal <= 1 ? 'disabled' : ''}>−1</button>
              <button type="button" data-action="goal-step" data-step="1" aria-label="增加 1 题" ${goal >= 200 ? 'disabled' : ''}>+1</button>
              <button type="button" data-action="goal-step" data-step="5" aria-label="增加 5 题" ${goal >= 200 ? 'disabled' : ''}>${icon('plus', 15)}</button>
            </div>
          </div>
          <div class="setting-row">
            <div class="setting-info"><strong>今日进度</strong><span>${activity.todayQuestions >= goal ? '今日目标已经完成，做多做少都由你决定。' : `再练 ${Math.max(0, goal - activity.todayQuestions)} 道不重复的题就完成今天的目标。`}</span></div>
            <div class="panel-badge">${icon('flame', 14)} ${activity.todayQuestions} / ${goal} 题</div>
          </div>
        </section>

        <section class="settings-card">
          <div class="settings-head">
            <div class="settings-icon">${icon('hardDrive', 20)}</div>
            <div><h2>数据与备份</h2><p>${escapeHtml(desc.title)}</p></div>
          </div>
          <div class="storage-panel">${icon('shieldCheck', 18)}<div><strong>${escapeHtml(desc.title)}</strong>${escapeHtml(desc.body)}</div></div>
          <div class="data-summary-mini">
            <span class="mini-count">作答 <strong>${formatNumber(counts.attempts)}</strong> 次</span>
            <span class="mini-count">错题 <strong>${formatNumber(counts.wrong)}</strong> 道</span>
            <span class="mini-count">收藏 <strong>${formatNumber(counts.bookmarks)}</strong> 道</span>
            <span class="mini-count">笔记 <strong>${formatNumber(counts.notes)}</strong> 条</span>
            <span class="mini-count">标答补录 <strong>${formatNumber(counts.overrides)}</strong> 条</span>
          </div>
          <div class="data-actions">
            <button type="button" class="btn btn-primary" data-action="export-backup">${icon('download', 16)} 导出学习备份</button>
            <button type="button" class="btn btn-ghost" data-action="import-backup">${icon('upload', 16)} 导入并合并</button>
            ${store.status === 'error' ? `<button type="button" class="btn btn-ghost" data-action="retry-save">${icon('rotateCcw', 16)} 重试保存</button>` : ''}
          </div>
          <input type="file" id="backup-file" accept="application/json,.json" hidden>
          <p class="settings-footnote">${escapeHtml(saveStateText)} 导出的备份只有作答、笔记、收藏和标答修改，不包含题库正文。导入采用合并方式，不会清除现有记录。</p>
        </section>

        <section class="settings-card span-2">
          <div class="settings-head">
            <div class="settings-icon">${icon('cloud', 20)}</div>
            <div><h2>关于行测经纬与夸克同步</h2><p>一个网站做行测，两种保存方式。把「网站文件夹」当作完整备份，就无需多端登录，也无需数据库。</p></div>
          </div>
          <div class="about-facts">
            <div class="about-fact"><strong>${formatNumber(stats.total)}</strong><span>道题已收入网站，含热身与正式题</span></div>
            <div class="about-fact"><strong>${formatNumber(stats.references)}</strong><span>道题已有可对照的标答</span></div>
            <div class="about-fact"><strong>${banks.length}</strong><span>个题库，新增题库只需登记配置</span></div>
          </div>
          <ol class="sync-steps">
            <li><span><strong>电脑上刷题。</strong>双击「行测经纬」文件夹里的启动脚本，用浏览器打开电脑工作台。每次提交、笔记、收藏和标答补录都会写入文件夹内的「学习记录」。</span></li>
            <li><span><strong>定期备份到夸克。</strong>关闭工作台后，把整个「行测经纬」文件夹上传或同步到夸克网盘。里面同时有网站、题库和全部学习记录，换电脑或重装系统都能原样恢复。</span></li>
            <li><span><strong>在线也能直接做。</strong>GitHub Pages 上的在线版适合临时练习。静态网页不会向 GitHub 上传个人作答，记录保存在当前浏览器；换设备时用上面的「导出学习备份 / 导入并合并」迁移。</span></li>
            <li><span><strong>不要让两个地方各改各的。</strong>如果某天同时改过在线版和电脑版，请分别导出备份，再到电脑版逐个导入合并；系统会按题目去重并保留两边的内容。</span></li>
          </ol>
          <p class="settings-footnote">行测经纬 · 版本 ${escapeHtml(manifest.version || '1.0.0')} · 存储位置：${escapeHtml(desc.badge)}。学习记录与题库正文分开保存，更新题库不会覆盖你的个人记录。</p>
        </section>
      </div>
    </div>`;
  window.scrollTo(0, 0);
}

function refreshPreserveScroll() {
  const y = window.scrollY;
  const name = currentView?.name;
  if (name === 'home') renderHomeView();
  else if (name === 'library') renderLibraryView();
  else if (name === 'solve') renderSolveView();
  else if (name === 'review') renderReviewView();
  else if (name === 'analytics') renderAnalyticsView();
  else if (name === 'settings') renderSettingsView();
  else return;
  window.scrollTo(0, y);
}

// ---------------------------------------------------------------------------
// 全局搜索
// ---------------------------------------------------------------------------
function searchAllQuestions(rawQuery) {
  const terms = String(rawQuery || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return [];
  const results = [];
  for (const bank of banks) {
    const subject = store.state.subjects?.[bank.id];
    for (const q of bank.questions) {
      const ctx = bank.index.get(q.id);
      const noteText = subject?.notes?.[q.id]?.text || '';
      const haystack = [
        q.stem,
        ...(q.options || []).map((o) => o.text),
        ctx?.chapter?.title || '',
        noteText,
        `${bank.shortTitle} 第${q.number}题`,
      ]
        .join('\n')
        .toLowerCase();
      if (terms.every((term) => haystack.includes(term))) {
        results.push({ bank, q, ctx, noteText, last: getLastAttempt(store.state, bank.id, q.id) });
        if (results.length >= 60) return results;
      }
    }
  }
  return results;
}

function searchStatusHtml(last) {
  if (!last) return '<span class="search-result-status">未作答</span>';
  if (last.correct === true) return '<span class="search-result-status correct">答对</span>';
  if (last.correct === false) return '<span class="search-result-status wrong">答错</span>';
  return '<span class="search-result-status pending">待判定</span>';
}

function renderSearchResults({ scrollActive = false } = {}) {
  if (!searchUi?.open) return;
  const region = document.getElementById('search-results');
  if (!region) return;
  const query = searchUi.query.trim();
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const results = searchAllQuestions(query);
  searchUi.results = results;
  if (!query) {
    searchUi.active = -1;
    region.innerHTML = '<div class="search-hint"><strong>想找哪道题？</strong>输入题干里的关键词、选项内容或章节名，也可以搜你写过的笔记。<br>空格分隔多个关键词可以缩小范围。</div>';
    return;
  }
  if (!results.length) {
    searchUi.active = -1;
    region.innerHTML = `<div class="search-hint"><strong>没有找到匹配的题</strong>没有题目同时包含「${escapeHtml(query)}」中的全部关键词。换一个更短的词试试，或到复盘里按题库筛选。</div>`;
    return;
  }
  if (searchUi.active < 0) searchUi.active = 0;
  if (searchUi.active >= results.length) searchUi.active = results.length - 1;
  const rows = results
    .map(({ bank, q, ctx, last, noteText }, index) => {
      const snippet = highlightText(makeSnippet(q.stem, terms, 36, 150), terms);
      const noteSnippet = noteText && terms.some((term) => noteText.toLowerCase().includes(term))
        ? `<p class="search-result-note"><span>我的笔记</span>${highlightText(makeSnippet(noteText, terms, 38, 160), terms)}</p>`
        : '';
      return `<a class="search-result${index === searchUi.active ? ' is-active' : ''}" href="${escapeHtml(questionLocation(bank, q.id))}" data-search-index="${index}">
        <div class="search-result-top">
          <span class="sr-bank">${escapeHtml(bank.shortTitle)}</span>
          <span>第 ${q.number} 题</span><span>·</span><span>${escapeHtml(ctx?.chapter?.title || '')}</span><span>·</span><span>${typeLabel(q.type)}</span>
          ${searchStatusHtml(last)}
        </div>
        <p class="search-result-stem">${snippet}</p>
        ${noteSnippet}
      </a>`;
    })
    .join('');
  const more = results.length >= 60 ? '（仅显示前 60 道，请补充关键词缩小范围）' : '';
  region.innerHTML = `<div class="search-count">找到 ${results.length} 道相关题目${more}，按题库和题号排列。</div>${rows}`;
  if (scrollActive) {
    const active = region.querySelector('.search-result.is-active');
    if (active && typeof active.scrollIntoView === 'function') active.scrollIntoView({ block: 'nearest' });
  }
}

function pickSearchResult(index) {
  if (!searchUi?.open) return;
  const result = searchUi.results[index];
  if (!result) return;
  const href = questionLocation(result.bank, result.q.id);
  closeModal({ restoreFocus: false });
  if (location.hash === href) return;
  location.hash = href;
}

function handleSearchKeydown(event) {
  if (!searchUi?.open) return;
  const count = searchUi.results.length;
  if (event.key === 'ArrowDown' && count) {
    event.preventDefault();
    searchUi.active = (searchUi.active + 1 + count) % count;
    renderSearchResults({ scrollActive: true });
  } else if (event.key === 'ArrowUp' && count) {
    event.preventDefault();
    searchUi.active = (searchUi.active - 1 + count) % count;
    renderSearchResults({ scrollActive: true });
  } else if (event.key === 'Enter') {
    event.preventDefault();
    if (count && searchUi.active >= 0) pickSearchResult(searchUi.active);
  }
}

function openSearchModal() {
  if (isModalOpen()) closeModal({ restoreFocus: false });
  searchUi = { query: '', results: [], active: -1, open: true };
  const html = `
    <h2 class="sr-only" id="search-title">搜索题目</h2>
    <div class="search-input-wrap">
      ${icon('search', 20)}
      <input id="search-input" class="search-input" type="search" placeholder="搜索题干、选项或你的笔记…" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="搜索题目" aria-controls="search-results">
      <kbd class="search-esc">Esc</kbd>
    </div>
    <div class="search-results" id="search-results" aria-live="polite"></div>
    <div class="search-footer">
      <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
      <span><kbd>Enter</kbd> 打开</span>
      <span><kbd>Esc</kbd> 关闭</span>
      <span style="margin-left:auto">搜索范围：全部题目、选项与个人笔记</span>
    </div>`;
  openModal({
    html,
    labelledBy: 'search-title',
    panelClass: 'search-modal',
    backdropClass: 'search-backdrop',
    initialFocus: '#search-input',
    onKeydown: handleSearchKeydown,
    onClose: () => {
      searchUi = null;
    },
  });
  renderSearchResults();
}

// ---------------------------------------------------------------------------
// 事件委托
// ---------------------------------------------------------------------------
let searchInputComposing = false;

function isTypingTarget(target) {
  return target instanceof Element && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
}

function isNativeInteractive(target) {
  return target instanceof Element && Boolean(target.closest('a,button,input,textarea,select,summary,[contenteditable="true"],[role="button"]'));
}

function scheduleReviewSearch() {
  clearTimeout(reviewSearchTimer);
  reviewSearchTimer = setTimeout(() => {
    if (reviewUi.composing) return;
    renderReviewView();
    const input = document.getElementById('review-search-input');
    if (input) {
      input.focus({ preventScroll: true });
      const len = input.value.length;
      try {
        input.setSelectionRange(len, len);
      } catch {
        // 某些旧浏览器不支持对 search 类型设置光标，不影响搜索。
      }
    }
  }, 220);
}

function handleGlobalClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  // 点击搜索结果后先收起浮层，再让锚点按正常路由导航。
  const searchResult = target.closest('.search-result');
  if (searchResult && searchUi?.open) {
    closeModal({ restoreFocus: false });
    return;
  }

  // 浮层的关闭按钮与遮罩由 ui.js 处理，这里只分发业务动作。
  if (target.closest('[data-modal-close]')) return;
  const actionEl = target.closest('[data-action]');
  if (!actionEl) return;
  const action = actionEl.dataset.action;
  if (!action) return;

  switch (action) {
    case 'open-search':
      event.preventDefault();
      openSearchModal();
      break;
    case 'save-state-click': {
      (async () => {
        try {
          if (store.status === 'error') await store.retry();
          else await store.flush();
          if (store.status === 'error') showToast(store.lastError || '保存没有成功，请稍后重试。', 'error', 3600);
          else showToast(store.mode === 'disk' ? '已保存到「学习记录/当前进度.json」。' : '已保存到当前浏览器。', 'success');
        } catch (error) {
          showToast(error?.message || '保存失败，请稍后重试。', 'error', 3600);
        }
      })();
      break;
    }
    case 'open-question': {
      event.preventDefault();
      const href = actionEl.dataset.href || '';
      if (!href.startsWith('#/solve/')) break;
      if (location.hash === href) handleRoute();
      else location.hash = href;
      break;
    }
    case 'lib-filter': {
      const bankId = actionEl.dataset.bank;
      if (!bankId || !bankById.has(bankId)) break;
      libraryUi.filter[bankId] = actionEl.dataset.filter || 'all';
      libraryUi.open[bankId] = { ...(libraryUi.open[bankId] || {}) };
      refreshPreserveScroll();
      break;
    }
    case 'lib-toggle': {
      const bankId = actionEl.dataset.bank;
      const chapterId = actionEl.dataset.chapter;
      if (!bankId || !chapterId) break;
      const opened = { ...(libraryUi.open[bankId] || {}) };
      if (Object.prototype.hasOwnProperty.call(opened, chapterId)) delete opened[chapterId];
      else opened[chapterId] = actionEl.getAttribute('aria-expanded') !== 'true';
      libraryUi.open[bankId] = opened;
      refreshPreserveScroll();
      break;
    }
    case 'option': {
      if (!session || currentView?.name !== 'solve') break;
      selectOption(actionEl.dataset.key || '');
      break;
    }
    case 'submit':
      submitCurrentQuestion();
      break;
    case 'prev':
      goPrevQuestion();
      break;
    case 'next':
      goNextQuestion();
      break;
    case 'skip': {
      if (!session) break;
      if (isModalOpen()) closeModal({ restoreFocus: false });
      if (session.results.size > 0) {
        finishSession();
      } else {
        const bank = session.bank;
        session = null;
        document.body.classList.remove('is-solving');
        replaceHash(`#/bank/${encodeURIComponent(bank.id)}`);
        showToast('已退出本组，没有写入任何作答记录。', 'info');
        handleRoute();
      }
      break;
    }
    case 'finish':
      finishSession();
      break;
    case 'finish-from-modal':
      closeModal({ restoreFocus: false });
      finishSession();
      break;
    case 'open-sheet':
      openSheetModal();
      break;
    case 'sheet-jump': {
      const index = Number(actionEl.dataset.index);
      if (!session || !Number.isFinite(index)) break;
      closeModal({ restoreFocus: false });
      goToQuestion(index);
      break;
    }
    case 'restart-set': {
      const bankId = actionEl.dataset.bank;
      if (!bankId || !bankById.has(bankId)) break;
      const params = new URLSearchParams();
      params.set('set', actionEl.dataset.spec || 'all');
      const hash = `#/solve/${encodeURIComponent(bankId)}?${params.toString()}`;
      if (location.hash === hash) startSolveRoute(bankId, params);
      else location.hash = hash;
      break;
    }
    case 'bookmark': {
      const bankId = actionEl.dataset.bank || session?.bank.id;
      const qid = actionEl.dataset.qid;
      const bank = bankById.get(bankId);
      if (!bank || !qid || !bank.index.has(qid)) break;
      const result = toggleBookmark(store.state, bank.id, qid, Date.now());
      store.commit();
      refreshPreserveScroll();
      showToast(result.bookmarked ? '已收藏，之后可在「复盘 · 收藏」里找到。' : '已取消收藏。', 'success', 2200);
      break;
    }
    case 'edit-ref': {
      const bankId = actionEl.dataset.bank || session?.bank.id;
      const qid = actionEl.dataset.qid || session?.questions?.[session.index]?.id;
      if (!bankId || !qid) break;
      openReferenceModal(bankId, qid, () => {
        syncSessionResultAfterReference(bankId, qid);
        refreshPreserveScroll();
      });
      break;
    }
    case 'note': {
      const bankId = actionEl.dataset.bank || session?.bank.id;
      const qid = actionEl.dataset.qid || session?.questions?.[session.index]?.id;
      if (!bankId || !qid) break;
      openNoteFor(bankId, qid, () => refreshPreserveScroll());
      break;
    }
    case 'detail-note': {
      const bankId = actionEl.dataset.bank;
      const qid = actionEl.dataset.qid;
      closeModal({ restoreFocus: false });
      openNoteFor(bankId, qid, () => refreshPreserveScroll());
      break;
    }
    case 'review-detail':
      openQuestionDetail(actionEl.dataset.bank, actionEl.dataset.qid);
      break;
    case 'review-tab': {
      const tab = actionEl.dataset.tab;
      if (!REVIEW_TABS.includes(tab)) break;
      reviewUi.tab = tab;
      reviewUi.page = 1;
      renderReviewView();
      break;
    }
    case 'review-page': {
      const page = Number(actionEl.dataset.page);
      if (!Number.isFinite(page)) break;
      reviewUi.page = page;
      renderReviewView();
      break;
    }
    case 'clear-review-filters': {
      reviewUi.bank = 'all';
      reviewUi.chapter = 'all';
      reviewUi.type = 'all';
      reviewUi.q = '';
      reviewUi.sort = 'recent';
      reviewUi.page = 1;
      renderReviewView();
      break;
    }
    case 'ref-restore': {
      if (!refModal) break;
      refModal.selected = new Set((refModal.q.answer || '').split('').filter((k) => refModal.q.options.some((o) => o.key === k)));
      updateRefModalDom();
      break;
    }
    case 'ref-option': {
      if (!refModal) break;
      const key = actionEl.dataset.refKey;
      if (!refModal.q.options.some((o) => o.key === key)) break;
      if (refModal.q.type === 'multi') {
        const next = new Set(refModal.selected);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        refModal.selected = next;
      } else {
        refModal.selected = new Set([key]);
      }
      updateRefModalDom();
      break;
    }
    case 'ref-save':
      saveRefModal();
      break;
    case 'set-theme': {
      const value = actionEl.dataset.value;
      if (!THEME_OPTIONS.some((item) => item.value === value)) break;
      updateSetting({ theme: value });
      break;
    }
    case 'set-font': {
      const value = actionEl.dataset.value;
      if (!FONT_OPTIONS.some((item) => item.value === value)) break;
      updateSetting({ fontScale: value });
      break;
    }
    case 'set-qfont': {
      const value = actionEl.dataset.value;
      if (!QUESTION_FONT_OPTIONS.some((item) => item.value === value)) break;
      updateSetting({ questionFont: value });
      break;
    }
    case 'goal-step': {
      const step = Number(actionEl.dataset.step) || 0;
      const current = Math.max(1, Number(store.state.settings.dailyGoal) || 20);
      const next = Math.max(1, Math.min(200, current + step));
      if (next === current) break;
      updateSetting({ dailyGoal: next });
      break;
    }
    case 'export-backup':
      exportBackupFile();
      break;
    case 'import-backup': {
      const input = document.getElementById('backup-file');
      if (input) input.click();
      break;
    }
    case 'confirm-import':
      confirmImport();
      break;
    case 'retry-save': {
      (async () => {
        try {
          await store.retry();
          if (store.status === 'error') showToast(store.lastError || '保存仍然没有成功。', 'error', 3600);
          else showToast('已成功保存。', 'success');
          refreshPreserveScroll();
        } catch (error) {
          showToast(error?.message || '保存失败。', 'error', 3600);
        }
      })();
      break;
    }
    default:
      break;
  }
}

function handleDocumentChange(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.matches('[data-review-filter]')) {
    const key = target.dataset.reviewFilter;
    if (!['bank', 'chapter', 'type', 'sort'].includes(key)) return;
    reviewUi[key] = target.value;
    if (key === 'bank') reviewUi.chapter = 'all';
    reviewUi.page = 1;
    clearTimeout(reviewSearchTimer);
    renderReviewView();
    return;
  }
  if (target.id === 'backup-file') {
    const file = target.files && target.files[0];
    target.value = '';
    if (file) handleBackupFile(file);
  }
}

function handleDocumentInput(event) {
  const target = event.target;
  if (!(target instanceof Element)) return;
  if (target.id === 'review-search-input') {
    if (event.isComposing) {
      reviewUi.composing = true;
      return;
    }
    reviewUi.composing = false;
    reviewUi.q = target.value;
    reviewUi.page = 1;
    scheduleReviewSearch();
    return;
  }
  if (target.id === 'search-input' && searchUi?.open) {
    searchUi.query = target.value;
    searchUi.active = 0;
    renderSearchResults();
    return;
  }
  if (target.id === 'note-editor') {
    const count = document.getElementById('note-count');
    if (count) count.textContent = `${target.value.length} / 10000`;
  }
}

function handleDocumentKeydown(event) {
  if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    openSearchModal();
    return;
  }
  if (searchUi?.open || isModalOpen()) return;
  const target = event.target;
  if (!isTypingTarget(target) && event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault();
    openSearchModal();
    return;
  }
  if (currentView?.name !== 'solve' || !session) return;
  if (event.ctrlKey || event.metaKey || event.altKey || isTypingTarget(target)) return;
  const key = event.key;
  if (key === 'ArrowLeft') {
    if (session.index > 0) {
      event.preventDefault();
      goPrevQuestion();
    }
    return;
  }
  if (key === 'ArrowRight') {
    if (session.submitted && session.index < session.questions.length - 1) {
      event.preventDefault();
      goNextQuestion();
    }
    return;
  }
  if (key.length === 1 && !session.submitted) {
    const upper = key.toUpperCase();
    const q = session.questions[session.index];
    if (q && q.options.some((o) => o.key === upper)) {
      event.preventDefault();
      selectOption(upper);
    }
    return;
  }
  if (key === 'Enter' && !isNativeInteractive(target) && !event.shiftKey) {
    if (!session.submitted && session.selected.size) {
      event.preventDefault();
      submitCurrentQuestion();
    } else if (session.submitted && session.index < session.questions.length - 1) {
      event.preventDefault();
      goNextQuestion();
    }
  }
}

function handleCompositionStart(event) {
  if (event.target?.id === 'review-search-input') reviewUi.composing = true;
}

function handleCompositionEnd(event) {
  if (event.target?.id !== 'review-search-input') return;
  reviewUi.composing = false;
  reviewUi.q = event.target.value;
  reviewUi.page = 1;
  scheduleReviewSearch();
}

function bindEvents() {
  if (eventsBound) return;
  eventsBound = true;
  document.addEventListener('click', handleGlobalClick);
  document.addEventListener('change', handleDocumentChange);
  document.addEventListener('input', handleDocumentInput);
  document.addEventListener('keydown', handleDocumentKeydown);
  document.addEventListener('compositionstart', handleCompositionStart);
  document.addEventListener('compositionend', handleCompositionEnd);
  window.addEventListener('hashchange', handleRoute);
  const flushNow = () => {
    if (store && store.status !== 'saved') store.flush().catch(() => {});
  };
  window.addEventListener('pagehide', flushNow);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flushNow();
  });
  const media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  if (media) {
    const onChange = () => {
      if (!store) return;
      applyPreferences();
    };
    if (typeof media.addEventListener === 'function') media.addEventListener('change', onChange);
    else if (typeof media.addListener === 'function') media.addListener(onChange);
  }
}

function cleanupCurrentView() {
  document.body.classList.remove('is-solving', 'sheet-open');
}

function handleRoute() {
  if (!store) return;
  const { path, params } = parseRoute();
  const segments = path.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  const section = segments[0] || '';
  if (isModalOpen()) closeModal({ restoreFocus: false });
  cleanupCurrentView();
  session = null;
  if (!section) {
    renderHomeView();
  } else if (section === 'library' && segments.length === 1) {
    renderLibraryView();
  } else if (section === 'bank' && segments[1] && segments.length === 2) {
    const bankId = segments[1];
    if (!bankById.has(bankId)) {
      renderNotFoundView();
      return;
    }
    renderLibraryView();
    scrollToBankSection(bankId);
  } else if (section === 'solve' && segments[1] && segments.length === 2) {
    startSolveRoute(segments[1], params);
  } else if (section === 'review' && segments.length === 1) {
    const tab = params.get('tab');
    reviewUi.tab = REVIEW_TABS.includes(tab) ? tab : 'wrong';
    const bankId = params.get('bank') || 'all';
    reviewUi.bank = bankId === 'all' || bankById.has(bankId) ? bankId : 'all';
    reviewUi.chapter = params.get('chapter') || 'all';
    reviewUi.type = ['all', 'single', 'multi', 'tf'].includes(params.get('type')) ? params.get('type') : 'all';
    reviewUi.sort = ['recent', 'earliest', 'number'].includes(params.get('sort')) ? params.get('sort') : 'recent';
    reviewUi.q = params.get('q') || '';
    reviewUi.page = Math.max(1, Number(params.get('page')) || 1);
    reviewUi.composing = false;
    renderReviewView();
  } else if (section === 'analytics' && segments.length === 1) {
    renderAnalyticsView();
  } else if (section === 'settings' && segments.length === 1) {
    renderSettingsView();
  } else {
    renderNotFoundView();
    return;
  }
  setActiveNav(path);
  if (section === 'solve') document.body.classList.add('is-solving');
}

async function init() {
  try {
    const response = await fetch('data/library.json', { cache: 'no-cache' });
    if (!response.ok) throw new Error(`题库目录读取失败（HTTP ${response.status}）`);
    manifest = await response.json();
    const rawBanks = await Promise.all(
      (manifest.banks || []).map(async (entry) => {
        const res = await fetch(entry.file, { cache: 'no-cache' });
        if (!res.ok) throw new Error(`题库「${entry.title || entry.id}」读取失败（HTTP ${res.status}）`);
        return res.json();
      }),
    );
    banks = prepareBanks(rawBanks);
    bankById = new Map(banks.map((bank) => [bank.id, bank]));
    if (!banks.length) throw new Error('题库目录里还没有题目');
    renderAppShell();
    viewRoot = document.getElementById('view-root');
    store = await RecordStore.connect(banks);
    applyPreferences();
    updateHeaderState();
    store.subscribe(() => updateHeaderState());
    bindEvents();
    if (!location.hash || location.hash === '#') replaceHash('#/');
    handleRoute();
    if (store.loadWarning) showToast(store.loadWarning, 'info', 5600);
    // 在线版（HTTPS）注册离线外壳；本地工作台跳过，避免开发时误读旧缓存。
    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  } catch (error) {
    const root = document.getElementById('app') || document.body;
    root.innerHTML = `<div class="container" style="padding-top:48px"><div class="empty-state"><div class="empty-icon">${icon('alert', 26)}</div><h3>网站没有成功载入</h3><p>${escapeHtml(error?.message || '资源读取失败，请重新载入页面。')}。若正在电脑上使用，请确认已通过启动脚本打开，而不是直接双击网页文件。</p><button type="button" class="btn btn-primary" onclick="location.reload()">${icon('rotateCcw', 16)} 重新载入</button></div></div>`;
    console.error('[行测经纬] 初始化失败', error);
  }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
else init();

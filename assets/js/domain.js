/**
 * 行测经纬 · 纯数据领域层
 * 不依赖 DOM、存储或网络；浏览器和 Node 测试共用这一份规则。
 */

export const RECORD_SCHEMA = 'xingce-jingwei.records/v1';
export const BACKUP_SCHEMA = 'xingce-jingwei.backup/v1';
export const APP_ID = 'xingce-jingwei';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const finitePositive = (value) => Number.isFinite(value) && value > 0;
const clampInt = (value, min, max, fallback) =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : fallback;

const DEFAULT_SETTINGS = Object.freeze({
  theme: 'auto',
  fontScale: 'comfortable',
  questionFont: 'serif',
  dailyGoal: 20,
  noticeDismissed: false,
});

export function createEmptySubjectState() {
  return { attempts: {}, notes: {}, bookmarks: {}, answerOverrides: {}, answerAudit: [] };
}

/** 预计算索引，后续统计/出题集合均使用这一对象。 */
export function prepareBank(rawBank) {
  if (rawBank && rawBank.index instanceof Map && Array.isArray(rawBank.questions)) return rawBank;
  const questions = [];
  const index = new Map();
  for (const chapter of rawBank.chapters || []) {
    for (const part of chapter.parts || []) {
      for (const question of part.questions || []) {
        questions.push(question);
        index.set(question.id, { question, chapter, part });
      }
    }
  }
  return { ...rawBank, questions, index };
}

export function prepareBanks(banks) {
  return (banks || []).map(prepareBank).sort((a, b) => (a.order || 0) - (b.order || 0));
}

function normalizeSettings(raw) {
  const source = isObject(raw) ? raw : {};
  return {
    theme: ['auto', 'light', 'dark'].includes(source.theme) ? source.theme : DEFAULT_SETTINGS.theme,
    fontScale: ['compact', 'comfortable', 'large'].includes(source.fontScale)
      ? source.fontScale
      : DEFAULT_SETTINGS.fontScale,
    questionFont: ['serif', 'sans'].includes(source.questionFont) ? source.questionFont : DEFAULT_SETTINGS.questionFont,
    dailyGoal: clampInt(Number(source.dailyGoal), 5, 100, DEFAULT_SETTINGS.dailyGoal),
    noticeDismissed: source.noticeDismissed === true,
  };
}

/**
 * 规范化记录。只保留当前题库中真实存在的题号，避免异常导入污染或原型键。
 * @param {object} raw 记录或完整备份
 * @param {Array} preparedBanks prepareBanks 的结果
 * @param {number} now 毫秒时间戳
 */
export function normalizeState(raw, preparedBanks, now = Date.now()) {
  if (!isObject(raw)) throw new Error('记录内容不是有效对象');
  const source = raw.schema === BACKUP_SCHEMA && isObject(raw.state) ? raw.state : raw;
  if (source.schema !== RECORD_SCHEMA || source.app !== APP_ID) {
    throw new Error('这不是「行测经纬」的学习记录');
  }
  const out = {
    schema: RECORD_SCHEMA,
    app: APP_ID,
    revision: clampInt(Number(source.revision), 0, Number.MAX_SAFE_INTEGER, 0),
    createdAt: finitePositive(Number(source.createdAt)) ? Number(source.createdAt) : now,
    updatedAt: finitePositive(Number(source.updatedAt)) ? Number(source.updatedAt) : now,
    savedAt: finitePositive(Number(source.savedAt)) ? Number(source.savedAt) : now,
    settings: normalizeSettings(source.settings),
    session: { lastLocation: null, lastSubjectId: null },
    subjects: {},
  };
  const rawSession = isObject(source.session) ? source.session : {};
  const knownIds = new Set(preparedBanks.map((b) => b.id));
  if (typeof rawSession.lastLocation === 'string' && rawSession.lastLocation.startsWith('#/') && rawSession.lastLocation.length <= 600) {
    out.session.lastLocation = rawSession.lastLocation;
  }
  if (typeof rawSession.lastSubjectId === 'string' && knownIds.has(rawSession.lastSubjectId)) {
    out.session.lastSubjectId = rawSession.lastSubjectId;
  }

  for (const bank of preparedBanks) {
    const rawSubject = isObject(source.subjects) && isObject(source.subjects[bank.id]) ? source.subjects[bank.id] : {};
    const subject = createEmptySubjectState();

    if (isObject(rawSubject.attempts)) {
      for (const [qid, list] of Object.entries(rawSubject.attempts)) {
        const ctx = bank.index.get(qid);
        if (!ctx || !Array.isArray(list)) continue;
        const optionKeys = ctx.question.options.map((o) => o.key);
        const attempts = [];
        for (const a of list) {
          if (!isObject(a) || !finitePositive(Number(a.at))) continue;
          const answer = orderAnswer(ctx.question.type, a.answer, optionKeys);
          if (!answer) continue;
          const attempt = { at: Number(a.at), answer, correct: typeof a.correct === 'boolean' ? a.correct : null };
          if (Number.isFinite(a.durationMs) && a.durationMs >= 0) {
            attempt.durationMs = clampInt(Math.round(a.durationMs), 0, 24 * 60 * 60 * 1000, 0);
          }
          attempts.push(attempt);
        }
        attempts.sort((a, b) => a.at - b.at);
        if (attempts.length) subject.attempts[qid] = attempts;
      }
    }

    if (isObject(rawSubject.notes)) {
      for (const [qid, note] of Object.entries(rawSubject.notes)) {
        if (!bank.index.has(qid) || !isObject(note)) continue;
        const text = typeof note.text === 'string' ? note.text.replace(/\r\n/g, '\n').slice(0, 10000) : '';
        if (!text.trim()) continue;
        subject.notes[qid] = { text, updatedAt: finitePositive(Number(note.updatedAt)) ? Number(note.updatedAt) : now };
      }
    }

    if (isObject(rawSubject.bookmarks)) {
      for (const [qid, at] of Object.entries(rawSubject.bookmarks)) {
        if (!bank.index.has(qid)) continue;
        if (at === true) subject.bookmarks[qid] = now;
        else if (finitePositive(Number(at))) subject.bookmarks[qid] = Number(at);
      }
    }

    if (isObject(rawSubject.answerOverrides)) {
      for (const [qid, override] of Object.entries(rawSubject.answerOverrides)) {
        const ctx = bank.index.get(qid);
        if (!ctx || !isObject(override)) continue;
        const value = normalizeChoice(ctx.question.type, override.value, ctx.question.options.map((o) => o.key));
        if (!value || value === ctx.question.answer) continue;
        subject.answerOverrides[qid] = {
          value,
          updatedAt: finitePositive(Number(override.updatedAt)) ? Number(override.updatedAt) : now,
          previous: typeof override.previous === 'string' ? override.previous.slice(0, 16) : '',
        };
      }
    }

    if (Array.isArray(rawSubject.answerAudit)) {
      const audit = [];
      for (const item of rawSubject.answerAudit) {
        if (!isObject(item) || !bank.index.has(item.qid) || !finitePositive(Number(item.at))) continue;
        audit.push({
          at: Number(item.at),
          qid: item.qid,
          from: typeof item.from === 'string' ? item.from.slice(0, 16) : '',
          to: typeof item.to === 'string' ? item.to.slice(0, 16) : '',
        });
      }
      audit.sort((a, b) => a.at - b.at);
      subject.answerAudit = audit.slice(-1000);
    }
    out.subjects[bank.id] = subject;
  }
  return out;
}

export function createEmptyState(preparedBanks, now = Date.now()) {
  const subjects = {};
  for (const bank of preparedBanks) subjects[bank.id] = createEmptySubjectState();
  return {
    schema: RECORD_SCHEMA,
    app: APP_ID,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    savedAt: now,
    settings: { ...DEFAULT_SETTINGS },
    session: { lastLocation: null, lastSubjectId: null },
    subjects,
  };
}

/** 把任意选择形式整理成按选项顺序排列的大写字母串。 */
export function orderAnswer(type, raw, optionKeys) {
  if (typeof raw !== 'string') return '';
  const letters = [...new Set(raw.toUpperCase().replace(/[^A-Z]/g, '').split(''))].filter((k) => optionKeys.includes(k));
  letters.sort((a, b) => optionKeys.indexOf(a) - optionKeys.indexOf(b));
  const value = letters.join('');
  if (!value) return '';
  if (type !== 'multi' && value.length !== 1) return '';
  return value;
}

export function normalizeChoice(type, raw, optionKeys) {
  return orderAnswer(type, raw, optionKeys);
}

export function validateReferenceValue(type, raw, optionKeys) {
  const value = orderAnswer(type, raw, optionKeys);
  if (!value) throw new Error(type === 'multi' ? '请至少选择一个正确选项' : '请选择一个有效选项');
  return value;
}

export function isCorrect(type, selected, reference) {
  if (!selected || !reference) return false;
  const a = type === 'multi' ? [...selected].sort().join('') : selected;
  const b = type === 'multi' ? [...reference].sort().join('') : reference;
  return a === b;
}

export function getReference(state, bank, qid) {
  const override = state.subjects?.[bank.id]?.answerOverrides?.[qid];
  if (override && typeof override.value === 'string') return override.value;
  return bank.index.get(qid)?.question.answer || '';
}

export function getLastAttempt(state, bankId, qid) {
  const list = state.subjects?.[bankId]?.attempts?.[qid];
  return Array.isArray(list) && list.length ? list[list.length - 1] : null;
}

export function recordAttempt(state, bank, qid, rawAnswer, now = Date.now(), durationMs = 0) {
  const ctx = bank.index.get(qid);
  if (!ctx) throw new Error('题目不存在');
  const answer = normalizeChoice(ctx.question.type, rawAnswer, ctx.question.options.map((o) => o.key));
  if (!answer) throw new Error('请选择答案后再提交');
  const subject = state.subjects[bank.id] || (state.subjects[bank.id] = createEmptySubjectState());
  const reference = getReference(state, bank, qid);
  const attempt = {
    at: now,
    answer,
    correct: reference ? isCorrect(ctx.question.type, answer, reference) : null,
  };
  if (Number.isFinite(durationMs) && durationMs >= 0) {
    attempt.durationMs = clampInt(Math.round(durationMs), 0, 24 * 60 * 60 * 1000, 0);
  }
  (subject.attempts[qid] || (subject.attempts[qid] = [])).push(attempt);
  state.updatedAt = now;
  return attempt;
}

/**
 * 补录或更正参考答案。不会删除任何作答、笔记或收藏。
 * 已判定的历史作答保留当时结论；尚无标答时的待判定尝试会按新标答判定。
 */
export function setReference(state, bank, qid, rawValue, now = Date.now()) {
  const ctx = bank.index.get(qid);
  if (!ctx) throw new Error('题目不存在');
  const value = validateReferenceValue(ctx.question.type, rawValue, ctx.question.options.map((o) => o.key));
  const subject = state.subjects[bank.id] || (state.subjects[bank.id] = createEmptySubjectState());
  const before = getReference(state, bank, qid);
  if (before === value) return { changed: false, from: before, to: value, resolvedPending: 0 };
  let resolvedPending = 0;
  for (const attempt of subject.attempts[qid] || []) {
    if (attempt.correct === null) {
      attempt.correct = isCorrect(ctx.question.type, attempt.answer, value);
      resolvedPending += 1;
    }
  }
  if (value === ctx.question.answer) {
    delete subject.answerOverrides[qid];
  } else {
    subject.answerOverrides[qid] = { value, updatedAt: now, previous: before || '' };
  }
  subject.answerAudit.push({ at: now, qid, from: before || '', to: value });
  if (subject.answerAudit.length > 1000) subject.answerAudit = subject.answerAudit.slice(-1000);
  state.updatedAt = now;
  return { changed: true, from: before, to: value, resolvedPending };
}

export function saveNote(state, bank, qid, rawText, now = Date.now()) {
  if (!bank.index.has(qid)) return false;
  const subject = state.subjects[bank.id] || (state.subjects[bank.id] = createEmptySubjectState());
  const text = typeof rawText === 'string' ? rawText.replace(/\r\n/g, '\n').slice(0, 10000) : '';
  if (!text.trim()) delete subject.notes[qid];
  else subject.notes[qid] = { text, updatedAt: now };
  state.updatedAt = now;
  return true;
}

export function toggleBookmark(state, bankId, qid, now = Date.now()) {
  const subject = state.subjects[bankId];
  if (!subject) return { bookmarked: false, changed: false };
  if (subject.bookmarks[qid]) {
    delete subject.bookmarks[qid];
    state.updatedAt = now;
    return { bookmarked: false, changed: true };
  }
  subject.bookmarks[qid] = now;
  state.updatedAt = now;
  return { bookmarked: true, changed: true };
}

/** 按集合说明取题；顺序固定，复习集合按最近作答时间倒序。 */
export function buildSet(state, bank, spec) {
  const subject = state.subjects?.[bank.id];
  const all = bank.questions;
  if (!spec || spec === 'all') return [...all];
  const parts = String(spec).split(':');
  if (parts[0] === 'group') {
    const chapter = bank.chapters.find((c) => c.id === parts[1]);
    if (!chapter) return [];
    if (parts[2]) {
      const part = chapter.parts.find((p) => p.kind === parts[2]);
      return part ? [...part.questions] : [];
    }
    return chapter.parts.flatMap((p) => p.questions);
  }
  if (spec === 'wrong' || spec === 'corrected') {
    const list = [];
    for (const q of all) {
      const attempts = subject?.attempts?.[q.id];
      if (!attempts?.length) continue;
      const last = attempts[attempts.length - 1];
      if (spec === 'wrong' && last.correct === false) list.push({ q, at: last.at });
      if (spec === 'corrected' && last.correct === true && attempts.some((a) => a.correct === false)) {
        list.push({ q, at: last.at });
      }
    }
    return list.sort((a, b) => b.at - a.at).map((x) => x.q);
  }
  if (spec === 'bookmarked') {
    return all
      .filter((q) => subject?.bookmarks?.[q.id])
      .sort((a, b) => subject.bookmarks[b.id] - subject.bookmarks[a.id]);
  }
  if (spec === 'noted') {
    return all
      .filter((q) => subject?.notes?.[q.id]?.text?.trim())
      .sort((a, b) => (subject.notes[b.id]?.updatedAt || 0) - (subject.notes[a.id]?.updatedAt || 0));
  }
  if (spec === 'fresh') return all.filter((q) => !subject?.attempts?.[q.id]?.length);
  return [];
}

export function questionLocation(bank, qid) {
  const ctx = bank.index.get(qid);
  if (!ctx) return '#/';
  return `#/solve/${bank.id}?set=group:${ctx.chapter.id}:${ctx.part.kind}&q=${encodeURIComponent(qid)}`;
}

function statsForQuestions(state, bank, questions) {
  const subject = state.subjects?.[bank.id];
  let references = 0;
  let attemptedQuestions = 0;
  let correctLast = 0;
  let wrongLast = 0;
  let pendingLast = 0;
  let everWrong = 0;
  let corrected = 0;
  let totalAttempts = 0;
  let judgedAttempts = 0;
  let correctAttempts = 0;
  let bookmarks = 0;
  let notes = 0;
  for (const q of questions) {
    if (getReference(state, bank, q.id)) references += 1;
    const attempts = subject?.attempts?.[q.id] || [];
    if (attempts.length) {
      attemptedQuestions += 1;
      const last = attempts[attempts.length - 1];
      const hadWrong = attempts.some((a) => a.correct === false);
      if (hadWrong) everWrong += 1;
      if (last.correct === true) correctLast += 1;
      else if (last.correct === false) wrongLast += 1;
      else pendingLast += 1;
      if (hadWrong && last.correct === true) corrected += 1;
      totalAttempts += attempts.length;
      for (const attempt of attempts) {
        if (attempt.correct !== null) {
          judgedAttempts += 1;
          if (attempt.correct) correctAttempts += 1;
        }
      }
    }
    if (subject?.bookmarks?.[q.id]) bookmarks += 1;
    if (subject?.notes?.[q.id]?.text?.trim()) notes += 1;
  }
  const total = questions.length;
  return {
    total,
    references,
    unanswered: total - references,
    attemptedQuestions,
    correctLast,
    wrongLast,
    pendingLast,
    pendingReview: wrongLast,
    everWrong,
    corrected,
    totalAttempts,
    judgedAttempts,
    correctAttempts,
    accuracy: judgedAttempts ? correctAttempts / judgedAttempts : null,
    coverage: total ? attemptedQuestions / total : 0,
    referenceCoverage: total ? references / total : 0,
    bookmarks,
    notes,
  };
}

export function getBankStats(state, bank) {
  return statsForQuestions(state, bank, bank.questions);
}

export function getChapterStats(state, bank, chapter) {
  const partStats = {};
  const list = [];
  for (const part of chapter.parts) {
    partStats[part.kind] = statsForQuestions(state, bank, part.questions);
    list.push(...part.questions);
  }
  return { ...statsForQuestions(state, bank, list), parts: partStats };
}

export function getGlobalStats(state, banks, now = Date.now()) {
  const base = {
    total: 0,
    references: 0,
    unanswered: 0,
    attemptedQuestions: 0,
    correctLast: 0,
    wrongLast: 0,
    pendingLast: 0,
    pendingReview: 0,
    everWrong: 0,
    corrected: 0,
    totalAttempts: 0,
    judgedAttempts: 0,
    correctAttempts: 0,
    bookmarks: 0,
    notes: 0,
  };
  for (const bank of banks) {
    const s = getBankStats(state, bank);
    for (const key of Object.keys(base)) base[key] += s[key];
  }
  base.accuracy = base.judgedAttempts ? base.correctAttempts / base.judgedAttempts : null;
  base.coverage = base.total ? base.attemptedQuestions / base.total : 0;
  base.referenceCoverage = base.total ? base.references / base.total : 0;
  return base;
}

function dateKeyFromDate(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function localDateKey(ts) {
  return dateKeyFromDate(new Date(ts));
}

function shiftLocalDay(d, delta) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + delta);
}

/**
 * 最近若干周的日历热力数据（周一为首行）。
 * 计数以作答次数为准；强度以当日练过的不同题目数为准，避免反复重做刷高热度。
 */
export function buildActivity(state, banks, now = Date.now(), weeks = 8) {
  const attemptsByDate = new Map();
  const uniqueByDate = new Map();
  const allAttempts = [];
  for (const bank of banks) {
    const subject = state.subjects?.[bank.id];
    if (!subject) continue;
    for (const q of bank.questions) {
      for (const attempt of subject.attempts?.[q.id] || []) {
        const key = localDateKey(attempt.at);
        attemptsByDate.set(key, (attemptsByDate.get(key) || 0) + 1);
        if (!uniqueByDate.has(key)) uniqueByDate.set(key, new Set());
        uniqueByDate.get(key).add(q.id);
        allAttempts.push(attempt.at);
      }
    }
  }
  const today = new Date(now);
  const todayDate = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const todayKey = dateKeyFromDate(todayDate);
  const weekdayFromMonday = (todayDate.getDay() + 6) % 7;
  const start = shiftLocalDay(todayDate, -weekdayFromMonday - (weeks - 1) * 7);
  const columns = [];
  for (let w = 0; w < weeks; w += 1) {
    const column = [];
    for (let d = 0; d < 7; d += 1) {
      const day = shiftLocalDay(start, w * 7 + d);
      const key = dateKeyFromDate(day);
      const count = attemptsByDate.get(key) || 0;
      const unique = uniqueByDate.get(key)?.size || 0;
      const intensity = unique >= 20 ? 4 : unique >= 10 ? 3 : unique >= 5 ? 2 : unique >= 1 ? 1 : 0;
      column.push({
        key,
        label: `${day.getMonth() + 1}月${day.getDate()}日`,
        weekday: (day.getDay() + 6) % 7,
        count,
        unique,
        intensity,
        isFuture: day.getTime() > todayDate.getTime(),
        isToday: key === todayKey,
      });
    }
    columns.push(column);
  }

  const activeDates = [...uniqueByDate.keys()].sort();
  const activeSet = new Set(activeDates);
  let cursor = todayDate;
  if (!activeSet.has(todayKey)) cursor = shiftLocalDay(todayDate, -1);
  let currentStreak = 0;
  while (activeSet.has(dateKeyFromDate(cursor))) {
    currentStreak += 1;
    cursor = shiftLocalDay(cursor, -1);
  }
  let bestStreak = 0;
  let running = 0;
  let prevDate = null;
  for (const key of activeDates) {
    const [y, m, d] = key.split('-').map(Number);
    const date = new Date(y, m - 1, d);
    if (prevDate && Math.round((date - prevDate) / 86400000) === 1) running += 1;
    else running = 1;
    if (running > bestStreak) bestStreak = running;
    prevDate = date;
  }
  const todaySet = uniqueByDate.get(todayKey);
  return {
    columns,
    currentStreak,
    bestStreak,
    todayQuestions: todaySet?.size || 0,
    todayAttempts: attemptsByDate.get(todayKey) || 0,
    totalActiveDays: activeDates.length,
  };
}

function mergeAttempts(a = [], b = []) {
  const seen = new Map();
  for (const list of [a, b]) {
    for (const attempt of list) {
      const key = `${attempt.at}|${attempt.answer}|${attempt.correct}|${attempt.durationMs ?? ''}`;
      if (!seen.has(key)) seen.set(key, { ...attempt });
    }
  }
  return [...seen.values()].sort((x, y) => x.at - y.at);
}

/** 合并导入：作答、笔记、收藏、标答修改逐项合并，不丢任何一边。 */
export function mergeStates(current, incoming, preparedBanks, now = Date.now()) {
  const a = normalizeState(current, preparedBanks, now);
  const b = normalizeState(incoming, preparedBanks, now);
  const out = normalizeState(a, preparedBanks, now);
  out.updatedAt = Math.max(now, a.updatedAt, b.updatedAt);
  if (!out.session.lastLocation && b.session.lastLocation) out.session = { ...b.session };
  for (const bank of preparedBanks) {
    const sa = a.subjects[bank.id];
    const sb = b.subjects[bank.id];
    const so = out.subjects[bank.id];
    const ids = new Set([...Object.keys(sa.attempts), ...Object.keys(sb.attempts)]);
    for (const qid of ids) {
      const list = mergeAttempts(sa.attempts[qid], sb.attempts[qid]);
      if (list.length) so.attempts[qid] = list;
    }
    for (const qid of new Set([...Object.keys(sa.notes), ...Object.keys(sb.notes)])) {
      const x = sa.notes[qid];
      const y = sb.notes[qid];
      if (!x) so.notes[qid] = y;
      else if (!y) so.notes[qid] = x;
      else so.notes[qid] = y.updatedAt > x.updatedAt ? y : x;
    }
    for (const qid of new Set([...Object.keys(sa.bookmarks), ...Object.keys(sb.bookmarks)])) {
      const x = sa.bookmarks[qid];
      const y = sb.bookmarks[qid];
      so.bookmarks[qid] = x && y ? Math.min(x, y) : x || y;
    }
    for (const qid of new Set([...Object.keys(sa.answerOverrides), ...Object.keys(sb.answerOverrides)])) {
      const x = sa.answerOverrides[qid];
      const y = sb.answerOverrides[qid];
      if (!x) so.answerOverrides[qid] = y;
      else if (!y) so.answerOverrides[qid] = x;
      else so.answerOverrides[qid] = y.updatedAt > x.updatedAt ? y : x;
    }
    const auditSeen = new Map();
    for (const item of [...sa.answerAudit, ...sb.answerAudit]) {
      auditSeen.set(`${item.at}|${item.qid}|${item.from}|${item.to}`, item);
    }
    so.answerAudit = [...auditSeen.values()].sort((x, y) => x.at - y.at).slice(-1000);
  }
  return out;
}

export function countState(state, preparedBanks) {
  const stats = getGlobalStats(state, preparedBanks);
  let notes = stats.notes;
  let overrides = 0;
  for (const bank of preparedBanks) overrides += Object.keys(state.subjects?.[bank.id]?.answerOverrides || {}).length;
  return {
    attempts: stats.totalAttempts,
    attemptedQuestions: stats.attemptedQuestions,
    references: stats.references,
    accuracy: stats.accuracy,
    wrong: stats.wrongLast,
    bookmarks: stats.bookmarks,
    notes,
    overrides,
  };
}

export function makeBackup(state, now = Date.now()) {
  return {
    app: APP_ID,
    schema: BACKUP_SCHEMA,
    name: '行测经纬 · 学习备份',
    exportedAt: new Date(now).toISOString(),
    note: '此文件仅包含个人作答、笔记、收藏与标答补录，不包含题库正文。',
    state,
  };
}

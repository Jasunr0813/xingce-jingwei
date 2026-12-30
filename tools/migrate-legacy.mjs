#!/usr/bin/env node
/**
 * 一次性迁移：把旧版两套独立题库整理成「行测经纬」统一内容格式。
 * 原始资料只在 archive 中只读使用；迁移结果全部写到当前项目。
 * 可重复执行；不会改动 archive、学习记录里的原始恢复文件。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LEGACY = path.join(ROOT, 'archive', '旧版-夸克刷题云库');
const RAW = path.join(ROOT, '学习记录', '迁移存档', '夸克旧存储原件');
const now = new Date().toISOString();
const nowMs = Date.now();

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
};
const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const countTypes = (questions) => {
  const result = { single: 0, multi: 0, tf: 0 };
  for (const q of questions) result[q.type] = (result[q.type] || 0) + 1;
  return result;
};

function migrateBank({ sourcePath, legacyId, recoveredKey, config }) {
  const sourceFile = path.join(LEGACY, sourcePath);
  const source = readJson(sourceFile);
  const recovered = readJson(path.join(RAW, `${recoveredKey}.json`));
  const recoveredTimes = recovered.answerTimes || {};
  const recoveredAnswers = recovered.answers || {};
  const expected = new Map();
  for (const group of source.groups) {
    for (const kind of ['warmup', 'formal']) {
      for (const q of group[kind] || []) expected.set(q.id, { ...q, group, kind });
    }
  }
  const missingIds = Object.keys(recoveredAnswers).filter((id) => !expected.has(id));
  if (missingIds.length) throw new Error(`${legacyId}: 恢复记录包含不存在的题号 ${missingIds.join(', ')}`);

  const all = [];
  const chapters = source.groups.map((group, i) => {
    const chapterId = `g${String(group.id).padStart(2, '0')}`;
    const parts = [];
    for (const kind of ['warmup', 'formal']) {
      const items = group[kind] || [];
      if (!items.length) continue;
      const questions = items.map((q) => {
        const type = q.type || 'single';
        const baseline = String(q.answer || '').trim().toUpperCase();
        const recoveredValue = recoveredAnswers[q.id];
        const hasRecovered = typeof recoveredValue === 'string' && recoveredValue.length > 0;
        const answer = hasRecovered ? recoveredValue : baseline;
        const keys = (q.options || []).map((o) => o.key);
        const valid =
          type === 'multi'
            ? answer.split('').every((k) => keys.includes(k)) && new Set(answer.split('')).size === answer.length
            : keys.includes(answer) || answer === '';
        if (!valid) throw new Error(`${legacyId}/${q.id}: 无效答案 ${answer}`);
        if (hasRecovered && baseline && baseline !== recoveredValue) {
          throw new Error(`${legacyId}/${q.id}: 恢复答案与预置答案冲突（${recoveredValue} ≠ ${baseline}）`);
        }
        const out = {
          id: q.id,
          number: q.number,
          originalNo: q.originalNo ?? '',
          source: q.source ?? '',
          tags: Array.isArray(q.tags) ? q.tags : [],
          page: q.page ?? null,
          type,
          stem: q.stem,
          options: (q.options || []).map((o) => ({ key: o.key, text: o.text })),
          answer,
          answerUpdatedAt: answer
            ? hasRecovered
              ? recoveredTimes[q.id] || recovered.updatedAt || now
              : source.meta.defaultTimestamp || now
            : null,
          answerOrigin: answer ? (hasRecovered ? 'legacy-local-storage' : 'legacy-bank') : '',
        };
        for (const field of ['explanation', 'analysis', 'explain', 'difficulty']) {
          if (q[field] != null && q[field] !== '') out[field] = q[field];
        }
        all.push(out);
        return out;
      });
      parts.push({
        id: `${chapterId}-${kind}`,
        kind,
        label: kind === 'warmup' ? config.warmupLabel : '正式题',
        stats: {
          total: questions.length,
          answered: questions.filter((q) => q.answer).length,
        },
        questions,
      });
    }
    return {
      id: chapterId,
      number: group.id,
      order: i + 1,
      title: group.title,
      subtitle: group.subtitle ?? '',
      category: group.category ?? null,
      stats: {
        warmup: (group.warmup || []).length,
        formal: (group.formal || []).length,
        total: (group.warmup || []).length + (group.formal || []).length,
        answered: parts.flatMap((p) => p.questions).filter((q) => q.answer).length,
      },
      parts,
    };
  });

  const types = countTypes(all);
  const answered = all.filter((q) => q.answer).length;
  const bank = {
    schema: 'xingce-jingwei.bank/v1',
    id: config.id,
    slug: config.slug,
    order: config.order,
    title: config.title,
    shortTitle: config.shortTitle,
    subtitle: config.subtitle,
    category: config.category,
    description: config.description,
    note: config.note,
    version: '1.0.0',
    contentRevision: now,
    legacy: {
      libraryId: legacyId,
      sourceVersion: source.meta.sourceVersion || '',
      sourceFile: 'archive/旧版-夸克刷题云库/' + sourcePath.replace(/^.*?01_题库[\\/]/, '01_题库/'),
      sourceSha256: sha256(sourceFile),
    },
    theme: config.theme,
    stats: {
      chapters: chapters.length,
      warmup: all.filter((q) => expected.get(q.id).kind === 'warmup').length,
      formal: all.filter((q) => expected.get(q.id).kind === 'formal').length,
      total: all.length,
      single: types.single,
      multi: types.multi,
      tf: types.tf,
      answered,
      explanations: all.filter((q) => q.explanation || q.analysis || q.explain).length,
    },
    chapters,
  };
  writeJson(path.join(ROOT, 'data', 'banks', `${config.slug}.json`), bank);
  return {
    bank,
    recovery: {
      recoveredFrom: `Quark Local Storage · file:// · ${recoveredKey}`,
      recoveredAnswers: Object.keys(recoveredAnswers).length,
      mergedIntoBaseline: all.filter((q) => q.answerOrigin === 'legacy-local-storage').length,
      matchedPreloaded: all.filter((q) => recoveredAnswers[q.id] && recoveredAnswers[q.id] === expected.get(q.id).answer).length,
      invalidIds: missingIds,
      unansweredAfterMigration: all.filter((q) => !q.answer).map((q) => q.id),
      recoveredUpdatedAt: recovered.updatedAt || null,
      recoveredLast: recovered.last || null,
      recoveredPracticeCount: Object.keys(recovered.practice || {}).length,
    },
  };
}

const configs = [
  {
    sourcePath: path.join('01_题库', '黑马言语500题', '题库数据.json'),
    legacyId: 'heima-yuyan-500',
    recoveredKey: 'heima-yuyan-quiz-v1',
    config: {
      id: 'heima-yanyu-500',
      slug: 'heima-yanyu',
      order: 1,
      title: '黑马言语 500 题',
      shortTitle: '黑马言语',
      subtitle: '课堂刷题本',
      category: '言语理解与表达',
      description: '20 组课堂专题，从逻辑填空到中心理解，再到语句表达。热身与正式题分开练，适合跟课与复盘。',
      note: '已从旧版本机记录恢复 32 道标答（第 1 组热身 10 题、正式题前 22 题）；其余 518 题可随堂补录。',
      warmupLabel: '热身',
      theme: { key: 'pine', motif: '言', kicker: 'VERBAL · 500', color: '#173f36', accent: '#d6a758' },
    },
  },
  {
    sourcePath: path.join('01_题库', '时政是条线思维课', '题库数据.json'),
    legacyId: 'shizheng-tiaoxian-2027',
    recoveredKey: 'shizheng-tiaoxian-quiz-v1',
    config: {
      id: 'shizheng-tiaoxian-2027',
      slug: 'shizheng-tiaoxian',
      order: 2,
      title: '时政是条线思维课',
      shortTitle: '时政一条线',
      subtitle: '课堂刷题本',
      category: '时政热点 · 理论思维',
      description: '沿七章专题梳理时政表达：言语理解、绝对选项、同构思维、并列结构、A 与 -A。336 道正式题配有讲义参考答案。',
      note: '336 道正式题的讲义参考答案完整保留；第一章开胃小菜 1 题暂无标答，可随堂补录。',
      warmupLabel: '开胃小菜',
      theme: { key: 'cinnabar', motif: '时', kicker: 'CURRENT AFFAIRS · 2027', color: '#7f342b', accent: '#e2b66c' },
    },
  },
];

const migrated = configs.map(migrateBank);
const nowDate = now.slice(0, 10);
const library = {
  schema: 'xingce-jingwei.library/v1',
  name: '行测经纬',
  roman: 'XINGCE ATLAS',
  tagline: '把零散的题，练成自己的经纬。',
  intro: '一套安静、专注的行测书桌。按章节练习，记录每一次作答、订正与思考。',
  version: '1.0.0',
  updatedAt: now,
  defaults: { dailyGoal: 20 },
  banks: migrated.map(({ bank }) => ({
    id: bank.id,
    slug: bank.slug,
    title: bank.title,
    shortTitle: bank.shortTitle,
    subtitle: bank.subtitle,
    category: bank.category,
    description: bank.description,
    file: `data/banks/${bank.slug}.json`,
    theme: bank.theme,
    stats: bank.stats,
  })),
};
writeJson(path.join(ROOT, 'data', 'library.json'), library);

const total = migrated.reduce((n, m) => n + m.bank.stats.total, 0);
const answered = migrated.reduce((n, m) => n + m.bank.stats.answered, 0);
const report = {
  schema: 'xingce-jingwei.recovery-report/v1',
  generatedAt: now,
  source: 'Quark 浏览器 profile · Default/Local Storage/leveldb · origin file://',
  note: '原始记录含个人时间信息，只保存在本目录与旧存储原件中，不进入 GitHub 发布白名单。',
  summary: { banks: migrated.length, questions: total, referenceAnswers: answered, storagePracticeItems: 0 },
  banks: migrated.map(({ bank, recovery }) => ({ id: bank.id, title: bank.title, recovery })),
};
writeJson(path.join(ROOT, '学习记录', '迁移存档', '恢复核对报告.json'), report);

// 电脑端初始进度：没有刷题作答，但有上次停留位置，方便无缝继续。
const initialPath = path.join(ROOT, '学习记录', '当前进度.json');
if (!fs.existsSync(initialPath)) {
  const initialState = {
    schema: 'xingce-jingwei.records/v1',
    app: 'xingce-jingwei',
    revision: 0,
    createdAt: nowMs,
    updatedAt: nowMs,
    savedAt: nowMs,
    settings: {
      theme: 'auto',
      fontScale: 'comfortable',
      questionFont: 'serif',
      dailyGoal: 20,
      noticeDismissed: false,
    },
    session: {
      lastLocation: '#/solve/heima-yanyu-500?set=group:g01:formal&q=g01-f22',
      lastSubjectId: 'heima-yanyu-500',
    },
    subjects: Object.fromEntries(migrated.map(({ bank }) => [bank.id, { attempts: {}, notes: {}, bookmarks: {}, answerOverrides: {}, answerAudit: [] }])),
  };
  writeJson(initialPath, initialState);
}

for (const { bank, recovery } of migrated) {
  console.log(`${bank.slug}: ${bank.stats.total} 题 | 标答 ${bank.stats.answered} | 恢复合并 ${recovery.mergedIntoBaseline} | 未录 ${recovery.unansweredAfterMigration.length}`);
}
console.log(`library: ${migrated.length} banks, ${total} questions, ${answered} reference answers`);

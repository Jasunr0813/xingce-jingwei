/**
 * 行测经纬 · 本地工作台端到端验收
 * 运行：先启动 `node server.js` 与带 9222 调试端口的 Chrome，再执行 `node tests/e2e.mjs`。
 * 注意：本脚本会真实操作用题库；请使用独立测试记录，或运行后在设置中导入原始记录再合并。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CDP_URL, openPage, closePage } from './cdp.mjs';
import {
  prepareBank, prepareBanks, createEmptyState, recordAttempt, saveNote, toggleBookmark, makeBackup,
} from '../assets/js/domain.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = process.env.SITE_URL || 'http://127.0.0.1:8787';
const SHOTS = path.join(ROOT, 'tests', 'screenshots');
const DOWNLOADS = path.join(ROOT, 'tests', '.downloads');
const library = JSON.parse(await fs.readFile(path.join(ROOT, 'data', 'library.json'), 'utf8'));
const rawBanks = [];
for (const item of library.banks) rawBanks.push(JSON.parse(await fs.readFile(path.join(ROOT, item.file), 'utf8')));
const banks = prepareBanks(rawBanks);
const heima = banks[0];
const shizheng = banks[1];
const testNote = '易混点：第一空看搭配，第二空看语义轻重。';
const results = [];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function check(condition, label, detail = '') {
  results.push({ label, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!condition) throw new Error(`检查失败：${label}${detail ? ` — ${detail}` : ''}`);
}
async function step(label, fn) {
  process.stdout.write(`\n▸ ${label}\n`);
  return fn();
}
async function apiState() {
  const response = await fetch(`${SITE}/api/state`);
  if (!response.ok) throw new Error(`读取磁盘记录失败 HTTP ${response.status}`);
  return (await response.json()).state;
}
async function waitDisk(predicate, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let state;
  while (Date.now() < end) {
    state = await apiState();
    if (predicate(state)) return state;
    await pause(100);
  }
  throw new Error(`磁盘记录等待超时：${label}`);
}
const js = JSON.stringify;
async function go(cdp, hash, waitExpr = "document.querySelector('#view-root h1, #question-card')") {
  await cdp.eval(`location.hash = ${js(hash)}`);
  await cdp.waitFor(waitExpr);
  await pause(180);
}
async function title(cdp) { return cdp.eval('document.title'); }
async function text(cdp, selector) { return cdp.eval(`document.querySelector(${js(selector)})?.textContent?.replace(/\\s+/g, ' ').trim() || ''`); }
async function option(cdp, key) { await cdp.click(`#question-card .option[data-key="${key}"]`); await pause(45); }
async function submit(cdp) { await cdp.click('.desktop-action-row [data-action="submit"]'); await pause(180); }

await fs.mkdir(SHOTS, { recursive: true });
await fs.rm(DOWNLOADS, { recursive: true, force: true });
await fs.mkdir(DOWNLOADS, { recursive: true });
let cdp;
try {
  cdp = await openPage(`${SITE}/#/`, { width: 1440, height: 1000 });
  await cdp.waitFor("document.querySelector('#view-root h1')");
  await cdp.eval("localStorage.clear()");
  await cdp.reload();
  await cdp.waitFor("document.querySelector('#view-root h1')");
  await pause(250);

  await step('首页与初始数据完整性', async () => {
    check((await title(cdp)).includes('行测经纬'), '首页标题为品牌名', await title(cdp));
    check((await text(cdp, '#view-root h1')).includes('把零散的题'), '首页主标题正常');
    check((await cdp.eval("document.querySelectorAll('.bank-card, .home-bank-card').length")) >= 2, '首页显示两个题库入口');
    const state = await apiState();
    check(Object.keys(state.subjects).length === 2, '两个题库记录命名空间完整');
    for (const bank of banks) {
      const subject = state.subjects[bank.id];
      check(subject && Object.keys(subject.attempts).length === 0 && Object.keys(subject.notes).length === 0, `${bank.shortTitle}：起始无测试答题/笔记污染`);
      check(bank.questions.filter((q) => q.answer).length === (bank.id === heima.id ? 32 : 336), `${bank.shortTitle}：原题标答完整`, `${bank.questions.length} 题 / ${bank.questions.filter((q) => q.answer).length} 标答`);
    }
    const homeText = await text(cdp, '#view-root');
    check(homeText.includes('黑马言语') && homeText.includes('时政'), '首页提到现有两条学习线');
  });

  await step('题库总览、章节展开、直达题目', async () => {
    await go(cdp, '#/library');
    check((await text(cdp, '#view-root h1')) === '题库总览', '路由 #/library 正常');
    check((await cdp.eval("document.querySelectorAll('.chapter-card').length")) === 27, '全部 27 个章节卡片已渲染', String(await cdp.eval("document.querySelectorAll('.chapter-card').length")));
    check((await cdp.eval("document.querySelectorAll('.q-chip').length")) >= 20, '展开章节后题号网格可见');
    await cdp.click('[data-action="lib-toggle"][data-bank="heima-yanyu-500"][data-chapter="g01"]').catch(() => {});
    await go(cdp, '#/bank/heima-yanyu-500');
    check(await cdp.eval("!!document.getElementById('bank-heima-yanyu-500')"), '路由 #/bank/heima-yanyu-500 能定位题库');
    check(await cdp.eval("!!document.querySelector('#bank-heima-yanyu-500 .chapter-card.is-open')"), '指定题库路由会展开章节');
    await cdp.click('#bank-heima-yanyu-500 .q-chip[data-href*="g01-f01"]');
    await cdp.waitFor("document.getElementById('question-card')?.dataset.qid === 'g01-f01'");
    check((await cdp.eval("location.hash")).includes('/solve/heima-yanyu-500'), '点题号跳转做题路由');
    check((await text(cdp, '#question-card .q-stem')).includes('东晋郭璞'), '题目正文正确渲染');
    await cdp.screenshot(path.join(SHOTS, 'e2e-first-question.png'));
  });

  await step('单选题：选择、草稿刷新保留、提交判定、错题记录', async () => {
    await go(cdp, '#/solve/heima-yanyu-500?set=group:g01:warmup&q=g01-w01', "document.getElementById('question-card')?.dataset.qid === 'g01-w01'");
    check((await cdp.eval("document.querySelector('.desktop-action-row [data-action=submit]').disabled")), '未选择时提交按钮禁用');
    await option(cdp, 'A');
    check(await cdp.eval("document.querySelector('#question-card .option[data-key=A]').classList.contains('is-selected')"), '点击选项后高亮选中');
    check(!(await cdp.eval("document.querySelector('.desktop-action-row [data-action=submit]').disabled")), '选择后提交按钮可用');
    const draft = await cdp.eval("JSON.parse(localStorage.getItem('xingce-jingwei/drafts-v1/heima-yanyu-500') || '{}')");
    check(draft.schema === 'xingce-jingwei.drafts/v1' && draft.drafts?.['g01-w01']?.selected?.[0] === 'A', '未提交草稿写入 localStorage');
    await cdp.screenshot(path.join(SHOTS, 'e2e-selected.png'));
    await cdp.reload();
    await cdp.waitFor("document.getElementById('question-card')?.dataset.qid === 'g01-w01'");
    check(await cdp.eval("document.querySelector('#question-card .option[data-key=A]').classList.contains('is-selected')"), '刷新后未提交草稿自动恢复');
    check(!(await cdp.eval("!!document.querySelector('.feedback')")), '刷新后不把草稿误记为已提交');
    check(Object.keys((await apiState()).subjects['heima-yanyu-500'].attempts).length === 0, '草稿不写进正式学习记录');
    await submit(cdp);
    check(await cdp.eval("!!document.querySelector('.feedback.wrong')"), '选错 A 后显示错误反馈');
    check((await text(cdp, '.feedback.wrong')).includes('参考答案 D'), '反馈展示正确标答 D');
    check(await cdp.eval("document.querySelector('#question-card .option[data-key=D]').classList.contains('is-correct')"), '正确选项标绿');
    check(await cdp.eval("document.querySelector('#question-card .option[data-key=A]').classList.contains('is-wrong')"), '错选项标记为你的选择');
    const after = await waitDisk((s) => s.subjects['heima-yanyu-500'].attempts['g01-w01']?.length === 1, '首次答错落盘');
    const attempt = after.subjects['heima-yanyu-500'].attempts['g01-w01'][0];
    check(attempt.answer === 'A' && attempt.correct === false, '落盘作答 A 判错', js(attempt));
    const remainingDraft = await cdp.eval("JSON.parse(localStorage.getItem('xingce-jingwei/drafts-v1/heima-yanyu-500') || '{}')");
    check(!remainingDraft.drafts?.['g01-w01'], '提交后移除该题草稿');
    await cdp.screenshot(path.join(SHOTS, 'e2e-wrong-feedback.png'));
  });

  await step('收藏、笔记、标答更正与原记录保护', async () => {
    await cdp.click('.q-tool-btn[data-action="bookmark"]');
    await cdp.waitFor("document.querySelector('.q-tool-btn[data-action=bookmark]').classList.contains('is-active')");
    let state = await waitDisk((s) => Boolean(s.subjects['heima-yanyu-500'].bookmarks['g01-w01']), '收藏落盘');
    check(Boolean(state.subjects['heima-yanyu-500'].bookmarks['g01-w01']), '收藏立即落盘');
    await cdp.click('.q-tool-btn[data-action="note"]');
    await cdp.waitFor("!!document.getElementById('note-editor')");
    await cdp.fill('#note-editor', testNote);
    check((await cdp.eval("document.getElementById('note-count').textContent")).startsWith(String(testNote.length)), '笔记输入实时计数');
    await cdp.click('.modal-footer [data-modal-close]');
    await cdp.waitFor("!document.getElementById('note-editor')");
    state = await waitDisk((s) => s.subjects['heima-yanyu-500'].notes['g01-w01']?.text === testNote, '笔记关闭后自动落盘');
    check(state.subjects['heima-yanyu-500'].notes['g01-w01'].text === testNote, '笔记关闭自动保存');
    check(state.subjects['heima-yanyu-500'].attempts['g01-w01'].length === 1 && Boolean(state.subjects['heima-yanyu-500'].bookmarks['g01-w01']), '保存笔记不动作答与收藏');
    await cdp.click('.q-tool-btn[data-action="edit-ref"]');
    await cdp.waitFor("!!document.querySelector('.ref-option')");
    check(await cdp.eval("document.querySelector('.ref-option[data-ref-key=D]').classList.contains('is-selected')"), '标答窗口预选原题标答 D');
    check((await text(cdp, '.modal-desc')).includes('原题记录为 D'), '标答窗口说明当前来源');
    await cdp.click('.ref-option[data-ref-key="A"]');
    check((await text(cdp, '#ref-selected-hint')).includes('A'), '标答窗口可改选 A');
    await cdp.click('[data-action="ref-save"]');
    await cdp.waitFor("!document.querySelector('.ref-option')");
    state = await waitDisk((s) => s.subjects['heima-yanyu-500'].answerOverrides['g01-w01']?.value === 'A', '标答覆盖落盘');
    let subject = state.subjects['heima-yanyu-500'];
    check(subject.answerOverrides['g01-w01'].value === 'A' && subject.answerOverrides['g01-w01'].previous === 'D', '手动更正标答 D→A 及原值均保留');
    check(subject.attempts['g01-w01'].length === 1 && subject.attempts['g01-w01'][0].correct === false, '已经判定的历史作答保留当时的结论');
    check(subject.notes['g01-w01'].text === testNote && Boolean(subject.bookmarks['g01-w01']), '标答更正不清除笔记与收藏');
    check(subject.answerAudit.length === 1 && subject.answerAudit[0].from === 'D' && subject.answerAudit[0].to === 'A', '标答审计日志记录 D→A');
    check(await cdp.eval("document.querySelector('#question-card .option[data-key=A]').classList.contains('is-correct')"), '页面立即使用更正后的标答 A');
    await cdp.click('.q-tool-btn[data-action="edit-ref"]');
    await cdp.waitFor("!!document.querySelector('[data-action=ref-restore]')");
    check((await text(cdp, '[data-action="ref-restore"]')).includes('D'), '出现恢复原题标答按钮');
    await cdp.click('.ref-option[data-ref-key="D"]');
    await cdp.click('[data-action="ref-save"]');
    await cdp.waitFor("!document.querySelector('.ref-option')");
    state = await waitDisk((s) => !s.subjects['heima-yanyu-500'].answerOverrides['g01-w01'] && s.subjects['heima-yanyu-500'].answerAudit.length === 2, '恢复原题标答落盘');
    subject = state.subjects['heima-yanyu-500'];
    check(subject.attempts['g01-w01'].length === 1 && subject.notes['g01-w01'].text === testNote && Boolean(subject.bookmarks['g01-w01']), '恢复标答后作答、笔记、收藏全部仍在');
    check(await cdp.eval("document.querySelector('#question-card .option[data-key=D]').classList.contains('is-correct')"), '页面恢复使用原题标答 D');
  });

  await step('键盘作答：B 选择、Enter 提交、方向键切题', async () => {
    await cdp.click('.desktop-action-row [data-action="next"]');
    await cdp.waitFor("document.getElementById('question-card')?.dataset.qid === 'g01-w02'");
    await cdp.press('b');
    await cdp.waitFor("document.querySelector('#question-card .option[data-key=B]').classList.contains('is-selected')");
    check(true, '按 B 选中选项 B');
    await cdp.press('Enter');
    await cdp.waitFor("!!document.querySelector('.feedback.correct')");
    check((await text(cdp, '.feedback.correct')).includes('回答正确'), 'Enter 提交并判定正确');
    let state = await waitDisk((s) => s.subjects['heima-yanyu-500'].attempts['g01-w02']?.[0]?.correct === true, 'w02 正确落盘');
    check(state.subjects['heima-yanyu-500'].attempts['g01-w02'].length === 1, 'w02 作答写入磁盘');
    await cdp.press('ArrowRight');
    await cdp.waitFor("document.getElementById('question-card')?.dataset.qid === 'g01-w03'");
    check(true, '方向键 → 切到下一题');
    await cdp.press('ArrowLeft');
    await cdp.waitFor("document.getElementById('question-card')?.dataset.qid === 'g01-w02'");
    check(await cdp.eval("!!document.querySelector('.feedback.correct')"), '返回已作答题保留判定与解析');
  });

  await step('多选与待判定→补录标答自动判定', async () => {
    await go(cdp, '#/solve/shizheng-tiaoxian-2027?set=group:g04:formal&q=sz-ch4-f22', "document.getElementById('question-card')?.dataset.qid === 'sz-ch4-f22'");
    await option(cdp, 'B');
    await option(cdp, 'D');
    check(await cdp.eval("document.querySelectorAll('#question-card .option.is-selected').length === 2"), '多选题可同时选中 B、D');
    await submit(cdp);
    check(await cdp.eval("!!document.querySelector('.feedback.correct')"), '多选 BD 判对');
    await waitDisk((s) => s.subjects['shizheng-tiaoxian-2027'].attempts['sz-ch4-f22']?.[0]?.answer === 'BD', '多选落盘');
    await go(cdp, '#/solve/shizheng-tiaoxian-2027?set=group:g01:warmup&q=sz-ch1-w01', "document.getElementById('question-card')?.dataset.qid === 'sz-ch1-w01'");
    check(await cdp.eval("document.querySelector('#question-card .option[data-key=A]').classList.contains('is-multi')") === false, '时政热身题为单选');
    await option(cdp, 'A');
    await submit(cdp);
    check(await cdp.eval("!!document.querySelector('.feedback.pending')"), '无标答题提交后进入待判定');
    let state = await waitDisk((s) => s.subjects['shizheng-tiaoxian-2027'].attempts['sz-ch1-w01']?.[0]?.correct === null, '待判定落盘');
    check(state.subjects['shizheng-tiaoxian-2027'].attempts['sz-ch1-w01'][0].correct === null, '磁盘记录 correct = null');
    await cdp.click('.q-tool-btn[data-action="edit-ref"]');
    await cdp.waitFor("!!document.querySelector('.ref-option')");
    await cdp.click('.ref-option[data-ref-key="A"]');
    await cdp.click('[data-action="ref-save"]');
    await cdp.waitFor("!!document.querySelector('.feedback.correct')");
    state = await waitDisk((s) => s.subjects['shizheng-tiaoxian-2027'].answerOverrides['sz-ch1-w01']?.value === 'A', '补录标答落盘');
    check(state.subjects['shizheng-tiaoxian-2027'].attempts['sz-ch1-w01'][0].correct === true, '补录标答后旧的待判定作答自动重判为对');
    check(state.subjects['shizheng-tiaoxian-2027'].answerAudit[0].from === '' && state.subjects['shizheng-tiaoxian-2027'].answerAudit[0].to === 'A', '补录来源空值→A 留痕');
    await cdp.screenshot(path.join(SHOTS, 'e2e-pending-resolved.png'));
  });

  await step('完成整组、答题卡、重做本组与已订正', async () => {
    await go(cdp, '#/solve/heima-yanyu-500?set=group:g01:warmup', "document.getElementById('question-card')?.dataset.qid === 'g01-w01'");
    const answers = Object.fromEntries(heima.questions.filter((q) => q.id.startsWith('g01-w')).map((q) => [q.id, q.answer]));
    for (let i = 0; i < 10; i += 1) {
      const qid = await cdp.eval("document.getElementById('question-card').dataset.qid");
      if (!(await cdp.eval("!!document.querySelector('.feedback')"))) {
        await option(cdp, answers[qid]);
        await submit(cdp);
      }
      check(await cdp.eval("!!document.querySelector('.feedback.correct')"), `${qid} 重新作答正确`);
      if (i < 9) {
        await cdp.click('.desktop-action-row [data-action="next"]');
        await cdp.waitFor(`document.getElementById('question-card')?.dataset.qid === ${js(`g01-w${String(i + 2).padStart(2, '0')}`)}`);
      }
    }
    check((await text(cdp, '.desktop-action-row [data-action="finish"]')).includes('完成'), '最后一题提交后出现完成本组');
    await cdp.screenshot(path.join(SHOTS, 'e2e-last-question.png'));
    await cdp.click('.desktop-action-row [data-action="finish"]');
    await cdp.waitFor("!!document.querySelector('.complete-card')");
    check((await text(cdp, '.complete-title')).includes('拿下'), '全对完成语正确');
    check((await text(cdp, '.complete-stats')).includes('10'), '完成页统计本组 10 题');
    check(await cdp.eval("document.querySelectorAll('.complete-stat.good strong')[1].textContent === '10'"), '完成页答对数为 10');
    await cdp.screenshot(path.join(SHOTS, 'e2e-complete.png'));
    const state = await waitDisk((s) => s.subjects['heima-yanyu-500'].attempts['g01-w10']?.length === 1, '整组结果落盘');
    check(state.subjects['heima-yanyu-500'].attempts['g01-w01'].length === 2 && state.subjects['heima-yanyu-500'].attempts['g01-w01'][1].correct === true, 'w01 保留首次答错并新增这次答对');
    check((await cdp.eval("location.hash")).startsWith('#/bank/heima-yanyu-500'), '完成页地址回到题库定位');
    await cdp.click('[data-action="restart-set"]');
    await cdp.waitFor("document.getElementById('question-card')?.dataset.qid === 'g01-w01'");
    check(!(await cdp.eval("!!document.querySelector('.feedback')")), '重做本组重新开始且不沿用旧判定画面');
  });

  await step('复盘：错题列表、原题详情、已订正、笔记集合', async () => {
    await go(cdp, '#/solve/heima-yanyu-500?set=group:g01:warmup&q=g01-w03', "document.getElementById('question-card')?.dataset.qid === 'g01-w03'");
    await option(cdp, 'A');
    await submit(cdp);
    check(await cdp.eval("!!document.querySelector('.feedback.wrong')"), 'w03 再次答错，进入待回顾');
    await waitDisk((s) => s.subjects['heima-yanyu-500'].attempts['g01-w03']?.at(-1)?.correct === false, 'w03 错题落盘');
    await go(cdp, '#/review');
    check((await text(cdp, '#view-root h1')) === '复盘', '复盘路由正常');
    check(await cdp.eval("[...document.querySelectorAll('[data-action=review-detail]')].some(e => e.dataset.qid === 'g01-w03')"), '待回顾列表包含刚答错的 w03');
    check(await cdp.eval("!!document.querySelectorAll('.review-tab.is-active, [data-action=review-tab][aria-selected=true], [data-action=review-tab].is-active').length"), '待回顾标签处于激活状态');
    const w03Detail = await cdp.eval("[...document.querySelectorAll('[data-action=review-detail]')].some(e => e.dataset.qid === 'g01-w03')");
    check(w03Detail, '错题条目带 w03 且可打开详情');
    await cdp.click('[data-action="review-detail"][data-qid="g01-w03"]');
    await cdp.waitFor("!!document.getElementById('detail-modal-title')");
    check((await text(cdp, '.modal-body')).includes('参考答案：B') || (await text(cdp, '.detail-status')).includes('B'), '原题详情展示标答');
    await cdp.click('.modal-footer [data-modal-close]');
    await cdp.waitFor("!document.getElementById('detail-modal-title')");
    await go(cdp, '#/review?tab=corrected');
    check((await text(cdp, '.review-main, #view-root')).includes('w01') || await cdp.eval("[...document.querySelectorAll('[data-action=review-detail]')].some(e => e.dataset.qid === 'g01-w01')"), '已订正集合包含先错后对的 w01');
    await cdp.click('[data-action="review-detail"][data-qid="g01-w01"]');
    await cdp.waitFor("!!document.getElementById('detail-modal-title')");
    check((await text(cdp, '.modal-body')).includes(testNote), '原题详情展示已保存的笔记');
    await cdp.click('.modal-footer [data-modal-close]');
    await cdp.waitFor("!document.getElementById('detail-modal-title')");
    await go(cdp, '#/review?tab=noted');
    check((await text(cdp, '.review-main, #view-root')).includes('搭配'), '笔记集合显示含笔记的题目内容');
    check(await cdp.eval("[...document.querySelectorAll('[data-action=review-detail]')].some(e => e.dataset.qid === 'g01-w01')"), '笔记集合包含 w01');
    await cdp.eval("location.hash = '#/review?tab=bookmarked'");
    await cdp.waitFor("document.querySelector('#view-root h1')?.textContent === '复盘'");
    await pause(220);
    check(await cdp.eval("[...document.querySelectorAll('[data-action=review-detail]')].some(e => e.dataset.qid === 'g01-w01')"), '收藏集合包含 w01');
    await cdp.fill('#review-search-input', '搭配');
    await pause(380);
    check(await cdp.eval("document.querySelector('#view-root').textContent.includes('搭配')"), '复盘内筛选搜索正常响应');
    await cdp.screenshot(path.join(SHOTS, 'e2e-review.png'), { fullPage: true });
  });

  await step('全局搜索：关键词与笔记命中、跳转做题', async () => {
    await cdp.click('[data-action="open-search"]');
    await cdp.waitFor("!!document.getElementById('search-input')");
    await cdp.fill('#search-input', '昆仑');
    await pause(320);
    check((await text(cdp, '#search-results')).includes('东海') || (await text(cdp, '#search-results')).includes('昆仑'), '题干关键词命中结果');
    check(await cdp.eval("document.querySelectorAll('#search-results .search-result').length >= 1"), '至少一条搜索结果');
    await cdp.fill('#search-input', '易混点');
    await pause(320);
    check((await text(cdp, '#search-results')).includes(testNote) && (await text(cdp, '#search-results .search-result-note')).includes('易混点'), '自己写的笔记可被搜索命中并展示命中摘录');
    await cdp.fill('#search-input', '昆仑');
    await pause(300);
    await cdp.screenshot(path.join(SHOTS, 'e2e-search.png'));
    await cdp.click('#search-results .search-result');
    await cdp.waitFor("!!document.querySelector('.close-search, #search-input') === false || document.querySelector('#question-card')?.dataset.qid === 'g01-f01'");
    await pause(250);
    const qidAfterSearch = await cdp.eval("document.getElementById('question-card')?.dataset.qid || ''");
    check(qidAfterSearch === 'g01-f01', '点击搜索结果直接跳到 g01-f01', qidAfterSearch);
  });

  await step('学习数据看板', async () => {
    await go(cdp, '#/analytics');
    check((await text(cdp, '#view-root h1')) === '学习数据', '学习数据路由正常');
    const wide = await text(cdp, '#view-root');
    check(wide.includes('累计正确率') && wide.includes('已作答题目') && wide.includes('待回顾错题') && (await cdp.eval("document.querySelectorAll('.metric-card').length")) === 4, '核心指标区完整');
    check(await cdp.eval("document.querySelectorAll('.heat-cell, .heatmap-cell, .heat-box').length >= 28"), '学习热力图已渲染');
    check(await cdp.eval("document.querySelectorAll('.bar-row .progress-fill, .chapter-stat-row').length >= 2"), '题库进度条与分组统计已渲染');
    await cdp.screenshot(path.join(SHOTS, 'e2e-analytics.png'), { fullPage: true });
  });

  let exportedFile;
  await step('设置：主题、字号、字体、目标与导出备份', async () => {
    await go(cdp, '#/settings');
    check((await text(cdp, '#view-root h1')) === '数据与设置', '数据与设置路由正常');
    check(await cdp.eval("document.getElementById('save-state').textContent.includes('已保存')"), '顶栏保存状态为已保存');
    await cdp.click('[data-action="set-theme"][data-value="dark"]');
    await cdp.waitFor("document.documentElement.dataset.theme === 'dark'");
    await waitDisk((s) => s.settings.theme === 'dark', '夜间主题偏好落盘');
    check(true, '夜间主题立即生效并保存');
    await cdp.click('[data-action="set-font"][data-value="compact"]');
    await cdp.waitFor("document.documentElement.dataset.font === 'compact'");
    await cdp.click('[data-action="set-qfont"][data-value="sans"]');
    await cdp.waitFor("document.documentElement.dataset.qfont === 'sans'");
    let state = await waitDisk((s) => s.settings.fontScale === 'compact' && s.settings.questionFont === 'sans', '字号字体落盘');
    check(state.settings.fontScale === 'compact' && state.settings.questionFont === 'sans', '字号与题目字体立即生效并保存');
    await go(cdp, '#/solve/heima-yanyu-500?set=group:g01:warmup&q=g01-w01', "document.getElementById('question-card')?.dataset.qid === 'g01-w01'");
    const style = await cdp.eval("(() => { const s = getComputedStyle(document.querySelector('#question-card .q-stem')); return { size: s.fontSize, family: s.fontFamily }; })()");
    check(parseFloat(style.size) < 22, '紧凑字号实际作用于题干', js(style));
    check(!style.family.toLowerCase().includes('song') && !style.family.toLowerCase().includes('serif') || style.family.includes('YaHei') || style.family.toLowerCase().includes('sans-serif'), '黑体题目字体实际作用于题干', style.family);
    await cdp.screenshot(path.join(SHOTS, 'e2e-dark-solve.png'));
    await go(cdp, '#/settings');
    await cdp.click('[data-action="set-theme"][data-value="light"]');
    await cdp.click('[data-action="set-font"][data-value="comfortable"]');
    await cdp.click('[data-action="set-qfont"][data-value="serif"]');
    await waitDisk((s) => s.settings.theme === 'light' && s.settings.fontScale === 'comfortable' && s.settings.questionFont === 'serif', '外观偏好恢复落盘');
    check(true, '外观偏好修改/恢复落盘');
    const goalBefore = await cdp.eval("document.getElementById('goal-stepper-value').textContent");
    await cdp.click('[data-action="goal-step"][data-step="1"]');
    await pause(450);
    const goalAfter = await cdp.eval("document.getElementById('goal-stepper-value').textContent");
    check(Number(goalAfter) === Number(goalBefore) + 1, '每日目标 +1 生效', `${goalBefore} → ${goalAfter}`);
    await waitDisk((s) => s.settings.dailyGoal === Number(goalAfter), '目标落盘');
    await cdp.click('[data-action="goal-step"][data-step="-1"]');
    await pause(450);
    const goalRestored = await cdp.eval("document.getElementById('goal-stepper-value').textContent");
    check(goalRestored === goalBefore, '每日目标恢复原值');
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, eventsEnabled: true });
    await cdp.click('[data-action="export-backup"]');
    const dlEnd = Date.now() + 6000;
    let files = [];
    while (Date.now() < dlEnd) {
      files = (await fs.readdir(DOWNLOADS)).filter((f) => f.endsWith('.json'));
      if (files.length) break;
      await pause(120);
    }
    check(files.length === 1 && files[0].startsWith('行测经纬-学习备份-'), '导出按钮生成命名备份文件', files[0] || '无文件');
    exportedFile = JSON.parse(await fs.readFile(path.join(DOWNLOADS, files[0]), 'utf8'));
    check(exportedFile.app === 'xingce-jingwei' && exportedFile.schema === 'xingce-jingwei.backup/v1', '导出文件 schema 正确');
    check(Boolean(exportedFile.state?.subjects) && !exportedFile.state.banks && !exportedFile.banks, '备份仅含学习记录，不含题库正文');
    check(exportedFile.state.subjects['heima-yanyu-500'].notes['g01-w01'].text === testNote, '导出备份包含笔记');
    check(exportedFile.state.subjects['heima-yanyu-500'].bookmarks['g01-w01'] && exportedFile.state.subjects['heima-yanyu-500'].attempts['g01-w01'].length === 2, '导出备份包含作答历史和收藏');
    check((await cdp.eval("document.getElementById('save-state').textContent.includes('已保存')")), '设置变更后保存状态正常');
    await cdp.click('[data-action="set-theme"][data-value="auto"]');
    await waitDisk((s) => s.settings.theme === 'auto', '恢复跟随系统主题');
    check(true, '恢复默认跟随系统主题');
  });

  await step('导入合并：不覆盖现有记录，逐项合并新增内容', async () => {
    const before = await apiState();
    const imported = createEmptyState(banks, Date.now());
    recordAttempt(imported, shizheng, 'sz-ch1-f01', 'B', Date.now(), 1800);
    saveNote(imported, shizheng, 'sz-ch1-f01', '导入测试：马克思主义的人民立场。', Date.now());
    toggleBookmark(imported, shizheng.id, 'sz-ch1-f01', Date.now());
    const sameRecord = before.subjects['heima-yanyu-500'].attempts['g01-w02'][0];
    recordAttempt(imported, heima, 'g01-w02', sameRecord.answer, sameRecord.at, sameRecord.durationMs);
    const importPath = path.join(ROOT, 'tests', '.tmp-import-backup.json');
    await fs.writeFile(importPath, JSON.stringify(makeBackup(imported, Date.now()), null, 2), 'utf8');
    await cdp.click('[data-action="import-backup"]');
    await pause(150);
    await cdp.send('DOM.enable');
    const doc = await cdp.send('DOM.getDocument', { depth: 1 });
    const node = await cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#backup-file' });
    await cdp.send('DOM.setFileInputFiles', { nodeId: node.nodeId, files: [importPath] });
    await cdp.waitFor("!!document.getElementById('import-modal-title')");
    check((await text(cdp, '.import-summary')).includes('本机当前记录') && (await text(cdp, '.import-summary')).includes('备份中的记录'), '导入前展示双方摘要');
    await cdp.screenshot(path.join(SHOTS, 'e2e-import-preview.png'));
    await cdp.click('[data-action="confirm-import"]');
    await cdp.waitFor("!document.getElementById('import-modal-title')");
    const end = Date.now() + 8000;
    let state;
    while (Date.now() < end) {
      state = await apiState();
      if (state.subjects['shizheng-tiaoxian-2027'].attempts['sz-ch1-f01']?.length === 1) break;
      await pause(100);
    }
    const oldSubject = before.subjects['heima-yanyu-500'];
    const nowSubject = state.subjects['heima-yanyu-500'];
    check(nowSubject.attempts['g01-w01'].length === 2 && nowSubject.notes['g01-w01'].text === testNote && Boolean(nowSubject.bookmarks['g01-w01']), '导入合并后原有 w01 作答、笔记、收藏都保留');
    check(nowSubject.attempts['g01-w02'].length === before.subjects['heima-yanyu-500'].attempts['g01-w02'].length, '同一作答按时间/答案去重，不重复计数');
    const other = state.subjects['shizheng-tiaoxian-2027'];
    check(other.attempts['sz-ch1-f01']?.[0]?.correct === true && other.notes['sz-ch1-f01'].text.includes('人民立场') && Boolean(other.bookmarks['sz-ch1-f01']), '备份中新增的作答、笔记、收藏全部合并');
    check(other.attempts['sz-ch4-f22']?.length === 1 && other.answerOverrides['sz-ch1-w01']?.value === 'A', '当前独有的多选作答与标答补录未被导入覆盖');
    check(nowSubject.attempts['g01-w03']?.length === before.subjects['heima-yanyu-500'].attempts['g01-w03'].length && nowSubject.attempts['g01-w03'].at(-1).correct === false && Boolean(nowSubject.notes['g01-w01']), '本机独有的错题与笔记保持');
    await fs.rm(importPath, { force: true });
  });

  await step('手机端真实交互：作答、答题卡、底部操作栏', async () => {
    const mobile = await openPage(`${SITE}/#/solve/heima-yanyu-500?set=group:g01:formal&q=g01-f02`, { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 });
    try {
      await mobile.waitFor("document.getElementById('question-card')?.dataset.qid === 'g01-f02'");
      await pause(300);
      check((await mobile.eval("document.documentElement.scrollWidth <= window.innerWidth + 1")), '手机答题页无横向溢出');
      check(await mobile.eval("getComputedStyle(document.querySelector('.solver-mobile-bar')).display !== 'none' && document.querySelector('.solver-mobile-bar').getBoundingClientRect().width > 0"), '手机底部操作栏显示');
      await mobile.click('#question-card .option[data-key="B"]');
      await pause(80);
      check(!(await mobile.eval("document.querySelector('.solver-mobile-bar [data-action=submit]').disabled")), '手机点选 B 后底部提交按钮可用');
      await mobile.screenshot(path.join(SHOTS, 'e2e-mobile-selected.png'));
      const barVisible = await mobile.eval("(() => { const r = document.querySelector('.solver-mobile-bar').getBoundingClientRect(); const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return { bottom: Math.round(r.bottom), inner: window.innerHeight, hitInBar: Boolean(hit && hit.closest('.solver-mobile-bar')) }; })()");
      check(barVisible.bottom >= barVisible.inner - 2 && barVisible.bottom <= barVisible.inner + 1 && barVisible.hitInBar, '手机底栏真正固定在视口底部且可点击（非随页面滚动）', js(barVisible));
      await mobile.click('.solver-mobile-bar [data-action="open-sheet"]');
      await mobile.waitFor("!!document.querySelector('.sheet-modal, #sheet-modal-title')");
      await pause(260);
      check((await mobile.eval("document.querySelectorAll('.sheet-cell').length")) >= 22, '手机答题卡弹出且题号齐全');
      await mobile.screenshot(path.join(SHOTS, 'e2e-mobile-sheet.png'));
      await mobile.click('.modal-footer [data-modal-close], .modal-head [data-modal-close]');
      await pause(260);
      await mobile.click('.solver-mobile-bar [data-action="submit"]');
      await mobile.waitFor("!!document.querySelector('.feedback.correct')");
      check((await mobile.eval("document.querySelector('#question-card .option[data-key=B]').classList.contains('is-correct')")), '手机提交 B 判定正确并高亮');
      await mobile.eval("document.querySelector('#question-card .feedback').scrollIntoView({block:'center'})");
      await pause(220);
      await mobile.screenshot(path.join(SHOTS, 'e2e-mobile-submitted.png'));
      const barRect = await mobile.eval("(() => { const r = document.querySelector('.solver-mobile-bar').getBoundingClientRect(); return { bottom: Math.round(r.bottom), inner: window.innerHeight, top: Math.round(r.top) }; })()");
      check(barRect.bottom <= barRect.inner + 1, '手机底部操作栏固定于视口内', js(barRect));
    } finally {
      await closePage(mobile);
    }
  });

  await step('运行期健康检查', async () => {
    check(cdp.consoleErrors.length === 0, '全程无 console error / warning', cdp.consoleErrors.join(' | '));
    check(cdp.exceptions.length === 0, '全程无未捕获异常', cdp.exceptions.join(' | '));
    check(cdp.failedRequests.length === 0, '全程无失败网络请求', cdp.failedRequests.join(' | '));
  });

  const failed = results.filter((r) => !r.ok).length;
  const passed = results.length - failed;
  console.log(`\n验收完成：${passed} 项通过，${failed} 项失败。`);
  await fs.writeFile(path.join(ROOT, 'tests', 'last-report.json'), JSON.stringify({ at: new Date().toISOString(), site: SITE, passed, failed, results }, null, 2));
  if (failed) process.exitCode = 1;
} catch (error) {
  const failed = results.filter((r) => !r.ok).length;
  console.error(`\n✗ ${error.message}`);
  if (cdp) {
    console.error('浏览器错误：', JSON.stringify({ console: cdp.consoleErrors, exceptions: cdp.exceptions, failedRequests: cdp.failedRequests }));
    try {
      await cdp.screenshot(path.join(SHOTS, 'e2e-failure.png'), { fullPage: false });
      const page = await cdp.eval("({ href: location.href, title: document.title, h1: document.querySelector('#view-root h1')?.textContent || '', text: document.querySelector('#view-root').innerText.slice(0, 900) })");
      console.error('当前页面：', JSON.stringify(page, null, 2));
    } catch {}
  }
  await fs.writeFile(path.join(ROOT, 'tests', 'last-report.json'), JSON.stringify({ at: new Date().toISOString(), site: SITE, error: error.message, passed: results.filter((r) => r.ok).length, failed: Math.max(1, failed), results }, null, 2));
  process.exitCode = 1;
} finally {
  if (cdp) await closePage(cdp);
}

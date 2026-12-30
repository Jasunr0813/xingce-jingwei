/** 为 README 生成无测试痕迹的界面截图。需要本地工作台与带 9222 调试端口的测试用 Chrome。 */
import { openPage, closePage } from './cdp.mjs';
import path from 'node:path';
import fs from 'node:fs/promises';

const base = process.env.SITE_URL || 'http://127.0.0.1:8787/';
const out = path.resolve('docs/screenshots');
await fs.mkdir(out, { recursive: true });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function open(label, options) {
  const page = await openPage(base, options);
  await page.send('Storage.clearDataForOrigin', { origin: new URL(base).origin, storageTypes: 'all' });
  await page.navigate(base);
  await page.waitFor("document.querySelector('.site-header') && !document.querySelector('.boot-screen')", { timeout: 15000 });
  return page;
}

async function route(page, hash, ready) {
  await page.eval(`location.hash = ${JSON.stringify(hash)}`);
  await page.waitFor(ready, { timeout: 12000 });
  await pause(350);
}

async function select(page, key) {
  await page.eval(`document.querySelector('#question-card .option[data-key="${key}"]').click()`);
  await pause(220);
}

const desktop = await open('desktop', { width: 1440, height: 1000 });
try {
  await pause(300);
  await desktop.screenshot(path.join(out, 'home-desktop.png'));
  await route(desktop, '#/bank/heima-yanyu-500', "document.querySelectorAll('.q-chip').length >= 32");
  await desktop.screenshot(path.join(out, 'library-desktop.png'));
  await route(desktop, '#/solve/heima-yanyu-500?set=group:g01:warmup&q=g01-w01', "document.getElementById('question-card')?.dataset.qid === 'g01-w01'");
  await select(desktop, 'C');
  await desktop.screenshot(path.join(out, 'solve-desktop.png'));
  console.log('desktop errors:', desktop.errors(), 'failed:', desktop.failedRequests);
} finally {
  await closePage(desktop);
}

const tablet = await open('tablet', { width: 820, height: 1100 });
try {
  await pause(300);
  await tablet.screenshot(path.join(out, 'home-tablet.png'));
  await route(tablet, '#/solve/shizheng-tiaoxian-2027?set=group:g07:formal&q=sz-ch7-f01', "document.getElementById('question-card')?.dataset.qid === 'sz-ch7-f01'");
  await tablet.screenshot(path.join(out, 'solve-tablet.png'));
  console.log('tablet errors:', tablet.errors(), 'failed:', tablet.failedRequests);
} finally {
  await closePage(tablet);
}

const mobile = await open('mobile', { width: 390, height: 844, mobile: true, deviceScaleFactor: 2 });
try {
  await pause(300);
  await mobile.screenshot(path.join(out, 'home-mobile.png'));
  await route(mobile, '#/solve/heima-yanyu-500?set=group:g01:formal&q=g01-f02', "document.getElementById('question-card')?.dataset.qid === 'g01-f02'");
  await mobile.eval("window.scrollTo(0, 0)");
  await select(mobile, 'B');
  await mobile.screenshot(path.join(out, 'solve-mobile.png'));
  await mobile.click('.solver-mobile-bar [data-action="open-sheet"]');
  await mobile.waitFor("!!document.querySelector('#sheet-modal-title')", { timeout: 5000 });
  await pause(260);
  await mobile.screenshot(path.join(out, 'sheet-mobile.png'));
  console.log('mobile errors:', mobile.errors(), 'failed:', mobile.failedRequests);
} finally {
  await closePage(mobile);
}

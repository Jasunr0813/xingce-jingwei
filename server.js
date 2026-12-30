#!/usr/bin/env node
/**
 * 行测经纬 · 本地工作台服务
 * 只监听本机回环地址；页面从 assets/、data/ 读取站点内容，
 * 学习记录只通过 /api/state 读写「学习记录/当前进度.json」。
 * 不依赖第三方包，Node 18+ 即可运行。
 */
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createReadStream } from 'node:fs';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { APP_ID, createEmptyState, mergeStates, normalizeState, prepareBanks } from './assets/js/domain.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const STATE_DIR = path.join(ROOT, '学习记录');
const STATE_FILE = path.join(STATE_DIR, '当前进度.json');
const BACKUP_DIR = path.join(ROOT, 'backups');
const LAST_GOOD = path.join(BACKUP_DIR, 'last-good.json');
const HISTORY_DIR = path.join(BACKUP_DIR, '历史快照');
const LIBRARY_FILE = path.join(ROOT, 'data', 'library.json');
const args = process.argv.slice(2);
const argValue = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const HOST = argValue('--host', '127.0.0.1');
const PORT = Number(argValue('--port', process.env.PORT || 8787));
const OPEN = args.includes('--open');
const MAX_BODY = 12 * 1024 * 1024;
const SNAPSHOT_GAP = 10 * 60 * 1000;
const KEEP_SNAPSHOTS = 80;
const APP_VERSION = '1.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
};

function log(...parts) {
  console.log(`[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}]`, ...parts);
}

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function readJson(file, label) {
  let text;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label}不是合法的 JSON：${error.message}`);
  }
}

async function loadBanks() {
  const library = await readJson(LIBRARY_FILE, '题库目录');
  if (!library || !Array.isArray(library.banks)) throw new Error('data/library.json 缺少 banks 列表');
  const rawBanks = [];
  for (const entry of library.banks) {
    const file = path.resolve(ROOT, entry.file);
    if (!file.startsWith(path.join(ROOT, 'data', 'banks') + path.sep)) throw new Error(`题库路径越界：${entry.file}`);
    const bank = await readJson(file, `题库 ${entry.id}`);
    if (!bank) throw new Error(`找不到题库文件：${entry.file}`);
    rawBanks.push({ ...bank, id: bank.id || entry.id });
  }
  return { library, banks: prepareBanks(rawBanks) };
}

async function loadInitialState(banks, library) {
  const now = Date.now();
  try {
    const current = await readJson(STATE_FILE, '学习记录');
    if (current) return normalizeState(current, banks, now);
  } catch (error) {
    log('当前进度读取失败，将尝试恢复：', error.message);
  }
  for (const candidate of [LAST_GOOD]) {
    try {
      const backup = await readJson(candidate, '上一份记录');
      if (backup) {
        const state = normalizeState(backup.state || backup, banks, now);
        log('已从 backups/last-good.json 恢复上一份有效记录');
        return state;
      }
    } catch (error) {
      log('备份也不可用：', error.message);
    }
  }
  const empty = createEmptyState(banks, now);
  if (library.defaults && Number.isFinite(library.defaults.dailyGoal)) empty.settings.dailyGoal = library.defaults.dailyGoal;
  log('未找到现有学习记录，以空白记录开始（首次作答后才会写入）');
  return empty;
}

async function exists(file) {
  try {
    await fs.access(file);
    return true;
  } catch {
    return false;
  }
}

async function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await fs.writeFile(tmp, text, 'utf8');
  try {
    await fs.rename(tmp, file);
  } catch (error) {
    if (!['EPERM', 'EEXIST', 'EACCES'].includes(error.code)) {
      await fs.unlink(tmp).catch(() => {});
      throw error;
    }
    await fs.copyFile(tmp, file);
    await fs.unlink(tmp);
  }
}

function stamp(ts) {
  const d = new Date(ts);
  const p = (n, w = 2) => String(n).padStart(w, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${p(d.getMilliseconds(), 3)}`;
}

async function preserveBackups(previousText, now) {
  try {
    await fs.mkdir(BACKUP_DIR, { recursive: true });
    if (previousText) await atomicWrite(LAST_GOOD, previousText);
    await fs.mkdir(HISTORY_DIR, { recursive: true });
    const names = (await fs.readdir(HISTORY_DIR)).filter((n) => /^progress-\d{8}-\d{6}-\d{3}\.json$/.test(n)).sort();
    const newest = names[names.length - 1];
    let lastTs = 0;
    if (newest) {
      const m = newest.match(/progress-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{3})/);
      if (m) lastTs = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6], +m[7]).getTime();
    }
    if (previousText && now - lastTs >= SNAPSHOT_GAP) {
      await fs.writeFile(path.join(HISTORY_DIR, `progress-${stamp(now)}.json`), previousText, 'utf8');
      names.push(`progress-${stamp(now)}.json`);
    }
    for (const old of names.slice(0, Math.max(0, names.length - KEEP_SNAPSHOTS))) {
      await fs.unlink(path.join(HISTORY_DIR, old)).catch(() => {});
    }
  } catch (error) {
    // 备份失败不阻断本次保存，但必须留下明确日志。
    log('警告：生成历史备份失败：', error.message);
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(fail('提交的记录超过 12 MB 上限', 413));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function hostnameOf(hostHeader = '') {
  if (hostHeader.startsWith('[')) return hostHeader.slice(1, hostHeader.indexOf(']')).toLowerCase();
  return hostHeader.split(':')[0].toLowerCase();
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '0.0.0.0';
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return u.host === req.headers.host && isLoopbackHost(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

async function main() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) throw new Error('端口号无效');
  const { library, banks } = await loadBanks();
  await fs.mkdir(STATE_DIR, { recursive: true });
  await fs.mkdir(BACKUP_DIR, { recursive: true });
  let current = await loadInitialState(banks, library);
  let queue = Promise.resolve();

  async function saveState(raw) {
    const now = Date.now();
    const incoming = normalizeState(raw, banks, now);
    const task = queue.then(async () => {
      let previousText = null;
      try {
        previousText = await fs.readFile(STATE_FILE, 'utf8');
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      let next = incoming;
      // 两个标签页并发时：以磁盘上的较新版本为底，合并本次提交，避免覆盖另一边的作答。
      if (incoming.revision !== current.revision) {
        next = mergeStates(current, incoming, banks, now);
      }
      next.revision = Math.max(current.revision, incoming.revision) + 1;
      next.createdAt = current.createdAt || incoming.createdAt || now;
      next.savedAt = now;
      next.updatedAt = Math.max(now, next.updatedAt || 0);
      const text = JSON.stringify(next, null, 2) + '\n';
      await preserveBackups(previousText, now);
      await atomicWrite(STATE_FILE, text);
      current = next;
      return { ok: true, revision: next.revision, savedAt: next.savedAt };
    });
    queue = task.catch(() => {});
    return task;
  }

  function publicFile(pathname) {
    if (pathname === '/' || pathname === '/index.html') return 'index.html';
    if (pathname === '/manifest.webmanifest' || pathname === '/sw.js') return pathname.slice(1);
    if (pathname === '/data/library.json') return 'data/library.json';
    if (/^\/data\/banks\/[A-Za-z0-9][A-Za-z0-9._-]*\.json$/.test(pathname)) return pathname.slice(1);
    if (pathname.startsWith('/assets/')) {
      let decoded;
      try {
        decoded = decodeURIComponent(pathname);
      } catch {
        return null;
      }
      if (decoded.includes('\0') || decoded.includes('\\')) return null;
      const segments = decoded.split('/');
      if (segments.some((seg) => seg === '..' || seg === '.')) return null;
      const rel = decoded.replace(/^\/+/, '');
      if (!/^assets\/(css|js|img|fonts)\//.test(rel)) return null;
      const full = path.resolve(ROOT, rel);
      if (!full.startsWith(path.join(ROOT, 'assets') + path.sep)) return null;
      return rel;
    }
    return null;
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      return sendJson(res, 400, { ok: false, error: '请求地址无效' });
    }
    const pathname = url.pathname;

    try {
      if (pathname === '/api/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: '仅支持 GET' });
        return sendJson(res, 200, {
          ok: true,
          app: APP_ID,
          version: APP_VERSION,
          storage: 'disk',
          revision: current.revision,
          banks: banks.length,
          questions: banks.reduce((n, b) => n + b.questions.length, 0),
        });
      }
      if (pathname === '/api/state') {
        if (req.method === 'GET' || req.method === 'HEAD') return sendJson(res, 200, { ok: true, state: current });
        if (req.method !== 'PUT') return sendJson(res, 405, { ok: false, error: '仅支持 GET 或 PUT' });
        if (!sameOrigin(req)) return sendJson(res, 403, { ok: false, error: '只接受本工作台页面的保存请求' });
        const type = String(req.headers['content-type'] || '').toLowerCase();
        if (!type.startsWith('application/json')) return sendJson(res, 415, { ok: false, error: '请使用 application/json 提交' });
        const raw = await readBody(req);
        let body;
        try {
          body = JSON.parse(raw);
        } catch {
          return sendJson(res, 400, { ok: false, error: '提交内容不是合法的 JSON' });
        }
        const result = await saveState(body && body.state !== undefined ? body.state : body);
        log(`已保存 · 修订 ${result.revision} · 作答 ${Object.values(current.subjects).reduce((n, s) => n + Object.keys(s.attempts).length, 0)} 题`);
        return sendJson(res, 200, result);
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: '不支持该请求方法' });
      }
      const rel = publicFile(pathname);
      if (!rel) return sendJson(res, 404, { ok: false, error: '页面不存在' });
      let file;
      try {
        file = path.resolve(ROOT, rel);
      } catch {
        return sendJson(res, 404, { ok: false, error: '页面不存在' });
      }
      if (!file.startsWith(ROOT + path.sep)) return sendJson(res, 404, { ok: false, error: '页面不存在' });
      let stat;
      try {
        stat = await fs.stat(file);
      } catch {
        return sendJson(res, 404, { ok: false, error: '页面不存在' });
      }
      if (!stat.isFile()) return sendJson(res, 404, { ok: false, error: '页面不存在' });
      const ext = path.extname(file).toLowerCase();
      const isAsset = rel.startsWith('assets/');
      const immutable = isAsset && !rel.endsWith('.js') && !rel.endsWith('.css');
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': stat.size,
        'Cache-Control': immutable ? 'public, max-age=604800' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
      });
      if (req.method === 'HEAD') return res.end();
      createReadStream(file).on('error', (error) => {
        log('静态文件读取失败：', error.message);
        res.destroy();
      }).pipe(res);
    } catch (error) {
      const status = error.status || 500;
      log('请求失败：', error.message);
      if (!res.headersSent) sendJson(res, status, { ok: false, error: status === 500 ? '服务器内部错误：' + error.message : error.message });
      else res.end();
    }
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`端口 ${PORT} 已被占用。行测经纬可能已经启动，请直接打开 http://127.0.0.1:${PORT}/ ；或使用 --port 指定其他端口。`);
    } else {
      console.error('启动失败：', error.message);
    }
    process.exitCode = 1;
  });

  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
    server.listen(PORT, HOST);
  }).catch(() => {
    process.exit(1);
  });

  const shownHost = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST;
  const address = `http://${shownHost}:${PORT}/`;
  log('行测经纬已启动：', address);
  log(`已载入 ${banks.length} 个题库、${banks.reduce((n, b) => n + b.questions.length, 0)} 道题；记录文件：学习记录/当前进度.json`);
  log('关闭此窗口或按 Ctrl+C 即可停止。');
  if (OPEN && HOST !== '0.0.0.0' && HOST !== '::') {
    const command = process.platform === 'win32' ? 'cmd' : process.platform === 'darwin' ? 'open' : 'xdg-open';
    const cmdArgs = process.platform === 'win32' ? ['/c', 'start', '', address] : [address];
    try {
      spawn(command, cmdArgs, { stdio: 'ignore', detached: true, windowsHide: true }).unref();
    } catch {
      log('未能自动打开浏览器，请手动访问：', address);
    }
  }

  const shutdown = () => {
    log('正在停止服务，等待保存完成…');
    server.close(() => {
      queue.finally(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error) => {
  console.error('行测经纬启动失败：', error.message);
  process.exit(1);
});

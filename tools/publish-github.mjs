#!/usr/bin/env node
/**
 * 行测经纬 · 将网站快照发布到 GitHub（Git Data API，无需本机 git）
 *
 * 用法：
 *   gh auth login                 # 首次，浏览器授权；令牌仅由 gh 管理
 *   node tools/publish-github.mjs --dry-run
 *   node tools/publish-github.mjs
 *
 * 可用环境变量：GITHUB_REPOSITORY=owner/repo、GH_CLI=gh 可执行文件路径。
 * 发布采用明确白名单，永远不读取 学习记录、backups、archive 或测试产物。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [owner, repo] = (process.env.GITHUB_REPOSITORY || 'Jasunr0813/xingce-jingwei').split('/');
const apiBase = `https://api.github.com/repos/${owner}/${repo}`;
const dryRun = process.argv.includes('--dry-run');
const gh = process.env.GH_CLI || 'gh';
const branch = 'main';

const TOP_LEVEL = [
  'index.html', 'manifest.webmanifest', 'sw.js', 'server.js', 'package.json',
  '.gitignore', '.gitattributes', 'README.md', '启动行测经纬.cmd',
];
const DIRECTORY_WHITELIST = {
  assets: /\.(?:css|js|svg|png|ico|woff2?|json)$/i,
  data: /\.json$/i,
  scripts: /\.(?:py|mjs|js)$/i,
  docs: /\.(?:md|png|jpe?g|webp)$/i,
};
const INDIVIDUAL_FILES = [
  'tools/migrate-legacy.mjs', 'tools/publish-github.mjs', 'tools/check-launcher.mjs',
  'tests/cdp.mjs', 'tests/e2e.mjs', 'tests/capture.mjs',
  'tests/fixtures/initial-record.json',
];

async function walk(relativeDir, pattern) {
  const out = [];
  async function visit(dir) {
    for (const entry of await fs.readdir(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) await visit(rel);
      else if (entry.isFile() && pattern.test(entry.name)) out.push(rel);
    }
  }
  await visit(relativeDir);
  return out;
}

async function collectFiles() {
  const files = [...TOP_LEVEL, ...INDIVIDUAL_FILES];
  for (const [dir, pattern] of Object.entries(DIRECTORY_WHITELIST)) files.push(...await walk(dir, pattern));
  return [...new Set(files)].sort();
}

async function readToken() {
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN;
  return execFileSync(gh, ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8' }).trim();
}

async function main() {
  const files = await collectFiles();
  const missing = [];
  const contents = [];
  for (const rel of files) {
    try {
      const buffer = await fs.readFile(path.join(ROOT, rel));
      contents.push({ rel, buffer });
    } catch (error) {
      if (error.code === 'ENOENT' && TOP_LEVEL.includes(rel) === false && INDIVIDUAL_FILES.includes(rel) === false && rel.startsWith('docs/') === false) {
        missing.push(rel);
      } else {
        throw error;
      }
    }
  }
  if (missing.length) throw new Error(`白名单文件缺失：${missing.join(', ')}`);
  // Windows cmd.exe 对 UTF-8 批处理的 LF-only 文件会错误切行；发布前直接拦住。
  const launcher = contents.find((item) => item.rel === '启动行测经纬.cmd');
  if (launcher) {
    const raw = launcher.buffer;
    const crlf = (raw.toString('latin1').match(/\r\n/g) || []).length;
    const lf = (raw.toString('latin1').match(/\n/g) || []).length;
    if (!crlf || crlf !== lf || (raw[0] === 0xEF && raw[1] === 0xBB && raw[2] === 0xBF)) {
      throw new Error('启动行测经纬.cmd 必须使用 UTF-8（无 BOM）且全部为 CRLF；请先运行 node tools/check-launcher.mjs --fix。');
    }
  }
  const totalBytes = contents.reduce((sum, item) => sum + item.buffer.length, 0);
  console.log(`发布目标：${owner}/${repo} @ ${branch}`);
  console.log(`白名单 ${contents.length} 个文件，${(totalBytes / 1024 / 1024).toFixed(2)} MB（不含私人记录）`);
  if (dryRun) {
    for (const item of contents) console.log(`  ${item.rel}`);
    return;
  }

  const token = await readToken();
  if (!token) throw new Error('未取得 GitHub 令牌，请先 gh auth login');
  async function api(url, options = {}) {
    const response = await fetch(url.startsWith('http') ? url : `${apiBase}${url}`, {
      ...options,
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'xingce-jingwei-publisher',
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!response.ok) throw new Error(`GitHub API ${response.status} ${options.method || 'GET'} ${url}: ${data?.message || text}`);
    return data;
  }

  console.log('读取分支现状…');
  let headSha = null;
  try {
    const ref = await api(`/git/ref/heads/${branch}`);
    headSha = ref.object.sha;
  } catch (error) {
    if (!/Git Reference is not found|Not Found|Git Repository is empty/.test(error.message)) throw error;
    console.log('仓库为空，将创建首个提交。');
  }

  const tree = [];
  let index = 0;
  for (const item of contents) {
    index += 1;
    const blob = await api('/git/blobs', {
      method: 'POST',
      body: JSON.stringify({ content: item.buffer.toString('base64'), encoding: 'base64' }),
    });
    tree.push({ path: item.rel, mode: '100644', type: 'blob', sha: blob.sha });
    console.log(`  [${index}/${contents.length}] ${item.rel}`);
  }

  const newTree = await api('/git/trees', {
    method: 'POST',
    body: JSON.stringify({ tree }),
  });
  const message = headSha
    ? '更新行测经纬网站与公开文档'
    : '发布行测经纬 v1.0.0\n\n单文件夹自包含的行测练习工作台：黑马言语与时政一条线。';
  const commit = await api('/git/commits', {
    method: 'POST',
    body: JSON.stringify({ message, tree: newTree.sha, parents: headSha ? [headSha] : [] }),
  });
  if (headSha) {
    await api(`/git/refs/heads/${branch}`, {
      method: 'PATCH',
      body: JSON.stringify({ sha: commit.sha, force: false }),
    });
  } else {
    await api('/git/refs', {
      method: 'POST',
      body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commit.sha }),
    });
  }
  console.log(`已发布提交 ${commit.sha}`);
  console.log(`https://github.com/${owner}/${repo}/commit/${commit.sha}`);
}

main().catch((error) => {
  console.error(`发布失败：${error.message}`);
  process.exitCode = 1;
});

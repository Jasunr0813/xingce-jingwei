#!/usr/bin/env node
/**
 * 检查 Windows 启动脚本的字节级约束；--fix 只规范换行与 BOM，不改文案或项目数据。
 * 背景：cmd.exe 解析 UTF-8 的 LF-only 批处理时会截断中文命令；CRLF 实测可正常启动。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = path.join(root, '启动行测经纬.cmd');

async function main() {
  const before = await fs.readFile(target);
  const bom = before[0] === 0xEF && before[1] === 0xBB && before[2] === 0xBF;
  let text = before.toString('utf8').replace(/^\uFEFF/, '');
  if (!text.includes('\n')) throw new Error('启动脚本为空或不是文本文件');
  const normalized = Buffer.from(text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n/g, '\r\n'), 'utf8');
  const same = Buffer.compare(before, normalized) === 0;
  if (process.argv.includes('--fix') && !same) {
    await fs.writeFile(target, normalized);
    console.log('已规范启动脚本为 UTF-8 无 BOM、CRLF。');
    return;
  }
  if (!same) throw new Error('启动脚本换行或 BOM 不规范；运行 node tools/check-launcher.mjs --fix 后再发布。');
  console.log('启动脚本字节检查通过：UTF-8 无 BOM，全部 CRLF。');
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });

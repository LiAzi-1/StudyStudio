'use strict';
/**
 * 修复教材页文件与全文里的幽灵文字层（本地处理，不调用 AI）。
 *
 * 旧版本解析可能在扫描页正文里夹带同一高频乱码字（如「睏」），
 * 主进程保存页文件时已会剔除，但存量页文件仍带；这里一次性原地修复，
 * 只删乱码字，不改其它正文。运行前请自行备份（见 data/backups）。
 *
 * 用法：node scripts/repair-textbook-ghost-text.js <subjectId> [dataRoot]
 */

const fs = require('fs');
const path = require('path');
const { repairGhostText } = require('../src/main/textRepair.js');

const subjectId = String(process.argv[2] || '').trim();
const dataRoot = String(process.argv[3] || 'D:/StudyStudio/data').trim();
if (!subjectId) {
  console.error('用法：node scripts/repair-textbook-ghost-text.js <subjectId> [dataRoot]');
  process.exit(1);
}

const dir = path.join(dataRoot, 'subjects', subjectId, '教材');
if (!fs.existsSync(dir)) {
  console.error(`教材目录不存在：${dir}`);
  process.exit(1);
}

function writeAtomic(target, text) {
  const tmp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, target);
}

let pages = 0;
let changedPages = 0;
let removedChars = 0;
const samples = [];
for (const name of fs.readdirSync(dir)) {
  if (!/^页-\d+\.md$/.test(name)) continue;
  pages += 1;
  const file = path.join(dir, name);
  const before = fs.readFileSync(file, 'utf8');
  const result = repairGhostText(before);
  if (!result.repaired || !result.removed) continue;
  changedPages += 1;
  removedChars += result.removed;
  if (samples.length < 5) samples.push({ page: name, ghost: result.ghostChar, removed: result.removed });
  writeAtomic(file, result.text);
}

const fullPath = path.join(dir, '教材全文.md');
let full = { repaired: false, removed: 0, before: 0, after: 0 };
if (fs.existsSync(fullPath)) {
  const before = fs.readFileSync(fullPath, 'utf8');
  const result = repairGhostText(before);
  if (result.repaired && result.removed) writeAtomic(fullPath, result.text);
  full = { repaired: result.repaired, removed: result.removed, before: before.length, after: result.text.length };
}

console.log(JSON.stringify({
  subjectId,
  dir,
  pages,
  changedPages,
  removedChars,
  samples,
  fullText: full,
}, null, 2));
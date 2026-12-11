'use strict';
/**
 * 用本地 MinerU 按页范围重解析教材，只补「图号 + 精确裁图」，不覆盖正文。
 *
 * 为什么需要它：多模态 API 给的 bbox 不稳定（只框到箭头/局部），
 * MinerU 的版面模型会直接输出裁好的 images/ 与 content_list.json 的图注，
 * 图号从图注提取，质量接近电力系统分析那本。
 *
 * 用法：
 *   set ELECTRON_RUN_AS_NODE=  (清除)
 *   electron scripts/mineru-chapter-figures.js --subject-id=subj_x --pdf=D:/x.pdf --start=215 --end=268
 *
 * 只写入规范图号（图 6-1 这类）的页；识别成 p<页码> 的页跳过，保留已有 AI 裁图。
 */

const { app } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

function arg(name, fallback = '') {
  const prefix = `--${name}=`;
  const hit = process.argv.find((item) => item.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

const subjectId = arg('subject-id');
const pdf = arg('pdf');
const startPage = Number(arg('start', '1')) || 1;
const endPage = Number(arg('end', '0')) || 0;
const dataRoot = arg('data-root', 'D:/StudyStudio/data');
// 只解析、不写库：图号与作者标注仍以 AI 索引为准，后续用 mineru-refine 按版面校正 bbox
const noSave = arg('no-save', '0') === '1';

if (!subjectId || !pdf) {
  console.error('缺少 --subject-id 或 --pdf');
  process.exit(1);
}

app.setPath('userData', dataRoot);

function findContentLists(dir, depth = 0, out = []) {
  if (depth > 3 || !fs.existsSync(dir)) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && /^content_list.*\.json$/i.test(entry.name)) out.push(full);
    else if (entry.isDirectory()) findContentLists(full, depth + 1, out);
  }
  return out;
}

function extractCaption(list, index) {
  const block = list[index];
  const direct = [
    ...(Array.isArray(block?.img_caption) ? block.img_caption : []),
    ...(Array.isArray(block?.table_caption) ? block.table_caption : []),
  ].map((text) => String(text || '').trim()).filter(Boolean);
  if (direct.length) return direct.join('；');
  for (let offset = 1; offset <= 2 && index + offset < list.length; offset += 1) {
    const text = String(list[index + offset]?.text || '').trim();
    if (text && text.length <= 80 && /^(图|表)\s*[\d一二三四五六七八九十]+\s*[-.．—–]/.test(text)) return text;
  }
  return '';
}

async function main() {
  const runtimeEnv = require('../src/main/runtimeEnv.js');
  const mineruServer = require('../src/main/mineruServer.js');
  const textbookFigures = require('../src/main/textbookFigures.js');

  const env = await runtimeEnv.detectMineru();
  if (!env.ready) throw new Error(env.message || 'MinerU 未就绪');
  const ready = await mineruServer.ensureRunning({
    onProgress: (progress) => console.log('[server]', progress?.stage || '', progress?.detail || ''),
  });
  if (!ready.ok) throw new Error(ready.error || 'MinerU 服务启动失败');

  const workDir = env.paths.workDir;
  fs.mkdirSync(workDir, { recursive: true });
  const safePdf = path.join(workDir, `textbook-${subjectId.slice(0, 8)}.pdf`);
  if (!fs.existsSync(safePdf) || fs.statSync(safePdf).size !== fs.statSync(pdf).size) {
    fs.copyFileSync(pdf, safePdf);
  }

  const outDir = path.join(workDir, `out-chapter-${Date.now()}`);
  const script = runtimeEnv.extractScriptPath();
  const args = [
    script,
    safePdf,
    '--out-dir', outDir,
    '--tier', 'basic',
    '--wait', '3600',
    '--batch-size', '10',
    '--start-page', String(startPage),
    '--end-page', endPage ? String(endPage) : '0',
  ];
  console.log('[mineru]', env.paths.python, args.slice(1).join(' '));
  const child = spawn(env.paths.python, args, {
    env: runtimeEnv.parsingEnv({ tier: 'basic' }),
    windowsHide: true,
  });
  child.stdout.on('data', (chunk) => {
    const text = chunk.toString();
    process.stdout.write(text.length > 4000 ? text.slice(-4000) : text);
  });
  child.stderr.on('data', (chunk) => {
    const text = chunk.toString();
    process.stderr.write(text.length > 2000 ? text.slice(-2000) : text);
  });
  await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`MinerU 退出码 ${code}`))));
  });

  const contentListFiles = findContentLists(outDir);
  if (!contentListFiles.length) throw new Error('没有找到 content_list*.json');
  const list = contentListFiles.flatMap((file) => JSON.parse(fs.readFileSync(file, 'utf8')));
  const imagesDir = path.join(path.dirname(contentListFiles[0]), 'images');
  console.log('[mineru] content_list:', contentListFiles.length, 'files, blocks:', list.length, 'imagesDir:', imagesDir);

  const byPage = new Map();
  for (let index = 0; index < list.length; index += 1) {
    const block = list[index];
    if (String(block?.type) !== 'image' || !block?.img_path) continue;
    const page = Number(block.page_idx) + 1;
    if (!Number.isFinite(page) || page <= 0) continue;
    if (page < startPage || (endPage && page > endPage)) continue;
    const relative = String(block.img_path).split('/').filter((part) => part && part !== '.' && part !== '..' && part !== 'images');
    const absPath = relative.length ? path.join(imagesDir, ...relative) : '';
    if (!absPath || !fs.existsSync(absPath)) continue;
    const caption = extractCaption(list, index);
    const no = textbookFigures.normalizeFigureNo(caption) || `p${page}`;
    if (!byPage.has(page)) byPage.set(page, []);
    byPage.get(page).push({
      no,
      caption: caption || `教材插图（第 ${page} 页）`,
      absPath,
      bbox: Array.isArray(block?.bbox) ? block.bbox.map((value) => Math.round(Number(value))) : null,
    });
  }

  let savedPages = 0;
  let savedFigures = 0;
  const skipped = [];
  for (const [page, figures] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    if (!figures.some((figure) => /^\d+\s*[-－—.．]\s*\d+$/.test(String(figure.no)))) {
      skipped.push({ page, figures: figures.map((figure) => figure.no) });
      continue;
    }
    if (noSave) {
      console.log('[plan] page', page, 'figures', figures.map((figure) => figure.no).join(','));
      continue;
    }
    const result = textbookFigures.saveFigureFiles({
      subjectId, page, figures, fileName: 'textbook.pdf',
    });
    savedPages += 1;
    savedFigures += result.saved || 0;
    console.log('[save] page', page, 'figures', figures.map((figure) => figure.no).join(','));
  }

  console.log(JSON.stringify({
    outDir,
    pagesWithFigures: byPage.size,
    savedPages,
    savedFigures,
    skipped,
    noSave,
  }, null, 2));
}

app.whenReady()
  .then(main)
  .catch((error) => {
    console.error(JSON.stringify({ error: error?.message || String(error) }, null, 2));
    process.exitCode = 1;
  })
  .finally(() => {
    setTimeout(() => app.quit(), 300);
  });
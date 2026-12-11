'use strict';
/**
 * 教材截图审计：逐本核对「正文图号 ↔ 插图索引 ↔ 裁图文件 ↔ 页图 ↔ 章节页码」。
 *
 * 用法（better-sqlite3 需 Electron ABI）：
 *   ELECTRON_RUN_AS_NODE=1 electron scripts/audit-textbook-figures.js [dbPath] [dataRoot]
 *
 * 只读：不写库、不写教材目录、不改索引。
 */

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const dbPath = process.argv[2] || 'D:/StudyStudio/data/openexam.db';
const dataRoot = process.argv[3] || path.dirname(dbPath);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function normalizeNo(value) {
  const match = String(value || '').trim().match(/^(\d{1,3})\s*[-－—.．]\s*(\d{1,3})$/);
  return match ? `${Number(match[1])}-${Number(match[2])}` : '';
}

function textRefs(text) {
  const set = new Set();
  for (const match of String(text || '').matchAll(/图\s*(\d{1,3})\s*[-－—.．]\s*(\d{1,3})/g)) {
    set.add(`${Number(match[1])}-${Number(match[2])}`);
  }
  return set;
}

function readTextbookText(dir) {
  const full = path.join(dir, '教材全文.md');
  if (fs.existsSync(full)) return fs.readFileSync(full, 'utf8');
  const pages = fs.readdirSync(dir)
    .filter((name) => /^页-\d+\.md$/.test(name))
    .sort();
  return pages.map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('\n');
}

function chapterOfPage(chapters, page) {
  const no = Number(page) || 0;
  if (!no) return null;
  return chapters.find((chapter) => (
    Number(chapter.fromPage) && Number(chapter.toPage)
    && no >= Number(chapter.fromPage) && no <= Number(chapter.toPage)
  )) || null;
}

function summarizeSubject(row) {
  const dir = path.join(dataRoot, 'subjects', row.id, '教材');
  const indexFile = path.join(dir, '插图.json');
  const assetDir = path.join(dataRoot, 'question-assets', 'textbook', row.id);
  const pageDir = path.join(dir, '页图');
  const index = readJson(indexFile, null);
  const structure = readJson(path.join(dir, '章节结构.json'), null);
  const figures = Array.isArray(index?.figures) ? index.figures : [];
  const pageImages = Array.isArray(index?.pageImages) ? index.pageImages : [];
  const chapters = Array.isArray(structure?.chapters) ? structure.chapters : [];
  const totalPages = Number(structure?.source?.totalPages) || Number(row.textbook_pages) || 0;
  const text = fs.existsSync(dir) ? readTextbookText(dir) : '';
  const refs = textRefs(text);

  const normalized = new Map();
  const pageLike = [];
  for (const figure of figures) {
    const no = normalizeNo(figure.no);
    if (no) {
      if (!normalized.has(no)) normalized.set(no, []);
      normalized.get(no).push(figure);
    } else {
      pageLike.push(figure);
    }
  }
  const indexNos = new Set(normalized.keys());

  const missingAssets = [];
  const urlMismatch = [];
  for (const figure of figures) {
    const id = String(figure.id || '').trim();
    const file = id ? path.join(assetDir, `${id}.jpg`) : '';
    if (!file || !fs.existsSync(file)) missingAssets.push({ id, no: figure.no, page: figure.page });
    const wanted = `openexam-asset://question-assets/textbook/${row.id}/${id}.jpg`;
    if (id && String(figure.url || '') !== wanted) urlMismatch.push({ id, no: figure.no, url: figure.url });
  }
  const assetFiles = fs.existsSync(assetDir)
    ? fs.readdirSync(assetDir).filter((name) => /\.(jpe?g|png)$/i.test(name))
    : [];
  const indexedIds = new Set(figures.map((figure) => String(figure.id || '').trim()).filter(Boolean));
  const orphanAssets = assetFiles
    .map((name) => name.replace(/\.(jpe?g|png)$/i, ''))
    .filter((id) => !indexedIds.has(id));

  const missingPageFiles = [];
  for (const image of pageImages) {
    const rel = String(image.file || '').replace(/\\/g, '/');
    if (!rel || !fs.existsSync(path.join(dir, ...rel.split('/')))) {
      missingPageFiles.push({ page: image.page, file: rel });
    }
  }
  const pageFiles = fs.existsSync(pageDir)
    ? fs.readdirSync(pageDir).filter((name) => /\.(jpe?g|png)$/i.test(name)).length
    : 0;
  const pageNos = pageImages
    .map((image) => Number(image.page))
    .filter((page) => page > 0)
    .sort((a, b) => a - b);
  const pageCoverage = totalPages > 0
    ? Number(((new Set(pageNos)).size / totalPages * 100).toFixed(1))
    : 0;

  const missingInIndex = [...refs].filter((no) => !indexNos.has(no)).sort();
  const extraInIndex = [...indexNos].filter((no) => !refs.has(no)).sort();
  const duplicated = [...normalized.entries()]
    .filter(([, list]) => list.length > 1)
    .map(([no, list]) => ({ no, count: list.length, pages: list.map((item) => item.page) }));

  const mischaptered = [];
  if (chapters.length) {
    for (const [no, list] of normalized) {
      const prefix = Number(no.split('-')[0]);
      for (const figure of list) {
        const chapter = chapterOfPage(chapters, figure.page);
        if (chapter && Number(chapter.no) !== prefix) {
          mischaptered.push({ no, page: figure.page, chapterNo: chapter.no, chapterTitle: chapter.title });
        }
      }
    }
  }
  const outOfRange = figures
    .filter((figure) => Number(figure.page) > 0 && totalPages > 0 && Number(figure.page) > totalPages)
    .map((figure) => ({ no: figure.no, page: figure.page }));
  const missingPage = figures.filter((figure) => !(Number(figure.page) > 0)).length;

  let verdict = '完整';
  if (!figures.length && !pageImages.length) verdict = '无任何截图';
  else if (!figures.length) verdict = '只有页图，没有图号裁图';
  else if (missingAssets.length) verdict = '有图号索引但裁图文件缺失';
  else if (missingInIndex.length) verdict = '裁图不齐：正文引用的图号未截';
  else if (indexNos.size && extraInIndex.length) verdict = '索引有图但正文未引用（需人工核对）';

  return {
    subjectId: row.id,
    subjectName: row.name,
    textbookName: row.textbook_name || '',
    textbookStatus: row.textbook_status || '',
    totalPages,
    textChars: text.length,
    indexExists: Boolean(index),
    figures: figures.length,
    normalizedFigures: indexNos.size,
    pageLikeFigures: pageLike.length,
    pageImages: pageImages.length,
    pageFiles,
    assetFiles: assetFiles.length,
    refs: refs.size,
    missingAssets: missingAssets.length,
    missingAssetsSample: missingAssets.slice(0, 10),
    urlMismatch: urlMismatch.length,
    orphanAssets: orphanAssets.length,
    missingPageFiles: missingPageFiles.length,
    missingPageFilesSample: missingPageFiles.slice(0, 10),
    pageNoMin: pageNos[0] || null,
    pageNoMax: pageNos[pageNos.length - 1] || null,
    pageCoverage,
    missingInIndex: missingInIndex.length,
    missingInIndexSample: missingInIndex.slice(0, 20),
    extraInIndex: extraInIndex.length,
    extraInIndexSample: extraInIndex.slice(0, 20),
    duplicatedFigures: duplicated.length,
    duplicatedSample: duplicated.slice(0, 10),
    mischaptered: mischaptered.length,
    mischapteredSample: mischaptered.slice(0, 10),
    outOfRange: outOfRange.length,
    figuresWithoutPage: missingPage,
    verdict,
  };
}

const db = new Database(dbPath, { readonly: true });
const rows = db.prepare(`
  SELECT id, name, textbook_name, textbook_status, textbook_pages, created_at, updated_at
  FROM subjects ORDER BY created_at
`).all();
db.close();

const audited = rows.map(summarizeSubject);
const ready = audited.filter((item) => item.textbookStatus === 'ready' || item.textChars > 0);
console.log(JSON.stringify({
  dbPath,
  dataRoot,
  subjects: audited.length,
  textbooks: ready.length,
  readyButMissingTextbookFolder: audited
    .filter((item) => item.textbookStatus === 'ready' && !item.textChars)
    .map((item) => ({ subjectId: item.subjectId, subjectName: item.subjectName })),
  results: audited,
}, null, 2));
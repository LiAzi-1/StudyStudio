'use strict';
/**
 * 例句短语匹配校对脚本（缺陷修复验收工具）。
 * 用法：ELECTRON_RUN_AS_NODE=1 npx electron scripts/audit-example-match.js [docx路径]
 * 输出：reports/example-match-audit.json 与 reports/example-match-review.csv
 */

const fs = require('fs');
const path = require('path');
const translationReview = require('../src/main/translationReview.js');
const { extractBatch } = require('../src/main/english/phrase/extract.js');
const { matchExample } = require('../src/main/english/practice/exampleMatch.js');

const docx = process.argv[2] || 'C:/Users/Li_13/Downloads/翻译对应考点速览.docx';
const parsed = translationReview.parseTranslationFile(docx);
const extracted = extractBatch(parsed.cards.map((card) => ({
  no: card.no,
  tag: card.tag,
  trigger: card.trigger,
  pattern: card.pattern,
  alternatives: card.alternatives,
  answer: card.answer,
  prompt: card.prompt,
  pitfall: card.pitfall,
})));

const ready = extracted.items.filter((item) => item.extraction_status === 'ready');
const rows = [];
const review = [];
let full = 0;
let partial = 0;
let none = 0;

for (const item of ready) {
  let blocks = [];
  try { blocks = JSON.parse(item.focus_blocks || '[]'); } catch { blocks = []; }
  const result = matchExample({ focusEn: item.focus_en, focusBlocks: blocks, exampleEn: item.example_en });
  if (result.ratio === 1) full += 1;
  else if (result.ratio > 0) partial += 1;
  else none += 1;
  rows.push({ row: item.source_row, focus: item.focus_en, ratio: result.ratio, missing: result.missing });
  if (result.ratio < 1) {
    review.push({
      row: item.source_row,
      focus: item.focus_en,
      example: item.example_en,
      ratio: result.ratio,
      matchedAnchors: (result.anchors || []).map((anchor) => anchor.text).join(' | '),
      missingBlocks: result.missing.join(' | '),
      suggestion: '同义改写或结构变化：请人工确认例句中的对应表达，必要时调整 focus/例句',
    });
  }
}

const report = {
  source: docx,
  generatedAt: new Date().toISOString(),
  total: extracted.items.length,
  ready: ready.length,
  resolved: full,
  partial,
  unresolved: none,
  coverage: ready.length ? Number(((full / ready.length) * 100).toFixed(1)) : 0,
  note: '小测判分只读取 focus/focus_blocks，不读取例句；本报告仅影响例句标注与人工复核。',
  rows,
};

const dir = path.join(__dirname, '..', 'reports');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'example-match-audit.json'), JSON.stringify(report, null, 2), 'utf8');

const escape = (value) => `"${String(value == null ? '' : value).replace(/"/g, '""')}"`;
const header = ['序号', '考点词组', '例句', '匹配率', '已命中片段', '未命中块', '建议'];
const lines = [header.join(',')];
for (const item of review) {
  lines.push([item.row, item.focus, item.example, item.ratio, item.matchedAnchors, item.missingBlocks, item.suggestion].map(escape).join(','));
}
fs.writeFileSync(path.join(dir, 'example-match-review.csv'), `\uFEFF${lines.join('\r\n')}\r\n`, 'utf8');

console.log(JSON.stringify({
  total: report.total,
  ready: report.ready,
  resolved: report.resolved,
  partial: report.partial,
  unresolved: report.unresolved,
  coverage: report.coverage,
  reviewCount: review.length,
  reports: {
    json: path.join(dir, 'example-match-audit.json'),
    csv: path.join(dir, 'example-match-review.csv'),
  },
}, null, 2));
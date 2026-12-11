'use strict';
/**
 * 从 ECDICT CSV 裁剪出 CET4/6、考研、托福、雅思与高频词，生成离线校验词表。
 * 产物：plugins/english-learning/data/dict/ecdict-cet.json
 *       D:/StudyStudio/plugins/english-learning/data/dict/ecdict-cet.json
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CSV = path.join(ROOT, '.test-tmp', 'dict-build', 'ecdict.csv');
const OUT_DIRS = [
  path.join(ROOT, 'plugins', 'english-learning', 'data', 'dict'),
  'D:/StudyStudio/plugins/english-learning/data/dict',
];
const MAX_FRQ = 30000;

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else { quoted = false; }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n') {
      row.push(field); rows.push(row); row = []; field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

function tagMatch(tag) {
  return /(?:^|\s)(cet4|cet6|ky|toefl|ielts)(?=\s|$)/i.test(String(tag || ''));
}

function cleanTranslation(value) {
  return String(value || '')
    .replace(/\r/g, '')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

function main() {
  if (!fs.existsSync(CSV)) throw new Error(`缺少源词典：${CSV}`);
  const started = Date.now();
  const text = fs.readFileSync(CSV, 'utf8');
  const rows = parseCsv(text);
  console.log('csv rows:', rows.length);

  const words = new Map();
  const forms = new Map();
  let kept = 0;
  for (let i = 1; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || row.length < 10) continue;
    const word = String(row[0] || '').trim();
    if (!word || /\s/.test(word)) continue;
    const tag = row[7] || '';
    const frq = Number(row[9]) || 0;
    if (!tagMatch(tag) && !(frq > 0 && frq <= MAX_FRQ)) continue;

    const key = word.toLowerCase();
    const item = {
      p: String(row[1] || '').trim(),
      t: cleanTranslation(row[3]),
      pos: String(row[4] || '').trim(),
      tag: String(tag || '').trim(),
      frq,
    };
    if (!item.t) continue;
    if (!words.has(key) || (words.get(key).frq || 999999) > frq) words.set(key, item);
    kept += 1;

    const exchange = String(row[10] || '');
    const parts = exchange.split('/').filter(Boolean);
    let lemma = '';
    for (const part of parts) {
      const [flag, value] = part.split(':');
      if (!value) continue;
      if (flag === '0' || flag === '1') lemma = value.toLowerCase();
      else if (flag !== '0') forms.set(String(value).toLowerCase(), key);
    }
    if (lemma) forms.set(key, lemma);
  }

  const payload = {
    version: 1,
    source: 'ECDICT (MIT)',
    builtAt: new Date().toISOString(),
    maxFrq: MAX_FRQ,
    words: Object.fromEntries([...words.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
    forms: Object.fromEntries([...forms.entries()].sort((a, b) => a[0].localeCompare(b[0]))),
  };
  const json = JSON.stringify(payload);
  for (const dir of OUT_DIRS) {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'ecdict-cet.json');
    fs.writeFileSync(file, json);
    console.log('wrote', file, `${(Buffer.byteLength(json) / 1024 / 1024).toFixed(2)} MB`);
  }
  console.log('words:', words.size, 'forms:', forms.size, 'rows kept:', kept, 'ms:', Date.now() - started);
}

main();
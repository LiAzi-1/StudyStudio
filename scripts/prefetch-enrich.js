'use strict';
/**
 * 内置词典补充信息批量预取（英英释义 / 单词例句 / 短语搭配）。
 * - 范围：CET 核心词（tag 含 zk/gk/cet4/cet6/ky/toefl/ielts）
 * - 结果落盘到 data/dict/enrich-cache.json（运行时 wordInfo 直接读）
 * - 可断点续跑：已缓存的词自动跳过；Ctrl+C 自动落盘
 *
 * 用法（普通 node，node18+ 自带 fetch）：
 *   node scripts/prefetch-enrich.js
 *   环境变量： PREFETCH_LIMIT=200  PREFETCH_CONCURRENCY=3  PREFETCH_DELAY=120
 */

const path = require('path');

const dict = require('../src/main/english/paper/dict.js');
const online = require('../src/main/english/paper/online.js');
const cache = require('../src/main/english/paper/enrichCache.js');

dict.load();
cache.load();

const CORE_TAG = /(^|\s)(zk|gk|cet4|cet6|ky|toefl|ielts)(\s|$)/;
const raw = dict.rawWords();
const core = [];
for (const [word, item] of Object.entries(raw)) {
  if (!/^[a-z][a-z' -]*$/i.test(word)) continue; // 只取纯英文词/短语
  if (!/^[a-z][a-z'-]*$/i.test(word)) continue; // 单词优先（短语另算）
  if (CORE_TAG.test(String(item && item.tag || '').toLowerCase())) core.push(word);
}

const limit = Number(process.env.PREFETCH_LIMIT || 0);
const conc = Number(process.env.PREFETCH_CONCURRENCY || 3);
const delay = Number(process.env.PREFETCH_DELAY || 120);

let todo = core.filter((w) => !cache.has(w));
if (limit > 0) todo = todo.slice(0, limit);

const total = todo.length;
console.log(`[prefetch] core=${core.length} cached=${cache.count()} todo=${total} conc=${conc}`);

let idx = 0;
let done = 0;
let fail = 0;
let empty = 0;
let stop = false;

process.on('SIGINT', () => {
  stop = true;
  cache.flush();
  console.log(`\n[prefetch] interrupted. done=${done} fail=${fail} cached=${cache.count()} -> ${cache.file()}`);
  process.exit(0);
});

function hasContent(r) {
  return Boolean(
    (r && r.phoneticDisplay)
    || (r && Array.isArray(r.senses) && r.senses.length)
    || (r && Array.isArray(r.examples) && r.examples.length)
    || (r && Array.isArray(r.collocations) && r.collocations.length)
    || (r && Array.isArray(r.translations) && r.translations.length),
  );
}

async function worker() {
  while (!stop) {
    const i = idx;
    idx += 1;
    if (i >= total) break;
    const word = todo[i];
    try {
      const result = await online.lookup(word);
      if (hasContent(result)) cache.put(word, result);
      else empty += 1;
      done += 1;
    } catch (err) {
      fail += 1;
    }
    if (done % 100 === 0) {
      cache.flush();
      console.log(`[prefetch] ${done}/${total}  fail=${fail} empty=${empty} cached=${cache.count()}`);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

(async () => {
  await Promise.all(Array.from({ length: conc }, () => worker()));
  cache.flush();
  console.log(`[prefetch] FINISH done=${done} fail=${fail} empty=${empty} cached=${cache.count()} file=${cache.file()}`);
})();

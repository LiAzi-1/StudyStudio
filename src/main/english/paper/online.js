'use strict';
/**
 * 在线词典抓取：dictionaryapi.dev（JSON）+ 剑桥（HTML）+ 有道（HTML）。
 * 只做抓取与解析，不做 AI 汇总；单源失败隔离，任何异常都不向上抛。
 * 结果在内存缓存 7 天 / 最多 500 条，重复查询不再走网络。
 */

const TIMEOUT_MS = 9000;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const CACHE_MAX = 500;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const cache = new Map();
const inflight = new Map();

function normalizeWord(value) {
  return String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function uniq(list) {
  const seen = new Set();
  const result = [];
  for (const item of list) {
    const key = String(item || '').toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

function stripTags(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatPhonetic(value) {
  const core = String(value || '').replace(/^[\/\[]+/, '').replace(/[\/\]]+$/, '').trim();
  if (!core || core.length > 60 || /[\u4e00-\u9fa5]/.test(core)) return '';
  return `/${core}/`;
}

function parseDictionaryApi(payload) {
  const entry = Array.isArray(payload) ? payload[0] : null;
  if (!entry || typeof entry !== 'object') {
    return { phonetics: [], definitions: [], examples: [] };
  }
  const phonetics = [];
  if (entry.phonetic) phonetics.push(formatPhonetic(entry.phonetic));
  for (const item of Array.isArray(entry.phonetics) ? entry.phonetics : []) {
    if (item && item.text) phonetics.push(formatPhonetic(item.text));
  }
  const definitions = [];
  const examples = [];
  for (const meaning of Array.isArray(entry.meanings) ? entry.meanings : []) {
    const pos = String(meaning && meaning.partOfSpeech || '').trim();
    for (const item of Array.isArray(meaning && meaning.definitions) ? meaning.definitions : []) {
      const en = String(item && item.definition || '').trim();
      if (en) definitions.push({ pos, en });
      const example = String(item && item.example || '').trim();
      if (example) examples.push({ en: example, source: 'dictionaryapi' });
    }
  }
  return {
    phonetics: uniq(phonetics.filter(Boolean)),
    definitions: definitions.slice(0, 8),
    examples: examples.slice(0, 6),
  };
}

function parseCambridge(html) {
  const text = String(html || '');
  const phonetics = uniq([...text.matchAll(/<span class="ipa[^"]*">([\s\S]*?)<\/span>/g)]
    .map((match) => formatPhonetic(stripTags(match[1])))
    .filter(Boolean));
  const definitions = [...text.matchAll(/<div class="def ddef_d db">([\s\S]*?)<\/div>/g)]
    .map((match) => stripTags(match[1]))
    .filter(Boolean)
    .slice(0, 6)
    .map((en) => ({ pos: '', en }));
  const examples = [...text.matchAll(/<span class="eg deg">([\s\S]*?)<\/span>/g)]
    .map((match) => stripTags(match[1]))
    .filter(Boolean)
    .slice(0, 6)
    .map((en) => ({ en, source: 'cambridge' }));
  return { phonetics, definitions, examples };
}

function parseYoudao(html) {
  const text = String(html || '');
  const phonetics = uniq([...text.matchAll(/<span class="phonetic">\[([^\]]+)\]<\/span>/g)]
    .map((match) => formatPhonetic(match[1]))
    .filter(Boolean));
  const block = text.match(/<div class="trans-container">\s*<ul>([\s\S]*?)<\/ul>/);
  const translations = block
    ? [...block[1].matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => stripTags(match[1])).filter(Boolean).slice(0, 6)
    : [];
  // 短语搭配：有道页面「短语」区块 —— <p class="wordGroup"><span class="contentTitle"><a>短语</a></span> 中文</p>
  const phrases = [];
  const seenPhrase = new Set();
  for (const match of text.matchAll(/<p class="wordGroup">([\s\S]*?)<\/p>/g)) {
    const inner = match[1];
    const anchor = inner.match(/<a[^>]*>([\s\S]*?)<\/a>/);
    const phrase = anchor ? stripTags(anchor[1]) : '';
    if (!phrase) continue;
    const key = phrase.toLowerCase();
    if (seenPhrase.has(key)) continue;
    seenPhrase.add(key);
    const zh = stripTags(inner.replace(/<span class="contentTitle">[\s\S]*?<\/span>/, '')).replace(/^[\s;；,，]+/, '').trim();
    phrases.push({ phrase, zh: zh.slice(0, 40) });
    if (phrases.length >= 10) break;
  }
  return { phonetics, translations, phrases };
}

// 义项级"人名 / 缩写"等无关释义过滤（如 strand 的姓氏义项）
function isJunkSense(en) {
  const text = String(en || '').toLowerCase();
  if (!text) return true;
  return /(surname|given name|first name|used as a name|as a (first |sur)?name|a male name|a female name|person'?s name|abbreviation for|symbol for|a word meaning)/.test(text);
}

/**
 * 解析剑桥「英汉双解」页（english-chinese-simplified）：每个 def-block 内，
 * 英文释义与定义级中文译文天然成对（英文在前、中文紧随），例证级中文带 hdb 需要排除。
 * 返回 [{ en, zh }]，只保留「有英文」的义项；同一义项内多组中文用「；」连接。
 */
function parseCambridgeBilingual(html) {
  const chunks = String(html || '').split(/<div class="def-block/).slice(1);
  const out = [];
  for (const chunk of chunks) {
    const enMatch = chunk.match(/<div class="def ddef_d db">([\s\S]*?)<\/div>/);
    if (!enMatch) continue;
    const en = stripTags(enMatch[1]);
    if (!en) continue;
    let region = chunk;
    const bodyIdx = region.indexOf('def-body ddef_b');
    if (bodyIdx >= 0) region = region.slice(bodyIdx);
    // 定义级中文在例证之前：截断到例证/带 hdb 的译文之前
    const stop = region.search(/hdb|class="examp|class="eg /);
    if (stop >= 0) region = region.slice(0, stop);
    const zhItems = [...region.matchAll(/<span class="dtrans">([\s\S]*?)<\/span>/g)]
      .map((match) => stripTags(match[1]))
      .filter((text) => /[\u4e00-\u9fa5]/.test(text));
    out.push({ en, zh: zhItems.join('；') });
  }
  return out;
}

async function fetchText(url, { signal, timeout } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout || TIMEOUT_MS);
  try {
    const composed = signal && typeof AbortSignal.any === 'function'
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    const response = await fetch(url, {
      signal: composed,
      headers: {
        'User-Agent': UA,
        'Accept-Language': 'en-US,en;q=0.9',
        Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
      },
    });
    const text = await response.text();
    return { ok: response.ok, status: response.status, text };
  } finally {
    clearTimeout(timer);
  }
}

function readCache(word) {
  const hit = cache.get(word);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(word);
    return null;
  }
  return hit.value;
}

function writeCache(word, value) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(word, { at: Date.now(), value });
}

function createEmpty(word) {
  return {
    ok: true,
    word,
    phonetic: { uk: '', us: '' },
    phoneticDisplay: '',
    translations: [],
    definitions: [],
    senses: [],
    examples: [],
    collocations: [],
    sources: [],
    complete: false,
    error: '',
  };
}

function assemble(word, parts) {
  const result = createEmpty(word);
  const api = parts.api || {};
  const cambridge = parts.cambridge || {};
  const bilingual = parts.bilingual || {};
  const youdao = parts.youdao || {};

  const apiPhonetics = api.phonetics || [];
  const cambridgePhonetics = cambridge.phonetics || [];
  const youdaoPhonetics = youdao.phonetics || [];
  const uk = cambridgePhonetics[0] || youdaoPhonetics[0] || apiPhonetics[0] || '';
  const us = cambridgePhonetics[1] || youdaoPhonetics[1] || apiPhonetics[1] || uk;

  result.phonetic = { uk, us: us === uk ? '' : us };
  result.phoneticDisplay = [uk, us === uk ? '' : us].filter(Boolean).join(' ');
  result.translations = uniq(youdao.translations || []);

  // 英英释义只取「剑桥英汉双解」的成对义项（英文为主 + 中文），并过滤人名/缩写等无关义项；
  // 每个义项要求英文与中文同时存在，缺一即弃，避免出现「只有中文没英文」或反之的残缺义项。
  const bilingualSenses = (Array.isArray(bilingual.senses) ? bilingual.senses : [])
    .map((item) => ({ en: String(item && item.en || '').trim(), zh: String(item && item.zh || '').trim() }))
    .filter((item) => item.en && item.zh && !isJunkSense(item.en))
    .slice(0, 6);
  result.senses = bilingualSenses;

  // definitions 一并只保留剑桥双解的英文释义（下游以 senses 为准，此字段做兼容兜底）
  result.definitions = bilingualSenses.map((item) => item.en);

  const exampleSeen = new Set();
  result.examples = [...(api.examples || []), ...(cambridge.examples || [])].filter((item) => {
    const key = String(item.en || '').toLowerCase();
    if (!key || exampleSeen.has(key)) return false;
    exampleSeen.add(key);
    return true;
  }).slice(0, 6);

  // 短语搭配（有道「短语」区块）
  result.collocations = Array.isArray(youdao.phrases) ? youdao.phrases.slice(0, 10) : [];

  result.sources = parts.sources || [];
  result.complete = Boolean(uk || result.translations.length || result.senses.length);
  return result;
}

async function lookup(raw, { signal } = {}) {
  const word = normalizeWord(raw);
  if (!word) {
    return { ok: false, code: 'E-PAPER-901', message: '缺少词条', word: '' };
  }

  const cached = readCache(word);
  if (cached) return cached;
  if (inflight.has(word)) return inflight.get(word);

  const task = (async () => {
    const encoded = encodeURIComponent(word);
    const cambridgeSlug = encodeURIComponent(word.replace(/\s+/g, '-'));
    // 英英释义只参考剑桥（英汉双解 + 英文）；dictionaryapi 的释义噪声大，已弃用。
    const results = await Promise.allSettled([
      fetchText(`https://dictionary.cambridge.org/dictionary/english-chinese-simplified/${cambridgeSlug}`, { signal }),
      fetchText(`https://dictionary.cambridge.org/dictionary/english/${cambridgeSlug}`, { signal }),
      fetchText(`https://dict.youdao.com/w/eng/${encoded}/`, { signal }),
    ]);

    const parts = { sources: [] };
    const [bilingualResult, cambridgeResult, youdaoResult] = results;

    if (bilingualResult.status === 'fulfilled' && bilingualResult.value.ok) {
      try {
        parts.bilingual = { senses: parseCambridgeBilingual(bilingualResult.value.text) };
        if (parts.bilingual.senses.length) parts.sources.push('cambridge-zh');
      } catch { /* 解析失败按缺省处理 */ }
    }
    if (cambridgeResult.status === 'fulfilled' && cambridgeResult.value.ok) {
      try {
        parts.cambridge = parseCambridge(cambridgeResult.value.text);
        if (parts.cambridge.definitions.length || parts.cambridge.phonetics.length) parts.sources.push('cambridge');
      } catch { /* 解析失败按缺省处理 */ }
    }
    if (youdaoResult.status === 'fulfilled' && youdaoResult.value.ok) {
      try {
        parts.youdao = parseYoudao(youdaoResult.value.text);
        if (parts.youdao.translations.length || parts.youdao.phonetics.length) parts.sources.push('youdao');
      } catch { /* 解析失败按缺省处理 */ }
    }

    const assembled = assemble(word, parts);
    if (!assembled.complete) {
      assembled.error = 'E-PAPER-902';
    }
    return assembled;
  })();

  inflight.set(word, task);
  try {
    const value = await task;
    writeCache(word, value);
    return value;
  } finally {
    inflight.delete(word);
  }
}

function clearCache() {
  cache.clear();
}

module.exports = {
  TIMEOUT_MS,
  normalizeWord,
  formatPhonetic,
  stripTags,
  parseDictionaryApi,
  parseCambridge,
  parseYoudao,
  lookup,
  clearCache,
};
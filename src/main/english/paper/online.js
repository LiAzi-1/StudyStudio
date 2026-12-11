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
  return { phonetics, translations };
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
    examples: [],
    sources: [],
    complete: false,
    error: '',
  };
}

function assemble(word, parts) {
  const result = createEmpty(word);
  const api = parts.api || {};
  const cambridge = parts.cambridge || {};
  const youdao = parts.youdao || {};

  const apiPhonetics = api.phonetics || [];
  const cambridgePhonetics = cambridge.phonetics || [];
  const youdaoPhonetics = youdao.phonetics || [];
  const uk = cambridgePhonetics[0] || youdaoPhonetics[0] || apiPhonetics[0] || '';
  const us = cambridgePhonetics[1] || youdaoPhonetics[1] || apiPhonetics[1] || uk;

  result.phonetic = { uk, us: us === uk ? '' : us };
  result.phoneticDisplay = [uk, us === uk ? '' : us].filter(Boolean).join(' ');
  result.translations = uniq(youdao.translations || []);

  const definitions = [...(api.definitions || []), ...(cambridge.definitions || [])];
  const seen = new Set();
  result.definitions = definitions.filter((item) => {
    const key = String(item.en || '').toLowerCase();
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, 8);

  const exampleSeen = new Set();
  result.examples = [...(api.examples || []), ...(cambridge.examples || [])].filter((item) => {
    const key = String(item.en || '').toLowerCase();
    if (!key || exampleSeen.has(key)) return false;
    exampleSeen.add(key);
    return true;
  }).slice(0, 6);

  result.sources = parts.sources || [];
  result.complete = Boolean(uk || result.translations.length || result.definitions.length);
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
    const results = await Promise.allSettled([
      fetchText(`https://api.dictionaryapi.dev/api/v2/entries/en/${encoded}`, { signal }),
      fetchText(`https://dictionary.cambridge.org/dictionary/english/${cambridgeSlug}`, { signal }),
      fetchText(`https://dict.youdao.com/w/eng/${encoded}/`, { signal }),
    ]);

    const parts = { sources: [] };
    const [apiResult, cambridgeResult, youdaoResult] = results;

    if (apiResult.status === 'fulfilled' && apiResult.value.status === 200) {
      try {
        parts.api = parseDictionaryApi(JSON.parse(apiResult.value.text));
        if (parts.api.definitions.length || parts.api.phonetics.length) parts.sources.push('dictionaryapi');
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
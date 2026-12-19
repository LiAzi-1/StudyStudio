'use strict';
/**
 * 词条联网增强：本地 ECDICT → 在线词典抓取 → AI 汇总为结构化释义。
 * AI 只做整合与中文翻译，不编造音标；无 AI / 无网络时降级返回原始数据。
 */
const dict = require('./dict.js');
const online = require('./online.js');
const { mentionsWord } = require('../wordForms.js');

const AI_TIMEOUT_MS = 20000;
const PROMPT_VERSION = 'word-v1';
const MAX_EXAMPLES = 3;
const MAX_TRANSLATION = 120;

const ctx = { getDb: null, getSettings: null, aiStatus: null, aiComplete: null };

const SYSTEM_PROMPT = `你是英语词典编辑。输入是一个英文词条、本地词典片段和权威在线词典抓取结果（音标、英文释义、例句、中文释义）。
请整合输出面向中国考研学生的词条，只输出一个 JSON 对象：
{"phonetic":{"uk":"","us":""},"translation":"中文释义","pos":"词性","meanings":[{"pos":"v.","zh":"义项"}],"examples":[{"en":"英文例句","zh":"中文翻译","source":"cambridge"}],"roots":[{"text":"ab-","type":"prefix","meaning":"离开"}],"confidence":0.9}
硬约束：
1. phonetic 只能使用输入素材中出现过的音标，素材没有就留空字符串，禁止编造。
2. translation 不超过 80 字，多个义项用；分隔；必须是中文。
3. meanings 1~3 条，zh 不超过 60 字。
4. examples 1~3 条，en 必须包含目标词本身，长度不超过 160 字符，不得改写目标词；**必须是完整句子**（至少 6 个单词、有主语和谓语），不能是短语、搭配、词条本身或释义片段（例如 "purple plums"、"economic theory" 这类不算例句）；zh 给这句话的中文翻译，不要给词条释义。
5. roots 0~4 条，type 只能是 prefix / root / suffix；不确定就返回空数组。
6. 不要输出解释、Markdown 代码块或与词条无关的整句赏析。`;

const TRANSLATE_PROMPT = `你是英译中助手。输入是一个英文句子，只输出一个 JSON 对象：
{"zh":"中文翻译"}
硬约束：
1. zh 是这句话的忠实翻译，不是单词释义，不要解释语法、不要加引号或注释。
2. 不超过 200 字，保持原句语序与语气。
3. 只输出 JSON，不要 Markdown 代码块。`;

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function normalizeText(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function trimTo(text, limit) {
  const value = normalizeText(text);
  return value.length > limit ? value.slice(0, limit).trim() : value;
}

function formatPhonetic(value) {
  const core = normalizeText(value).replace(/^[\/\[]+/, '').replace(/[\/\]]+$/, '').trim();
  if (!core || core.length > 60 || /[\u4e00-\u9fa5]/.test(core)) return '';
  return `/${core}/`;
}

function posOf(value) {
  const match = normalizeText(value).match(/^([a-zA-Z]+\.)\s*/);
  return match ? match[1] : '';
}

function containsWord(sentence, word) {
  return mentionsWord(sentence, normalizeText(word));
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function normalizeExamples(rawList, word, fallback) {
  const examples = [];
  const seen = new Set();
  for (const item of Array.isArray(rawList) ? rawList : []) {
    const en = trimTo(item && (item.en || item.example), 200);
    if (!en || !containsWord(en, word)) continue;
    const key = en.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    examples.push({
      en,
      zh: trimTo(item && item.zh, 120),
      source: normalizeText(item && item.source) || 'ai',
    });
    if (examples.length >= MAX_EXAMPLES) break;
  }
  if (examples.length) return examples;
  return (fallback.examples || []).slice(0, MAX_EXAMPLES).map((item) => ({
    en: trimTo(item.en, 200),
    zh: trimTo(item.zh, 120),
    source: item.source || 'online',
  }));
}

function normalizeRoots(rawList) {
  const roots = [];
  for (const item of Array.isArray(rawList) ? rawList : []) {
    const text = trimTo(item && item.text, 20);
    const type = normalizeText(item && item.type);
    if (!text || !['prefix', 'root', 'suffix'].includes(type)) continue;
    roots.push({ text, type, meaning: trimTo(item.meaning, 40) });
    if (roots.length >= 4) break;
  }
  return roots;
}

function normalizeResult(raw, { word, fallback }) {
  const base = fallback || {};
  const phonetic = sanitizePhoneticPair({
    uk: formatPhonetic(raw && raw.phonetic && raw.phonetic.uk) || base.phonetic?.uk || '',
    us: formatPhonetic(raw && raw.phonetic && raw.phonetic.us) || base.phonetic?.us || '',
  });

  const rawMeanings = Array.isArray(raw && raw.meanings) ? raw.meanings : [];
  let meanings = rawMeanings
    .map((item) => ({
      pos: normalizeText(item && item.pos),
      zh: trimTo(item && item.zh, 60),
    }))
    .filter((item) => item.zh)
    .slice(0, 3);
  if (!meanings.length && base.meanings?.length) meanings = base.meanings.slice(0, 3);

  const rawTranslation = trimTo(raw && raw.translation, 80);
  const rawTranslationPos = posOf(rawTranslation);
  const translation = trimTo(rawTranslationPos ? rawTranslation.slice(rawTranslationPos.length) : rawTranslation, 80)
    || meanings[0]?.zh
    || base.translation
    || '';
  const pos = normalizeText(raw && raw.pos) || rawTranslationPos || meanings[0]?.pos || base.pos || '';

  const phoneticDisplay = [phonetic.uk, phonetic.us]
    .filter(Boolean)
    .filter((item, index, list) => list.indexOf(item) === index)
    .join(' ');

  const roots = normalizeRoots(raw && raw.roots);
  return {
    phonetic,
    phoneticDisplay,
    translation: trimTo(translation, MAX_TRANSLATION),
    pos,
    meanings,
    examples: normalizeExamples(raw && raw.examples, word, base),
    definitions: base.definitions || [],
    roots: roots.length ? roots : (base.roots || []),
    confidence: Math.min(1, Math.max(0, Number(raw && raw.confidence) || 0.6)),
  };
}

/** 音标里真正承载读音的字符（去掉斜杠、重音、长音符） */
function phoneticCore(value) {
  return String(value || '').toLowerCase().replace(/[^a-zɑɒæəɜɪʊʌθðʃʒŋɡɹɾɚɝɛɔœɐ]/g, '');
}

function charCounts(value) {
  const map = new Map();
  for (const ch of value) map.set(ch, (map.get(ch) || 0) + 1);
  return map;
}

/** 两个音标共用字符的比例（以较短一方为分母），0~1 */
function charOverlap(a, b) {
  if (!a || !b) return 0;
  const left = charCounts(a);
  const right = charCounts(b);
  let shared = 0;
  for (const [ch, count] of left) shared += Math.min(count, right.get(ch) || 0);
  return shared / Math.min(a.length, b.length);
}

/**
 * 英音/美音是同一个词的两个读法，共用字符比例不会太低。
 * 上游词典偶尔会串词（judgement 的美音返回成 spark 的 /spɑːk/），
 * 这种直接丢掉，别把错音标写进词库。
 */
function sanitizePhoneticPair(phonetic) {
  const uk = String((phonetic && phonetic.uk) || '');
  const us = String((phonetic && phonetic.us) || '');
  if (!uk || !us) return { uk, us };
  const a = phoneticCore(uk);
  const b = phoneticCore(us);
  if (!a || !b) return { uk, us };
  // 0.3 是「明显不是同一个词」的经验阈值：local 的 /ləkəl/ 与 /loʊkl/ 约 0.6，
  // judgement 的 /dʒʌdʒmənt/ 与 /spɑːk/ 是 0
  if (charOverlap(a, b) < 0.3) return { uk, us: '' };
  return { uk, us };
}

function mergeFallback(local, onlineResult) {
  const translations = onlineResult?.translations || [];
  const phonetic = sanitizePhoneticPair({
    uk: onlineResult?.phonetic?.uk || local.phonetic || '',
    us: onlineResult?.phonetic?.us || '',
  });
  const meanings = translations
    .map((zh) => {
      const pos = posOf(zh);
      return { pos, zh: trimTo(pos ? zh.slice(pos.length) : zh, 80) };
    })
    .filter((item) => item.zh)
    .slice(0, 3);
  const translation = meanings[0]?.zh || local.translation || '';
  return {
    phonetic,
    phoneticDisplay: [phonetic.uk, phonetic.us].filter(Boolean)
      .filter((item, index, list) => list.indexOf(item) === index)
      .join(' '),
    translation: trimTo(translation, MAX_TRANSLATION),
    pos: local.pos || meanings[0]?.pos || '',
    meanings,
    examples: (onlineResult?.examples || []).slice(0, MAX_EXAMPLES),
    definitions: (onlineResult?.definitions || []).slice(0, 6),
    roots: local.roots || [],
    sources: onlineResult?.sources || [],
    confidence: 0.5,
  };
}

function writeTrace({ word, status, error, duration }) {
  if (!ctx.getDb) return;
  try {
    const target = ctx.getDb();
    if (!target) return;
    target.prepare(`
      INSERT INTO ai_traces
        (purpose, model, prompt_version, input_tokens, output_tokens, duration_ms, status, error_code, created_at, input_hash, input_chars)
      VALUES ('paper_word_enrich', NULL, ?, 0, 0, ?, ?, ?, ?, ?, ?)
    `).run(PROMPT_VERSION, duration, status, error || null, new Date().toISOString(), word, word.length);
  } catch { /* 账本失败不阻断 */ }
}

async function enrichWord({ word, context: sentence } = {}) {
  const target = normalizeText(word);
  if (!target) return { ok: false, code: 'E-PAPER-901', message: '缺少词条' };

  const local = (() => {
    try {
      const hit = dict.lookupPhonetic(target) || dict.lookup(target);
      const gloss = dict.translate(target);
      return {
        phonetic: formatPhonetic(hit && hit.p),
        translation: trimTo(gloss && gloss.translation, MAX_TRANSLATION),
        pos: normalizeText(hit && hit.pos),
        roots: (() => { try { return dict.morphology(target) || []; } catch { return []; } })(),
      };
    } catch {
      return { phonetic: '', translation: '', pos: '', roots: [] };
    }
  })();

  let onlineResult = null;
  try {
    const result = await online.lookup(target);
    if (result && result.ok !== false) onlineResult = result;
  } catch { /* 网络失败按离线处理 */ }

  const merged = mergeFallback(local, onlineResult);

  const settings = (() => { try { return ctx.getSettings ? ctx.getSettings() : null; } catch { return null; } })();
  const status = (() => {
    try { return (ctx.aiStatus ? ctx.aiStatus(settings) : null) || { available: false }; } catch { return { available: false }; }
  })();

  if (!status.available || !ctx.aiComplete) {
    return {
      ok: true,
      word: target,
      ...merged,
      degraded: onlineResult ? 'no_ai' : 'offline',
      warnings: [],
    };
  }

  const started = Date.now();
  let content = '';
  let failed = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(AI_TIMEOUT_MS)
      : undefined;
    const result = await ctx.aiComplete({
      system: SYSTEM_PROMPT,
      messages: [{
        role: 'user',
        content: JSON.stringify({
          word: target,
          sentence: trimTo(sentence, 300),
          local,
          online: onlineResult ? {
            phonetic: onlineResult.phonetic,
            translations: onlineResult.translations,
            definitions: onlineResult.definitions,
            examples: onlineResult.examples,
          } : null,
        }),
      }],
      maxTokens: 900,
      fast: true,
      signal,
    });
    if (result && result.success === false) failed = result.error || 'ai_failed';
    content = String((result && result.content) || '');
  } catch (error) {
    failed = error && error.name === 'TimeoutError' ? 'timeout' : (error && error.message) || 'ai_failed';
  }

  const duration = Date.now() - started;
  const raw = failed ? null : extractJson(content);
  const normalized = raw ? normalizeResult(raw, { word: target, fallback: merged }) : null;

  writeTrace({
    word: target,
    status: failed || !normalized ? 'error' : 'ok',
    error: failed || (normalized ? '' : 'invalid'),
    duration,
  });

  if (!normalized) {
    return {
      ok: true,
      word: target,
      ...merged,
      degraded: 'ai_failed',
      warnings: failed ? [failed] : ['invalid_ai_output'],
    };
  }

  return {
    ok: true,
    word: target,
    ...normalized,
    sources: merged.sources,
    degraded: '',
    warnings: [],
  };
}

/**
 * 只翻译一句英文。
 *
 * 用于「例句下面挂的中文是词条释义、不是例句翻译」的历史数据：这些卡的例句本身
 * 没问题，缺的只是这一句话的译文，走 enrichWord 会顺带改释义/音标，反而有风险。
 */
async function translateSentence({ text, word = '' } = {}) {
  const sentence = trimTo(text, 400);
  if (!sentence) return { ok: false, message: '缺少句子' };

  const settings = (() => { try { return ctx.getSettings ? ctx.getSettings() : null; } catch { return null; } })();
  const status = (() => {
    try { return (ctx.aiStatus ? ctx.aiStatus(settings) : null) || { available: false }; } catch { return { available: false }; }
  })();
  if (!status.available || !ctx.aiComplete) return { ok: false, message: '未配置 AI，无法翻译例句' };

  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(AI_TIMEOUT_MS)
      : undefined;
    const result = await ctx.aiComplete({
      system: TRANSLATE_PROMPT,
      messages: [{
        role: 'user',
        content: JSON.stringify({ sentence, word: String(word || '') }),
      }],
      maxTokens: 400,
      signal,
    });
    // aiComplete 失败时返回 { success:false, error }，别把它当成「没译文」吞掉，
    // 否则 402/429 这类真正要用户处理的原因就丢了
    if (result && result.success === false) {
      return { ok: false, message: result.error || 'AI 翻译失败' };
    }
    const content = String((result && result.content) || '');
    const parsed = extractJson(content);
    const zh = trimTo(parsed && (parsed.zh || parsed.translation), 200);
    if (!zh) return { ok: false, message: 'AI 未返回译文' };
    return { ok: true, zh };
  } catch (error) {
    return { ok: false, message: error?.message || '翻译失败' };
  }
}

/**
 * 批量翻译一组英文例句，并做「按句」持久缓存（exampleZhCache）。
 *
 * 场景：内置词库的词典例句本身只有英文（剑桥解析只抓了英文），单词卡上就没有译文。
 * 这里按句「翻过才译、译一次永久存」：同一句英文无论在哪个单词/哪本词库出现，都只花一次 AI 成本。
 *
 * - 先查缓存命中直接返回，未命中的才调 AI；
 * - 有并发上限（默认 3），失败的不写缓存、返回 zh:''，下次再试；
 * - 一次批处理结束后统一 flush，避免每句都重写磁盘。
 *
 * @param {{ items?: Array<{en?:string,text?:string,zh?:string}>, word?: string, limit?: number, concurrency?: number }} options
 * @returns {Promise<Array<{text:string, zh:string}>>} 与输入顺序一致
 */
async function translateSentences({ items = [], word = '', limit = 8, concurrency = 3 } = {}) {
  const exampleZhCache = require('./exampleZhCache.js');
  const list = (Array.isArray(items) ? items : [])
    .map((item) => normalizeText(typeof item === 'string' ? item : (item && (item.en || item.text))))
    .filter(Boolean)
    .slice(0, Math.max(1, limit));
  if (!list.length) return [];

  // 已有译文（缓存或传入）先占位，未命中的进待译队列
  const results = list.map((text) => ({ text, zh: '' }));
  const pending = [];
  for (let i = 0; i < list.length; i += 1) {
    const cached = exampleZhCache.get(list[i]);
    if (cached) results[i].zh = cached;
    else pending.push(i);
  }
  if (!pending.length) return results;

  const settings = (() => { try { return ctx.getSettings ? ctx.getSettings() : null; } catch { return null; } })();
  const status = (() => {
    try { return (ctx.aiStatus ? ctx.aiStatus(settings) : null) || { available: false }; } catch { return { available: false }; }
  })();
  // 未配置 AI 就别空转，直接返回已命中的（其余 zh 为空）
  if (!status.available || !ctx.aiComplete) return results;

  let cursor = 0;
  const worker = async () => {
    while (cursor < pending.length) {
      const idx = pending[cursor];
      cursor += 1;
      const text = list[idx];
      try {
        const res = await translateSentence({ text, word });
        if (res && res.ok && res.zh) {
          results[idx].zh = res.zh;
          exampleZhCache.put(text, res.zh);
        }
      } catch { /* 单句失败不影响其它句 */ }
    }
  };
  const size = Math.min(Math.max(1, concurrency), pending.length);
  await Promise.all(Array.from({ length: size }, worker));
  try { exampleZhCache.flush(); } catch { /* 落盘失败不影响本次返回 */ }
  return results;
}

module.exports = {
  SYSTEM_PROMPT,
  TRANSLATE_PROMPT,
  PROMPT_VERSION,
  attach,
  enrichWord,
  translateSentence,
  translateSentences,
  normalizeResult,
  normalizeExamples,
  normalizeRoots,
  containsWord,
  sanitizePhoneticPair,
};
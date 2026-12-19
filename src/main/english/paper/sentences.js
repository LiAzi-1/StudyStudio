'use strict';
/**
 * 长难句资产与解析（P2-03 / P3-01）：
 * 创建/复用、列表、软删、人工中文；
 * 解析编排固定顺序：预检 → 缓存 → AI → 规则 → 降级。
 * 不写 sentence_parses、不写复习/练习记录表。
 */
const crypto = require('crypto');
const { makeError } = require('../errors.js');
const { textHash, normalizeText } = require('./normalize.js');
const {
  PARSE_SCHEMA_VERSION, PARSE_PROMPT_VERSION, SENTENCE_MAX_CHARS,
} = require('./constants.js');
const { ruleParse } = require('../practice/sentenceRule.js');

const DAY_QUOTA = 200;
const PAPER_QUOTA = 20;
const AI_TIMEOUT_MS = 15000;

const SYSTEM_PROMPT = `你是英语长难句解析助手。只输出 JSON 对象，不要解释、不要代码块：
{"en":"原句","main":[{"t":"原句连续片段","r":"主语|谓语|宾语|表语"}],"parts":[{"t":"原句连续片段","r":"定语从句|状语从句|介词短语|分词短语|插入语","of":"修饰的片段","note":"简短说明"}],"points":["拆句提示"],"zh":"整句中文翻译"}
要求：en 必须与原文完全一致；main 1~6 项；parts 最多 8 项；t 必须是原句的连续子串；zh 用自然中文，不要照抄英文。`;

const ctx = { getDb: null, getSettings: null, aiStatus: null, aiComplete: null };
const quotaByPaper = new Map();

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function db() {
  if (!ctx.getDb) throw new Error('长难句服务尚未初始化');
  return ctx.getDb();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function dayKey() {
  return new Date().toISOString().slice(0, 10);
}

function createOrReuse({ paperId, paragraphId, start, end } = {}) {
  const target = db();
  const paper = target.prepare('SELECT id FROM paper_documents WHERE id = ?').get(String(paperId || ''));
  if (!paper) return { ok: false, code: 'E-PAPER-301' };

  const paragraph = target.prepare('SELECT * FROM paper_paragraphs WHERE id = ? AND paper_id = ?')
    .get(String(paragraphId || ''), paper.id);
  if (!paragraph) return { ok: false, code: 'E-PAPER-301' };

  const text = String(paragraph.text || '');
  const from = Number(start);
  const to = Number(end);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > text.length || from >= to) {
    return { ok: false, code: 'E-PAPER-302' };
  }
  const raw = text.slice(from, to);
  const normalized = normalizeText(raw);
  if (!normalized) return { ok: false, code: 'E-PAPER-304' };

  const hash = textHash(raw);
  const existing = target.prepare(`
    SELECT * FROM paper_sentences
    WHERE paper_id = ? AND text_hash = ? AND is_deleted = 0 LIMIT 1
  `).get(paper.id, hash);
  if (existing) return { ok: true, reused: true, sentence: existing };

  const now = nowIso();
  const id = makeId('sent');
  target.prepare(`
    INSERT INTO paper_sentences
      (id, paper_id, paragraph_id, start_offset, end_offset, text, text_hash,
       parse_status, practice_status, practice_count, is_deleted, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'none', 'none', 0, 0, ?, ?)
  `).run(id, paper.id, paragraph.id, from, to, raw, hash, now, now);

  return { ok: true, reused: false, sentence: target.prepare('SELECT * FROM paper_sentences WHERE id = ?').get(id) };
}

function list({ paperId, section = '', blockKey = '', cursor = 0, limit = 20 } = {}) {
  const target = db();
  const size = Math.min(50, Math.max(1, Number(limit) || 20));
  const start = Math.max(0, Number(cursor) || 0);
  const clauses = ['s.is_deleted = 0', 'COALESCE(d.is_deleted, 0) = 0'];
  const params = [];
  if (paperId) { clauses.push('s.paper_id = ?'); params.push(String(paperId)); }
  if (section) { clauses.push('p.section = ?'); params.push(section); }
  if (blockKey) { clauses.push('p.block_key = ?'); params.push(blockKey); }

  const total = target.prepare(`
    SELECT COUNT(*) AS n FROM paper_sentences s
    JOIN paper_paragraphs p ON p.id = s.paragraph_id
    LEFT JOIN paper_documents d ON d.id = s.paper_id
    WHERE ${clauses.join(' AND ')}
  `).get(...params).n;

  const order = paperId ? 'p.idx ASC, s.start_offset ASC' : 's.created_at DESC';
  const rows = target.prepare(`
    SELECT s.id, s.paper_id, s.text, s.parse_status, s.parse_source, s.practice_status, s.practice_count,
      s.zh_manual, s.parse_json,
      s.paragraph_id, s.start_offset, s.end_offset, s.created_at,
      p.idx AS paragraph_idx, p.block_key, p.section,
      d.title AS paper_title,
      (SELECT COUNT(*) FROM paper_marks m
        WHERE m.sentence_id = s.id AND m.is_deleted = 0) AS ref_count
    FROM paper_sentences s
    JOIN paper_paragraphs p ON p.id = s.paragraph_id
    LEFT JOIN paper_documents d ON d.id = s.paper_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY ${order}
    LIMIT ? OFFSET ?
  `).all(...params, size, start);

  return {
    ok: true,
    items: rows.map((row) => ({
      id: row.id,
      paperId: row.paper_id || '',
      paperTitle: row.paper_title || '',
      text: row.text,
      parseStatus: row.parse_status,
      parseSource: row.parse_source,
      practiceStatus: row.practice_status,
      practiceCount: row.practice_count,
      zhManual: row.zh_manual || '',
      parseZh: (() => { try { return String(JSON.parse(row.parse_json || '{}').zh || ''); } catch { return ''; } })(),
      refCount: row.ref_count,
      paragraphId: row.paragraph_id,
      paragraphIdx: row.paragraph_idx,
      blockKey: row.block_key,
      section: row.section,
      startOffset: row.start_offset,
      endOffset: row.end_offset,
      createdAt: row.created_at,
    })),
    total,
    nextCursor: start + rows.length,
    hasMore: start + rows.length < total,
  };
}

function softDelete(sentenceId) {
  const target = db();
  const id = String(sentenceId || '');
  const sentence = target.prepare('SELECT * FROM paper_sentences WHERE id = ?').get(id);
  if (!sentence) return { ok: false, code: 'E-PAPER-501', message: '长难句不存在' };
  const now = nowIso();
  const markIds = [];
  target.transaction(() => {
    // 级联：把真题卷里对应句子的「sentence」标记一并软删，等于在试卷上解除标记
    const marks = target.prepare("SELECT id FROM paper_marks WHERE sentence_id = ? AND mark_kind = 'sentence' AND is_deleted = 0").all(id);
    for (const mark of marks) markIds.push(mark.id);
    if (markIds.length) {
      target.prepare("UPDATE paper_marks SET is_deleted = 1, updated_at = ? WHERE sentence_id = ? AND mark_kind = 'sentence' AND is_deleted = 0").run(now, id);
    }
    target.prepare(`
      UPDATE paper_sentences SET is_deleted = 1, practice_status = 'none', updated_at = ? WHERE id = ?
    `).run(now, id);
  })();
  // 删除即进回收站，可恢复（连同试卷上的句子标记一起还原）
  try {
    require('../../dataTrash.js').pushItem({
      kind: 'paper-sentence',
      label: String(sentence.text || '').slice(0, 60) || id,
      detail: '长难句',
      payload: { id, markIds },
    });
  } catch (error) {
    console.warn('[长难句] 写入回收站失败:', error?.message || error);
  }
  return { ok: true, sentenceId: id, removedMarks: markIds.length };
}

function zhManual(sentenceId, zh) {
  const target = db();
  const id = String(sentenceId || '');
  const sentence = target.prepare('SELECT id FROM paper_sentences WHERE id = ?').get(id);
  if (!sentence) return { ok: false, code: 'E-PAPER-501', message: '长难句不存在' };
  const value = normalizeText(zh).slice(0, 400);
  target.prepare('UPDATE paper_sentences SET zh_manual = ?, updated_at = ? WHERE id = ?').run(value || null, nowIso(), id);
  return { ok: true, sentenceId: id, zhManual: value };
}

function settingValue(key, fallback) {
  try {
    const row = db().prepare('SELECT value FROM english_settings WHERE key = ?').get(key);
    if (!row) return fallback;
    const numeric = Number(row.value);
    return Number.isFinite(numeric) ? numeric : fallback;
  } catch {
    return fallback;
  }
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

function coverage(parse, source) {
  if (!source.length) return 0;
  const covered = new Set();
  for (const piece of [...(parse.main || []), ...(parse.parts || [])]) {
    const at = source.indexOf(piece.t);
    if (at < 0) continue;
    for (let index = at; index < at + piece.t.length; index += 1) covered.add(index);
  }
  return covered.size / source.length;
}

function validateParse(raw, source) {
  const parsed = raw;
  if (!parsed || typeof parsed !== 'object') return null;
  if (normalizeText(parsed.en) !== normalizeText(source)) return null;

  const main = (Array.isArray(parsed.main) ? parsed.main : [])
    .slice(0, 6)
    .map((item) => ({ t: String(item?.t || ''), r: String(item?.r || '').slice(0, 20) }))
    .filter((item) => item.t && item.r && source.includes(item.t));
  if (main.length < 1) return null;

  const parts = (Array.isArray(parsed.parts) ? parsed.parts : [])
    .slice(0, 8)
    .map((item) => ({
      t: String(item?.t || ''),
      r: String(item?.r || '').slice(0, 20),
      of: String(item?.of || '').slice(0, 80) || undefined,
      note: String(item?.note || '').slice(0, 80) || undefined,
    }))
    .filter((item) => item.t && item.r && source.includes(item.t));

  const points = (Array.isArray(parsed.points) ? parsed.points : [])
    .slice(0, 5)
    .map((item) => String(item || '').slice(0, 120))
    .filter(Boolean);

  const zhRaw = String(parsed.zh || '').slice(0, 400);
  const zh = normalizeText(zhRaw) === normalizeText(source) ? '' : zhRaw;

  const parse = { en: source, main, parts, points, zh };
  if (coverage(parse, source) < 0.9) return null;
  return parse;
}

function cacheRead(hash, source) {
  const key = `${hash}|${PARSE_SCHEMA_VERSION}|${PARSE_PROMPT_VERSION}|${source}`;
  const row = db().prepare('SELECT parse_json FROM paper_parse_cache WHERE cache_key = ?').get(key);
  if (!row) return null;
  try { return JSON.parse(row.parse_json); } catch { return null; }
}

function cacheWrite(hash, source, parse, model) {
  const key = `${hash}|${PARSE_SCHEMA_VERSION}|${PARSE_PROMPT_VERSION}|${source}`;
  db().prepare(`
    INSERT INTO paper_parse_cache (cache_key, parse_json, source, model, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(cache_key) DO UPDATE SET parse_json = excluded.parse_json, model = excluded.model
  `).run(key, JSON.stringify(parse), source, model || null, nowIso());
}

function trace({ model, duration, success, errorCode, hash, chars }) {
  try {
    db().prepare(`
      INSERT INTO ai_traces
        (purpose, model, prompt_version, input_tokens, output_tokens, duration_ms, status, error_code, created_at, input_hash, input_chars)
      VALUES ('paper_sentence_parse', ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)
    `).run(model || null, PARSE_PROMPT_VERSION, duration, success ? 'ok' : 'error', errorCode || null, nowIso(), hash, chars);
  } catch { /* 账本失败不阻断解析 */ }
}

function persist(sentenceId, parse, { source, status, degradeReason = null }) {
  const target = db();
  const sentence = target.prepare('SELECT * FROM paper_sentences WHERE id = ?').get(sentenceId);
  if (!sentence) return;
  const history = (() => {
    try { return JSON.parse(sentence.parse_history_json || '[]') || []; } catch { return []; }
  })();
  if (sentence.parse_json) {
    history.push({
      source: sentence.parse_source || '',
      version: sentence.parse_version || '',
      degradeReason: sentence.parse_degrade_reason || '',
      at: sentence.updated_at || nowIso(),
    });
  }
  target.prepare(`
    UPDATE paper_sentences SET parse_json = ?, parse_source = ?, parse_status = ?, parse_version = ?,
      parse_degrade_reason = ?, parse_history_json = ?, updated_at = ? WHERE id = ?
  `).run(
    parse ? JSON.stringify(parse) : null, source || null, status, PARSE_SCHEMA_VERSION,
    degradeReason, JSON.stringify(history.slice(-3)), nowIso(), sentenceId,
  );
}

function dailyCalls() {
  try {
    return db().prepare(`
      SELECT COUNT(*) AS n FROM ai_traces
      WHERE purpose = 'paper_sentence_parse' AND substr(created_at, 1, 10) = ?
    `).get(dayKey()).n;
  } catch {
    return 0;
  }
}

function ruleFallback(text, degradeReason) {
  const clipped = text.length > SENTENCE_MAX_CHARS ? text.slice(0, SENTENCE_MAX_CHARS) : text;
  const rule = ruleParse(clipped, { zh: '' });
  if (!rule.ok) return { ok: false, degradeReason };
  const parse = { ...rule.parse, en: text, zh: '' };
  return { ok: true, parse, degradeReason };
}

async function parse({ sentenceId, force = false } = {}) {
  const target = db();
  const sentence = target.prepare('SELECT * FROM paper_sentences WHERE id = ? AND is_deleted = 0')
    .get(String(sentenceId || ''));
  if (!sentence) return { ok: false, code: 'E-PAPER-501', message: '长难句不存在或已删除' };

  const text = String(sentence.text || '').trim();
  if (!text) return { ok: false, code: 'E-PAPER-501', message: '句子为空' };

  if (!force && sentence.parse_json && ['rule', 'ai', 'ai_confirmed'].includes(sentence.parse_status)) {
    let parseValue = null;
    try { parseValue = JSON.parse(sentence.parse_json); } catch { parseValue = null; }
    if (parseValue) {
      return {
        ok: true,
        sentenceId: sentence.id,
        zhManual: sentence.zh_manual || '',
        parse: parseValue,
        mode: `cache-${sentence.parse_source || 'rule'}`,
        source: sentence.parse_source || 'rule',
        zhAvailable: Boolean(parseValue.zh || sentence.zh_manual),
        degradeReason: sentence.parse_degrade_reason || null,
      };
    }
  }

  const hash = textHash(text);
  const aiEnabled = settingValue('paper_parse_ai_enabled', 1) !== 0;
  const settings = (() => { try { return ctx.getSettings?.() || null; } catch { return null; } })();
  const status = (() => {
    try { return ctx.aiStatus?.(settings) || { available: false }; } catch { return { available: false }; }
  })();

  let degradeReason = null;
  if (text.length > SENTENCE_MAX_CHARS) degradeReason = 'too_long';
  else if (!aiEnabled) degradeReason = 'disabled';
  else if (!status.available) degradeReason = 'no_key';
  else {
    const paperId = sentence.paper_id;
    const key = `${paperId}|${dayKey()}`;
    const paperCalls = quotaByPaper.get(key) || 0;
    if (dailyCalls() >= DAY_QUOTA || paperCalls >= PAPER_QUOTA) degradeReason = 'quota';
  }

  if (!degradeReason) {
    const cached = cacheRead(hash, 'ai');
    if (cached) {
      persist(sentence.id, cached, { source: 'ai', status: 'ai' });
      return {
        ok: true,
        sentenceId: sentence.id,
        zhManual: sentence.zh_manual || '',
        parse: cached,
        mode: 'cache-ai',
        source: 'ai',
        zhAvailable: Boolean(cached.zh || sentence.zh_manual),
      };
    }

    const started = Date.now();
    let content = '';
    let aiError = '';
    try {
      const controller = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
        ? AbortSignal.timeout(AI_TIMEOUT_MS)
        : null;
      const result = await ctx.aiComplete({
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: text }],
        maxTokens: 800,
        signal: controller || undefined,
      });
      if (result && result.success === false) aiError = result.error || 'ai_failed';
      content = String(result?.content || '');
    } catch (error) {
      aiError = error?.name === 'TimeoutError' ? 'timeout' : (error?.message || 'ai_failed');
    }
    const duration = Date.now() - started;
    trace({ model: settings?.model || settings?.customModel || '', duration, success: !aiError, errorCode: aiError, hash, chars: text.length });

    if (content) {
      const parsed = validateParse(extractJson(content), text);
      if (parsed) {
        persist(sentence.id, parsed, { source: 'ai', status: 'ai' });
        cacheWrite(hash, 'ai', parsed, settings?.model || '');
        const saved = target.prepare('SELECT zh_manual FROM paper_sentences WHERE id = ?').get(sentence.id);
        return {
          ok: true,
          sentenceId: sentence.id,
        zhManual: sentence.zh_manual || '',
          parse: parsed,
          mode: 'ai',
          source: 'ai',
          zhAvailable: Boolean(parsed.zh || saved?.zh_manual),
        };
      }
      degradeReason = 'invalid';
    } else if (aiError === 'timeout') {
      degradeReason = 'timeout';
    } else {
      degradeReason = 'no_key';
    }
  }

  const cachedRule = cacheRead(hash, 'rule');
  if (cachedRule) {
    persist(sentence.id, cachedRule, { source: 'rule', status: 'rule', degradeReason });
    return {
      ok: true,
      sentenceId: sentence.id,
      zhManual: sentence.zh_manual || '',
      parse: cachedRule,
      mode: 'cache-rule',
      source: 'rule',
      degradeReason,
      zhAvailable: Boolean(sentence.zh_manual),
    };
  }

  const fallback = ruleFallback(text, degradeReason);
  if (!fallback.ok) {
    persist(sentence.id, null, { source: 'rule', status: 'failed', degradeReason });
    return { ok: false, code: 'E-PAPER-501', message: '规则解析失败', degradeReason };
  }
  persist(sentence.id, fallback.parse, { source: 'rule', status: 'rule', degradeReason: fallback.degradeReason });
  cacheWrite(hash, 'rule', fallback.parse, 'rule');
  return {
    ok: true,
    sentenceId: sentence.id,
    zhManual: sentence.zh_manual || '',
    parse: fallback.parse,
    mode: 'rule',
    source: 'rule',
    degradeReason: fallback.degradeReason,
    zhAvailable: Boolean(sentence.zh_manual),
  };
}

function parseStatus({ sentenceId } = {}) {
  const row = db().prepare(`
    SELECT id, parse_status, parse_source, parse_version, parse_degrade_reason, zh_manual, practice_status
    FROM paper_sentences WHERE id = ? AND is_deleted = 0
  `).get(String(sentenceId || ''));
  if (!row) return { ok: false, code: 'E-PAPER-501' };
  return {
    ok: true,
    sentenceId: row.id,
    parseStatus: row.parse_status,
    parseSource: row.parse_source,
    parseVersion: row.parse_version,
    degradeReason: row.parse_degrade_reason,
    zhAvailable: Boolean(row.zh_manual),
    practiceStatus: row.practice_status,
  };
}

function saveZh({ sentenceId, zh } = {}) {
  return zhManual(sentenceId, zh);
}

/** 英译中练习评分：AI 对照原句给 0-100 分 + 简短点评；只返回结果，不写复习/练习记录。 */
async function gradeTranslation({ sentenceId, userZh } = {}) {
  const target = db();
  const row = target.prepare('SELECT text FROM paper_sentences WHERE id = ? AND is_deleted = 0').get(String(sentenceId || ''));
  if (!row) return { ok: false, code: 'E-PAPER-720', message: '长难句不存在' };
  const answer = String(userZh || '').trim();
  if (!answer) return { ok: false, code: 'E-PAPER-721', message: '请先写出中文译文' };
  let status = { available: false };
  try { status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false }; } catch { status = { available: false }; }
  if (!status.available || !ctx.aiComplete) {
    return { ok: false, code: 'E-PAPER-AI-021', message: '未配置 AI，请对照拆解自行检查译文' };
  }
  const system = '你是英语老师，评估学生对英文长难句的中文翻译。结合原句，给出 0-100 分与简短中文点评（指出漏译、误译或不通顺处）。只输出 JSON：{"score":number,"comment":"..."}，不要输出其它文字。';
  const user = JSON.stringify({ sentence: String(row.text || '').slice(0, 400), translation: answer.slice(0, 400) });
  let content = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
    const result = await ctx.aiComplete({ system, messages: [{ role: 'user', content: user }], maxTokens: 300, fast: true, signal });
    if (result && result.success === false) return { ok: false, code: 'E-PAPER-AI-022', message: result.error || 'AI 评分失败' };
    content = String((result && result.content) || '');
  } catch (error) {
    return { ok: false, code: 'E-PAPER-AI-023', message: (error && error.message) || 'AI 评分失败' };
  }
  const parsed = extractJson(content) || {};
  const score = Math.max(0, Math.min(100, Math.round(Number(parsed.score))));
  if (!Number.isFinite(score)) return { ok: false, code: 'E-PAPER-AI-024', message: 'AI 未给出有效评分，请重试' };
  return { ok: true, score, comment: String(parsed.comment || '').slice(0, 200) };
}

module.exports = {
  createOrReuse,
  list,
  softDelete,
  zhManual,
  parse,
  parseStatus,
  saveZh,
  gradeTranslation,
  attach,
};
'use strict';
/**
 * 例句实体（P4-01）：写入去重、主例句、出处四要素、软删、按 focus 重挂。
 * paper_examples 的唯一写入点之一（另一处为 marks.js 入库）。
 * 例句不进入 grade.js / quiz.js / accepted_answers。
 */
const crypto = require('crypto');
const { buildSourceLabel, focusKey: makeFocusKey, textHash, stripAbsolutePath } = require('./normalize.js');

const ctx = { getDb: null, getSettings: null, aiStatus: null, aiComplete: null };
const MAX_TEXT = 600;

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
  if (options.getSettings) ctx.getSettings = options.getSettings;
  if (options.aiStatus) ctx.aiStatus = options.aiStatus;
  if (options.aiComplete) ctx.aiComplete = options.aiComplete;
}

function db() {
  if (!ctx.getDb) throw new Error('例句服务尚未初始化');
  return ctx.getDb();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function parseJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function mergeSourceRefs(existing, sourceLabel, paperId) {
  const refs = parseJson(existing, []);
  const list = Array.isArray(refs) ? refs : [];
  const hit = list.find((item) => item.paperId === (paperId || null) && item.sourceLabel === sourceLabel);
  if (hit) hit.appearCount = (Number(hit.appearCount) || 1) + 1;
  else if (list.length < 20) list.push({ paperId: paperId || null, sourceLabel, appearCount: 1 });
  return list;
}

function cleanExample(value) {
  const text = String(value || '').trim();
  return { text: text.slice(0, MAX_TEXT), truncated: text.length > MAX_TEXT ? 1 : 0 };
}

function upsert({
  cardId = '', paperId = null, paragraphId = null, sentenceId = null,
  focus, example, sourceLabel = '', location = null, origin = 'manual', sourceRef = '',
} = {}) {
  const target = db();
  const key = makeFocusKey(focus);
  if (!key) return { ok: false, code: 'E-PAPER-701', message: '词条为空' };
  const { text, truncated } = cleanExample(example);
  if (!text) return { ok: false, code: 'E-PAPER-701', message: '例句为空' };
  const hash = textHash(text);
  const now = nowIso();

  const existing = target.prepare(`
    SELECT * FROM paper_examples WHERE focus_key = ? AND text_hash = ? AND is_deleted = 0
  `).get(key, hash);

  if (existing) {
    const safeLabel = sourceLabel ? stripAbsolutePath(sourceLabel).value.slice(0, 200) : existing.source_label;
    target.prepare(`
      UPDATE paper_examples SET appear_count = appear_count + 1, source_refs_json = ?,
        card_id = COALESCE(NULLIF(card_id, ''), ?), updated_at = ? WHERE id = ?
    `).run(JSON.stringify(mergeSourceRefs(existing.source_refs_json, safeLabel, paperId)), cardId, now, existing.id);
    return { ok: true, duplicate: true, exampleId: existing.id, isPrimary: Number(existing.is_primary) === 1 };
  }

  const hasPrimary = target.prepare(`
    SELECT id FROM paper_examples WHERE focus_key = ? AND is_primary = 1 AND is_deleted = 0
  `).get(key);
  const primary = hasPrimary ? 0 : 1;
  const label = stripAbsolutePath(sourceLabel || buildSourceLabel({
    title: '',
    blockLabel: '',
    paragraphOrdinal: 0,
    questionNo: 0,
  })).value.slice(0, 200);
  const id = makeId('pex');
  target.prepare(`
    INSERT INTO paper_examples
      (id, paper_id, paragraph_id, sentence_id, card_id, focus_key, text, text_hash, is_primary,
       origin, source_label, source_ref, location_json, source_refs_json, appear_count, truncated,
       provenance_status, is_deleted, created_at, updated_at, linked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?, ?, ?)
  `).run(
    id, paperId || null, paragraphId || null, sentenceId || null, cardId || '', key, text, hash, primary,
    origin, label, String(sourceRef || '').slice(0, 200),
    JSON.stringify(location || { unknown: true }),
    JSON.stringify([{ paperId: paperId || null, sourceLabel: label, appearCount: 1 }]),
    truncated, paperId && paragraphId ? 'resolved' : 'unknown', now, now, now,
  );
  return { ok: true, duplicate: false, exampleId: id, isPrimary: primary === 1 };
}

function attachToCards(rows) {
  if (!Array.isArray(rows) || !rows.length) return rows || [];
  const ids = [...new Set(rows.map((row) => row.id).filter(Boolean))];
  if (!ids.length) return rows;
  const placeholders = ids.map(() => '?').join(',');
  const examples = db().prepare(`
    SELECT id, card_id, text, source_label, provenance_status, location_json, paper_id, paragraph_id
    FROM paper_examples
    WHERE card_id IN (${placeholders}) AND is_deleted = 0 AND is_primary = 1
  `).all(...ids);
  const byCard = new Map();
  for (const example of examples) {
    if (!byCard.has(example.card_id)) byCard.set(example.card_id, example);
  }
  return rows.map((row) => {
    const example = byCard.get(row.id);
    if (!example) return row;
    return {
      ...row,
      example_primary_id: example.id,
      example_primary_text: example.text,
      example_primary_source: example.source_label || '',
      example_primary_status: example.provenance_status || 'unknown',
      example_primary_location: example.location_json || '',
      example_primary_paper_id: example.paper_id || '',
      example_primary_paragraph_id: example.paragraph_id || '',
    };
  });
}

function canJump(example) {
  if (example.provenance_status !== 'resolved') return false;
  if (!example.paper_id || !example.paragraph_id) return false;
  try {
    const paper = db().prepare('SELECT id FROM paper_documents WHERE id = ?').get(example.paper_id);
    const paragraph = db().prepare('SELECT id FROM paper_paragraphs WHERE id = ?').get(example.paragraph_id);
    return Boolean(paper && paragraph);
  } catch {
    return false;
  }
}

function toDto(example) {
  return {
    id: example.id,
    text: example.text,
    translation: example.translation || '',
    blankStart: example.blank_start === null || example.blank_start === undefined ? null : Number(example.blank_start),
    blankEnd: example.blank_end === null || example.blank_end === undefined ? null : Number(example.blank_end),
    blankSource: example.blank_source || 'auto',
    altAnswers: parseJson(example.alt_answers, []),
    sourceLabel: example.source_label || '',
    location: parseJson(example.location_json, { unknown: true }),
    provenanceStatus: example.provenance_status || 'unknown',
    canJump: canJump(example),
    paperId: example.paper_id || '',
    paragraphId: example.paragraph_id || '',
    appearCount: Number(example.appear_count) || 1,
    isPrimary: Number(example.is_primary) === 1,
    linkedAt: example.linked_at || example.created_at || '',
    truncated: Number(example.truncated) === 1,
  };
}

function list({ focusKey: key = '', cardId = '', limit = 20 } = {}) {
  const target = db();
  const size = Math.min(200, Math.max(1, Number(limit) || 20));
  // 数据联通：例句按「单词」(focus_key) 归属，而不是按卡片。同一单词在不同词库/卡片共用同一套例句，
  // 这样在「考研」里给某词加了例句，「四级」里同一词也能看到。只有拿不到 focus_en 时才退回按 card_id。
  let focusKey = makeFocusKey(String(key || ''));
  if (!focusKey && cardId) {
    const card = target.prepare('SELECT focus_en FROM translation_cards WHERE id = ?').get(String(cardId));
    const focus = String((card && card.focus_en) || '').trim();
    if (focus) focusKey = makeFocusKey(focus);
  }
  const clauses = ['e.is_deleted = 0'];
  const params = [];
  if (focusKey) { clauses.push('e.focus_key = ?'); params.push(focusKey); }
  else if (cardId) { clauses.push('e.card_id = ?'); params.push(String(cardId)); }

  const total = target.prepare(`SELECT COUNT(*) AS n FROM paper_examples e WHERE ${clauses.join(' AND ')}`).get(...params).n;
  const rows = target.prepare(`
    SELECT e.* FROM paper_examples e
    LEFT JOIN paper_documents p ON p.id = e.paper_id
    WHERE ${clauses.join(' AND ')}
    ORDER BY COALESCE(p.created_at, '') DESC, e.is_primary DESC, e.created_at ASC
    LIMIT ?
  `).all(...params, size);

  const items = rows.map(toDto);
  return {
    ok: true,
    primary: items.find((item) => item.isPrimary) || null,
    items: items.filter((item) => !item.isPrimary),
    total,
    truncated: total > size,
  };
}

// 例句按「单词」跨词库共享：某卡自身没有像样的例句时，取同词其它卡片/例句表里最合适的一句。
// 用于卡片「例句」主展示区，解决「考研里加了例句，四级同词仍只显示单词」的问题。
const SENTENCE_MIN_WORDS = 3;
function looksLikeSentence(text) {
  const t = String(text || '').trim();
  if (!t || !/[A-Za-z]/.test(t)) return false;
  const words = t.split(/\s+/).filter(Boolean);
  return words.length >= SENTENCE_MIN_WORDS;
}

function sharedExample({ focusKey: key = '', cardId = '' } = {}) {
  const target = db();
  let focusKey = makeFocusKey(String(key || ''));
  if (!focusKey && cardId) {
    const card = target.prepare('SELECT focus_en FROM translation_cards WHERE id = ?').get(String(cardId));
    if (card && card.focus_en) focusKey = makeFocusKey(card.focus_en);
  }
  if (!focusKey) return null;
  // 1) 例句表里被标记为 primary 的例句
  try {
    const primary = target.prepare(`
      SELECT text FROM paper_examples
      WHERE focus_key = ? AND is_deleted = 0 AND is_primary = 1 AND COALESCE(text, '') <> ''
      ORDER BY COALESCE(created_at, '') DESC LIMIT 1
    `).get(focusKey);
    if (primary && looksLikeSentence(primary.text)) {
      return { text: String(primary.text).trim(), zh: '', source: 'example' };
    }
  } catch { /* 忽略 */ }
  // 2) 该词「所有卡片」里挑一句最完整的作规范例句（按单词统一数据：任何词库打开都显示同一句，
  //    不再各库各显示一张卡自己的句子，也不加“同词例句/来自某个库”之类标记）
  try {
    const rows = target.prepare(`
      SELECT answer_en, prompt_zh FROM translation_cards
      WHERE (focus_key = ? OR lemma = ?)
        AND COALESCE(deleted_at, '') = '' AND COALESCE(answer_en, '') <> ''
    `).all(focusKey, focusKey);
    let best = null;
    for (const row of rows) {
      const text = String(row.answer_en || '').trim();
      if (!looksLikeSentence(text)) continue;
      // 确定性选择：取最长一句；等长时按字典序，保证各词库/多次打开结果完全一致
      if (!best || text.length > best.text.length || (text.length === best.text.length && text < best.text)) {
        best = { text, zh: String(row.prompt_zh || '').trim() };
      }
    }
    if (best) return { ...best, source: 'card' };
  } catch { /* 忽略 */ }
  return null;
}

function link({ exampleId, setPrimary = true } = {}) {
  const target = db();
  const example = target.prepare('SELECT * FROM paper_examples WHERE id = ? AND is_deleted = 0').get(String(exampleId || ''));
  if (!example) return { ok: false, code: 'E-PAPER-701' };
  if (setPrimary) {
    target.transaction(() => {
      target.prepare('UPDATE paper_examples SET is_primary = 0, updated_at = ? WHERE focus_key = ? AND is_deleted = 0')
        .run(nowIso(), example.focus_key);
      target.prepare('UPDATE paper_examples SET is_primary = 1, updated_at = ? WHERE id = ?').run(nowIso(), example.id);
    })();
  }
  return { ok: true, exampleId: example.id, isPrimary: Boolean(setPrimary) };
}

function remove({ exampleId } = {}) {
  const target = db();
  const example = target.prepare('SELECT * FROM paper_examples WHERE id = ?').get(String(exampleId || ''));
  if (!example) return { ok: false, code: 'E-PAPER-701' };
  let nextPrimary = null;
  target.transaction(() => {
    target.prepare('UPDATE paper_examples SET is_deleted = 1, is_primary = 0, updated_at = ? WHERE id = ?').run(nowIso(), example.id);
    if (Number(example.is_primary) === 1) {
      const candidate = target.prepare(`
        SELECT id FROM paper_examples WHERE focus_key = ? AND is_deleted = 0
        ORDER BY created_at DESC LIMIT 1
      `).get(example.focus_key);
      if (candidate) {
        target.prepare('UPDATE paper_examples SET is_primary = 1, updated_at = ? WHERE id = ?').run(nowIso(), candidate.id);
        nextPrimary = candidate.id;
      }
    }
  })();
  return { ok: true, exampleId: example.id, nextPrimaryId: nextPrimary };
}

function relinkByFocus() {
  const target = db();
  const orphans = target.prepare(`
    SELECT id, focus_key FROM paper_examples
    WHERE is_deleted = 0 AND (card_id IS NULL OR card_id = '')
  `).all();
  let linked = 0;
  const update = target.prepare('UPDATE paper_examples SET card_id = ?, updated_at = ? WHERE id = ?');
  for (const example of orphans) {
    const card = target.prepare(`
      SELECT id FROM translation_cards
      WHERE lemma = ? AND COALESCE(deleted_at, '') = '' AND COALESCE(legacy, 0) = 0
      ORDER BY created_at ASC LIMIT 1
    `).get(example.focus_key);
    if (!card) continue;
    update.run(card.id, nowIso(), example.id);
    linked += 1;
  }
  return { ok: true, linked, orphanCount: orphans.length - linked };
}

function updateExample({ exampleId, text, translation, blankStart, blankEnd, altAnswers } = {}) {
  const target = db();
  const example = target.prepare('SELECT * FROM paper_examples WHERE id = ? AND is_deleted = 0').get(String(exampleId || ''));
  if (!example) return { ok: false, code: 'E-PAPER-701', message: '例句不存在' };
  const sets = [];
  const params = [];
  if (typeof text === 'string' && text.trim()) {
    const cleaned = cleanExample(text);
    sets.push('text = ?', 'text_hash = ?', 'truncated = ?');
    params.push(cleaned.text, textHash(cleaned.text), cleaned.truncated);
  }
  if (typeof translation === 'string') {
    sets.push('translation = ?');
    params.push(translation.slice(0, MAX_TEXT));
  }
  const start = Number(blankStart);
  const end = Number(blankEnd);
  if (Number.isFinite(start) && Number.isFinite(end) && end > start && start >= 0) {
    sets.push('blank_start = ?', 'blank_end = ?', "blank_source = 'manual'");
    params.push(start, end);
  }
  if (Array.isArray(altAnswers)) {
    const clean = altAnswers.map((item) => String(item).trim()).filter(Boolean).slice(0, 8);
    sets.push('alt_answers = ?');
    params.push(JSON.stringify(clean));
  }
  if (!sets.length) return { ok: true, exampleId: example.id, example: toDto(example) };
  sets.push('updated_at = ?');
  params.push(nowIso(), example.id);
  try {
    target.prepare(`UPDATE paper_examples SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  } catch (error) {
    return { ok: false, code: 'E-PAPER-702', message: (error && error.message) || '更新例句失败' };
  }
  const fresh = target.prepare('SELECT * FROM paper_examples WHERE id = ?').get(example.id);
  return { ok: true, exampleId: example.id, example: toDto(fresh) };
}

function addExample({ cardId = '', focus = '', text = '', translation = '' } = {}) {
  const focusText = String(focus || '').trim();
  if (!focusText) return { ok: false, code: 'E-PAPER-701', message: '缺少词条' };
  const created = upsert({ cardId, focus: focusText, example: text, origin: 'manual' });
  if (!created.ok) return created;
  if (typeof translation === 'string' && translation.trim()) {
    updateExample({ exampleId: created.exampleId, translation });
  }
  const fresh = db().prepare('SELECT * FROM paper_examples WHERE id = ?').get(created.exampleId);
  return { ok: true, exampleId: created.exampleId, example: fresh ? toDto(fresh) : null };
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

async function suggestAlt({ exampleId, requestId, settings } = {}) {
  const target = db();
  const example = target.prepare('SELECT * FROM paper_examples WHERE id = ? AND is_deleted = 0').get(String(exampleId || ''));
  if (!example) return { ok: false, code: 'E-PAPER-701', message: '例句不存在' };
  let status = { available: false };
  try { status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false }; } catch { status = { available: false }; }
  if (!status.available || !ctx.aiComplete) {
    return { ok: false, code: 'E-QUIZ-AI-001', message: '未配置 AI，请手动填写同义答案' };
  }
  const card = example.card_id
    ? target.prepare('SELECT id, focus_en, hint_zh, prompt_zh FROM translation_cards WHERE id = ?').get(example.card_id)
    : null;
  const text = String(example.text || '').slice(0, 300);
  const start = Number(example.blank_start);
  const end = Number(example.blank_end);
  const blanked = Number.isFinite(start) && Number.isFinite(end) && end > start && start >= 0
    ? text.slice(start, end)
    : (card?.focus_en || '');
  const system = '你是英语教师。基于例句与其中被挖空的表达，给出不超过 5 个同义替换表达（与挖空处词性、含义一致，可直接替换进句子且语法通顺）。只输出 JSON：{"candidates":[{"text":"...","reason":"简要理由"}]}；不要输出其它文字。';
  const user = JSON.stringify({
    sentence: text,
    blank: blanked,
    chinese: (card && (card.hint_zh || card.prompt_zh)) || example.translation || '',
  });
  let content = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
    const result = await ctx.aiComplete({ system, messages: [{ role: 'user', content: user }], maxTokens: 500, fast: true, signal, requestId, settings });
    if (result && result.success === false) return { ok: false, code: 'E-QUIZ-AI-002', message: result.error || 'AI 生成失败' };
    content = String((result && result.content) || '');
  } catch (error) {
    return { ok: false, code: 'E-QUIZ-AI-003', message: (error && error.message) || 'AI 生成失败' };
  }
  const parsed = extractJson(content);
  const raw = parsed && Array.isArray(parsed.candidates) ? parsed.candidates : [];
  const seen = new Set([String(blanked || '').toLowerCase()]);
  const candidates = [];
  for (const item of raw) {
    const value = String((item && item.text) || '').trim();
    const key = value.toLowerCase();
    if (!value || value.length > 60 || seen.has(key)) continue;
    seen.add(key);
    candidates.push({ text: value, reason: String((item && item.reason) || '').slice(0, 60) });
    if (candidates.length >= 5) break;
  }
  if (!candidates.length) return { ok: false, code: 'E-QUIZ-AI-004', message: 'AI 未给出可用候选，请重试或手动填写' };
  return { ok: true, blank: blanked, candidates, needConfirm: true };
}

/** AI 为单词/短语生成一句英文例句（含中文翻译），用于录入时无现成例句的兜底。 */
async function generateExample({ focusEn, hintZh, requestId, settings } = {}) {
  const focus = String(focusEn || '').trim();
  if (!focus) return { ok: false, code: 'E-PAPER-710', message: '缺少单词' };
  let status = { available: false };
  try { status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false }; } catch { status = { available: false }; }
  if (!status.available || !ctx.aiComplete) {
    return { ok: false, code: 'E-PAPER-AI-001', message: '未配置 AI，请手动填写例句' };
  }
  const system = '你是英语教师。请为给定单词或短语造一句自然、地道、适合四六级的英文例句，并给出中文翻译，务必在句中体现该词。只输出 JSON：{"exampleEn":"...","exampleZh":"..."}，不要输出其它文字。';
  const user = JSON.stringify({ word: focus, meaning: String(hintZh || '').slice(0, 120) });
  let content = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(20000) : undefined;
    const result = await ctx.aiComplete({ system, messages: [{ role: 'user', content: user }], maxTokens: 400, fast: true, signal, requestId, settings });
    if (result && result.success === false) return { ok: false, code: 'E-PAPER-AI-002', message: result.error || 'AI 生成失败' };
    content = String((result && result.content) || '');
  } catch (error) {
    return { ok: false, code: 'E-PAPER-AI-003', message: (error && error.message) || 'AI 生成失败' };
  }
  const parsed = extractJson(content) || {};
  const exampleEn = String(parsed.exampleEn || parsed.example || '').trim();
  const exampleZh = String(parsed.exampleZh || parsed.translation || '').trim();
  if (!exampleEn || exampleEn.length < 8) return { ok: false, code: 'E-PAPER-AI-004', message: 'AI 未给出有效例句，请重试' };
  return { ok: true, exampleEn, exampleZh };
}

/** AI 判断单词分类：生词(new) / 写作词汇(writing) / 词组(phrase)。 */
async function suggestCategory({ focusEn, hintZh, requestId, settings } = {}) {
  const focus = String(focusEn || '').trim();
  if (!focus) return { ok: false, code: 'E-PAPER-720', message: '缺少单词' };
  let status = { available: false };
  try { status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false }; } catch { status = { available: false }; }
  if (!status.available || !ctx.aiComplete) {
    return { ok: false, code: 'E-PAPER-AI-011', message: '未配置 AI，请手动选择分类' };
  }
  const system = '你是英语词汇助教。请判断给定词条最适合的分类型：多词组成的搭配/短语→"phrase"（词组）；可用于作文的高分表达→"writing"（写作词汇）；其余单词→"new"（生词）。只输出 JSON：{"category":"new|writing|phrase","reason":"20字内理由"}，不要输出其它文字。';
  const user = JSON.stringify({ word: focus, meaning: String(hintZh || '').slice(0, 120) });
  let content = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined;
    const result = await ctx.aiComplete({ system, messages: [{ role: 'user', content: user }], maxTokens: 200, fast: true, signal, requestId, settings });
    if (result && result.success === false) return { ok: false, code: 'E-PAPER-AI-012', message: result.error || 'AI 分类失败' };
    content = String((result && result.content) || '');
  } catch (error) {
    return { ok: false, code: 'E-PAPER-AI-013', message: (error && error.message) || 'AI 分类失败' };
  }
  const parsed = extractJson(content) || {};
  let category = String(parsed.category || '').trim();
  if (!['new', 'writing', 'phrase'].includes(category)) {
    category = String(focus).trim().split(/\s+/).filter(Boolean).length > 1 ? 'phrase' : 'new';
  }
  return { ok: true, category, reason: String(parsed.reason || '').slice(0, 40) };
}

/**
 * AI 生成「避坑提醒」：点出易错/易混点（拼写、搭配、词性、与近义词辨析），
 * 供卡片编辑器的「避坑提醒」一键填充。只产出文本，不写库。
 */
async function suggestPitfall({ focusEn, hintZh, exampleEn, requestId, settings } = {}) {
  const focus = String(focusEn || '').trim();
  if (!focus) return { ok: false, code: 'E-PAPER-730', message: '缺少单词' };
  let status = { available: false };
  try { status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false }; } catch { status = { available: false }; }
  if (!status.available || !ctx.aiComplete) {
    return { ok: false, code: 'E-PAPER-AI-021', message: '未配置 AI，请手动填写避坑提醒' };
  }
  const system = '你是英语老师。请针对给定词条，用一句中文点出考生最容易踩的坑：'
    + '拼写易错点、固定搭配/介词、词性误用，或与常见近义词/形近词的辨析。'
    + '要求简洁（30 字内）、具体、可操作；没有明显坑就指出最该记住的一个搭配。'
    + '只输出 JSON：{"pitfall":"一句中文提醒"}，不要输出其它文字。';
  const user = JSON.stringify({
    word: focus,
    meaning: String(hintZh || '').slice(0, 120),
    example: String(exampleEn || '').slice(0, 200),
  });
  let content = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(18000) : undefined;
    const result = await ctx.aiComplete({ system, messages: [{ role: 'user', content: user }], maxTokens: 220, fast: true, signal, requestId, settings });
    if (result && result.success === false) return { ok: false, code: 'E-PAPER-AI-022', message: result.error || 'AI 生成失败' };
    content = String((result && result.content) || '');
  } catch (error) {
    return { ok: false, code: 'E-PAPER-AI-023', message: (error && error.message) || 'AI 生成失败' };
  }
  const parsed = extractJson(content) || {};
  const pitfall = String(parsed.pitfall || parsed.tip || parsed.note || '').trim().slice(0, 200);
  if (!pitfall) return { ok: false, code: 'E-PAPER-AI-024', message: 'AI 未给出有效提醒，请重试' };
  return { ok: true, pitfall };
}

module.exports = {
  upsert,
  attachToCards,
  list,
  sharedExample,
  link,
  remove,
  updateExample,
  addExample,
  suggestAlt,
  generateExample,
  suggestCategory,
  suggestPitfall,
  relinkByFocus,
  attach,
};
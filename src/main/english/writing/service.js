'use strict';
/**
 * 写作模块数据域：写作词汇标记（分类 / 备注 / 可选入库）→ 真题卷阅读同款的标记体验。
 *
 * 只写 writing_marks；卡片、星标、词库全部复用翻译复习数据域的通用接口：
 *   - translationReview.addCardFromPaper()：建卡入词库（必填中文释义，按 deckName 建/复用词库夹）
 *   - translationReview.setCardStar()：星标写入 starred_at（进「积累本」）
 * 本文件禁止写复习 / 练习记录表。
 */
const crypto = require('crypto');
const { ensureWritingSchema } = require('./migrate.js');

const WRITING_DECK = '写作词汇';
const CATEGORY_LABELS = { new: '生词', rare: '熟词僻义', writing: '写作词汇' };
const ctx = { getDb: null, getSettings: null, aiStatus: null, aiComplete: null, dataTrash: null };

const CODES = {
  'E-WR-001': '缺少要标记的单词或短语',
  'E-WR-002': '请先填写中文释义再加入积累本',
  'E-WR-003': '写作标记不存在或已删除',
  'E-WR-004': '写作标记写入失败',
  'E-WR-101': '模板结构不完整',
  'E-WR-105': '中文覆盖不足，禁止直接导入',
  'E-WR-500': '写作服务异常',
};

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
  if (options.getSettings) ctx.getSettings = options.getSettings;
  if (options.aiStatus) ctx.aiStatus = options.aiStatus;
  if (options.aiComplete) ctx.aiComplete = options.aiComplete;
  if (options.dataTrash) ctx.dataTrash = options.dataTrash;
}

function db() {
  if (!ctx.getDb) throw new Error('写作服务尚未初始化');
  const target = ctx.getDb();
  ensureWritingSchema(target);
  return target;
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function trim(value) {
  return String(value == null ? '' : value).trim();
}

function fail(code, message) {
  return { ok: false, code, message: message || CODES[code] || code };
}

/** 同词已有未删的 phrase 卡：跨词库复用，避免重复建卡 */
function findExistingCard(target, focus) {
  return target.prepare(`
    SELECT id, deck_id FROM translation_cards
    WHERE lower(focus_en) = lower(?) AND sense_key = 'default' AND card_kind = 'phrase'
      AND deck_id IN (SELECT id FROM translation_decks WHERE name = ? AND subject = '英语')
      AND COALESCE(deleted_at, '') = '' AND COALESCE(legacy, 0) = 0
    ORDER BY created_at ASC
    LIMIT 1
  `).get(focus, WRITING_DECK);
}

function deckInfoOf(target, cardId) {
  if (!cardId) return null;
  return target.prepare(`
    SELECT d.id, d.name FROM translation_cards c
    JOIN translation_decks d ON d.id = c.deck_id
    WHERE c.id = ?
  `).get(cardId) || null;
}

function sourceRefOf(essayRef, sentenceLabel) {
  const parts = [trim(essayRef), trim(sentenceLabel)].filter(Boolean);
  return parts.length ? `写作·${parts.join(' · ')}` : '写作';
}

function categoryOf(value, fallback = 'writing') {
  if (CATEGORY_LABELS[value]) return value;
  return CATEGORY_LABELS[fallback] ? fallback : 'writing';
}

/** 标记一个写作词汇/词组：可选同时建卡（写作词汇）→ 进积累本 → 记录出处 */
function addWord({
  focusEn, hintZh, exampleEn, sourceKind = 'sentence', sourceId = '',
  essayRef = '', sentenceLabel = '', note = '', category = 'writing', addToDeck = true,
} = {}) {
  const focus = trim(focusEn);
  if (!focus) return fail('E-WR-001');
  const cat = categoryOf(category);
  const toDeck = addToDeck !== false;
  const hint = trim(hintZh);
  // 与阅读标记一致：只有「同时加入词库」才必须填中文释义
  if (toDeck && !hint) return fail('E-WR-002');
  const example = trim(exampleEn) || focus;
  const materialTag = trim(essayRef) || '写作';

  const target = db();
  const translationReview = require('../../translationReview.js');

  try {
    return target.transaction(() => {
      let cardId = null;
      let deck = null;
      let created = false;

      if (toDeck) {
        const card = findExistingCard(target, focus);
        cardId = card?.id;
        if (!cardId) {
          const result = translationReview.addCardFromPaper({
            deckName: WRITING_DECK,
            focusEn: focus,
            hintZh: hint,
            exampleEn: example,
            category: cat,
            tag: materialTag,
            note: trim(note),
            sourceRef: sourceRefOf(essayRef, sentenceLabel),
            origin: 'user',
            sourceType: 'writing',
          });
          if (!result || !result.cardId) return fail('E-WR-004');
          cardId = result.cardId;
          created = !result.duplicate;
        }
        translationReview.setCardStar({ cardId, starred: true });
        // 多标签：把本篇写作资料名追加到卡片标签
        try { translationReview.appendCardTag({ cardId, tag: materialTag }); } catch { /* ignore */ }
        deck = deckInfoOf(target, cardId);
      }

      // 同词、同出处重复点击：不重复插入，只更新分类 / 备注 / 入库状态
      const dup = target.prepare(`
        SELECT id, card_id FROM writing_marks
        WHERE focus_en = ? COLLATE NOCASE
          AND COALESCE(essay_ref, '') = ?
          AND COALESCE(sentence_label, '') = ?
          AND is_deleted = 0
        LIMIT 1
      `).get(focus, trim(essayRef), trim(sentenceLabel));
      if (dup) {
        target.prepare(`
          UPDATE writing_marks SET category = ?, note = ?, card_id = COALESCE(NULLIF(card_id, ''), ?),
            updated_at = ? WHERE id = ?
        `).run(cat, trim(note) || null, cardId, nowIso(), dup.id);
        return {
          ok: true, cardId: cardId || dup.card_id || null, markId: dup.id, deck,
          starred: Boolean(cardId), created: false, duplicateMark: true, toDeck,
        };
      }

      const id = makeId('wmark');
      const now = nowIso();
      target.prepare(`
        INSERT INTO writing_marks
          (id, focus_en, context_en, source_kind, source_id, essay_ref, sentence_label,
           category, card_id, note, is_deleted, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(
        id, focus, example, trim(sourceKind) || 'sentence',
        trim(sourceId) || null, trim(essayRef) || null, trim(sentenceLabel) || null,
        cat, cardId, trim(note) || null, now, now,
      );

      return { ok: true, cardId, markId: id, deck, starred: Boolean(cardId), created, duplicateMark: false, toDeck };
    })();
  } catch (error) {
    if (error?.code && CODES[error.code]) return fail(error.code, error.message);
    if (error?.code && String(error.code).startsWith('E-')) return { ok: false, code: error.code, message: error.message || '' };
    return fail('E-WR-004', error?.message || '');
  }
}

/** 已标记但未入库的词：补中文释义后加入词库 / 积累本（对齐阅读标记的「加入词库」） */
function addMarkToDeck({ markId, hintZh, note, category } = {}) {
  const target = db();
  const mark = target.prepare('SELECT * FROM writing_marks WHERE id = ? AND is_deleted = 0').get(trim(markId));
  if (!mark) return fail('E-WR-003');
  const hint = trim(hintZh);
  if (!hint) return fail('E-WR-002');
  const cat = categoryOf(category, mark.category);
  const materialTag = trim(mark.essay_ref) || '写作';
  const translationReview = require('../../translationReview.js');

  try {
    return target.transaction(() => {
      let cardId = trim(mark.card_id);
      let duplicate = false;

      if (cardId) {
        const alive = target.prepare(
          "SELECT id FROM translation_cards WHERE id = ? AND COALESCE(deleted_at, '') = ''",
        ).get(cardId);
        if (alive) {
          translationReview.setCardStar({ cardId, starred: true });
          try { translationReview.appendCardTag({ cardId, tag: materialTag }); } catch { /* ignore */ }
          return { ok: true, cardId, deck: deckInfoOf(target, cardId), duplicate: false, alreadyLinked: true };
        }
        cardId = '';
      }

      const existing = findExistingCard(target, mark.focus_en);
      if (existing) {
        cardId = existing.id;
        duplicate = true;
      } else {
        const result = translationReview.addCardFromPaper({
          deckName: WRITING_DECK,
          focusEn: mark.focus_en,
          hintZh: hint,
          exampleEn: trim(mark.context_en) || mark.focus_en,
          category: cat,
          tag: materialTag,
          note: trim(note) || trim(mark.note),
          sourceRef: sourceRefOf(mark.essay_ref, mark.sentence_label),
          origin: 'user',
          sourceType: 'writing',
        });
        if (!result || !result.cardId) return fail('E-WR-004');
        cardId = result.cardId;
        duplicate = Boolean(result.duplicate);
      }

      translationReview.setCardStar({ cardId, starred: true });
      try { translationReview.appendCardTag({ cardId, tag: materialTag }); } catch { /* ignore */ }
      const deck = deckInfoOf(target, cardId);
      target.prepare(
        'UPDATE writing_marks SET card_id = ?, category = ?, note = ?, updated_at = ? WHERE id = ?',
      ).run(cardId, cat, trim(note) || trim(mark.note) || null, nowIso(), mark.id);

      return { ok: true, cardId, deck, duplicate, alreadyLinked: false };
    })();
  } catch (error) {
    if (error?.code && CODES[error.code]) return fail(error.code, error.message);
    if (error?.code && String(error.code).startsWith('E-')) return { ok: false, code: error.code, message: error.message || '' };
    return fail('E-WR-004', error?.message || '');
  }
}

/** 当前写作标记列表（含卡片释义 / 星标 / 出处） */
function listMarks() {
  const target = db();
  const rows = target.prepare(`
    SELECT w.*, c.hint_zh, c.starred_at, c.deleted_at AS card_deleted_at
    FROM writing_marks w
    LEFT JOIN translation_cards c ON c.id = w.card_id
    WHERE w.is_deleted = 0
    ORDER BY w.created_at DESC
  `).all();
  return {
    ok: true,
    marks: rows.map((row) => ({
      id: row.id,
      focusEn: row.focus_en,
      contextEn: row.context_en || '',
      sourceKind: row.source_kind,
      sourceId: row.source_id || '',
      essayRef: row.essay_ref || '',
      sentenceLabel: row.sentence_label || '',
      category: row.category,
      cardId: row.card_id || '',
      hintZh: row.hint_zh || '',
      note: row.note || '',
      starred: Boolean(row.starred_at),
      cardDeleted: Boolean(row.card_deleted_at),
      createdAt: row.created_at,
    })),
  };
}

/** 取消标记：无 paper_marks / writing_marks 其它引用时软删卡片 */
function removeWord({ markId } = {}) {
  const target = db();
  const id = trim(markId);
  if (!id) return fail('E-WR-003');
  const mark = target.prepare('SELECT * FROM writing_marks WHERE id = ? AND is_deleted = 0').get(id);
  if (!mark) return fail('E-WR-003');

  let cardRemoved = false;
  target.transaction(() => {
    const now = nowIso();
    target.prepare('UPDATE writing_marks SET is_deleted = 1, updated_at = ? WHERE id = ?').run(now, id);

    const cardId = trim(mark.card_id);
    if (!cardId) return;

    let paperRefs = 0;
    try {
      paperRefs = Number(target.prepare(
        'SELECT COUNT(*) AS n FROM paper_marks WHERE card_id = ? AND is_deleted = 0',
      ).get(cardId)?.n) || 0;
    } catch {
      paperRefs = 0; // 未启用真题卷表时视为 0
    }
    const writingRefs = Number(target.prepare(
      'SELECT COUNT(*) AS n FROM writing_marks WHERE card_id = ? AND is_deleted = 0',
    ).get(cardId)?.n) || 0;

    if (paperRefs + writingRefs === 0) {
      target.prepare(
        "UPDATE translation_cards SET deleted_at = ?, updated_at = ? WHERE id = ? AND COALESCE(deleted_at, '') = ''",
      ).run(now, now, cardId);
      try {
        target.prepare('UPDATE paper_examples SET is_deleted = 1, updated_at = ? WHERE card_id = ?').run(now, cardId);
      } catch {
        /* 写作卡通常没有 paper_examples，忽略 */
      }
      cardRemoved = true;
    }
  })();

  return { ok: true, markId: id, cardId: mark.card_id || null, cardRemoved };
}

// ---------------- 模板导入（writing_templates） ----------------

const TEMPLATE_SYSTEM_PROMPT = `你是四六级写作讲义结构化助手。请把用户给的写作模板讲义转成严格 JSON（只输出 JSON，不要解释、不要代码块）。
结构：
{"title":"模板名","subtitle":"一句话副标题","summary":"骨架摘要","questionType":"dual|importance|social_change|tech_app|custom","examLevel":"四级 / 六级","themeColor":"#4f7cff","blocks":[{"seg":1,"role":"开头","intent":"这段干什么"}],"sentences":[{"block":1,"seq":1,"functionTag":"时代背景","advanced":"高级英文句(可含【替换位】)","standard":"稳妥版","basic":"小白版","zh":"中文","tips":["要点"],"slotsUsed":["X"]}],"slots":[{"key":"X","role":"填什么","required":true,"valueType":"名词短语"}],"demo":{"topicTitle":"示例话题","promptZh":"题目或中文提示","keywords":["关键词"],"typeLabel":"题型","mapping":{"X":"示例值"}},"slotExamples":[{"label":"话题","values":{"X":"值"}}],"goldQuotes":[{"label":"主题分类名","en":"英文金句","zh":"中文金句"}]}
要求：句子尽量保留原文；缺分档时 standard/basic 可复用 advanced；替换位用【名称】标在 advanced 里；sentences 至少 5 句；能识别出的真题/范文都放进 demo 与 slotExamples；讲义里有按主题分类的金句库 / 结尾句备选（如「责任和理想 / 知识与行动 / 身心健康 / 经济繁荣」各配一句）时，逐条放进 goldQuotes，label 用主题名，不要合并或遗漏。`;

function parseJsonLoose(text) {
  if (!text) return null;
  try {
    let value = String(text).trim();
    value = value.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
    const start = value.indexOf('{');
    const end = value.lastIndexOf('}');
    if (start >= 0 && end > start) value = value.slice(start, end + 1);
    return JSON.parse(value);
  } catch {
    return null;
  }
}

const PLACEHOLDER_RE = /【([^】]+)】/g;

/** 把 [X] / ［X］ / <X> / ___ 统一成 【X】/【空位N】 */
function normalizePlaceholders(text) {
  let value = String(text || '');
  value = value.replace(/\[([^\[\]]{1,40})\]/g, '【$1】');
  value = value.replace(/［([^［］]{1,40})］/g, '【$1】');
  value = value.replace(/<([^<>]{1,40})>/g, '【$1】');
  let blank = 0;
  value = value.replace(/_{2,}/g, () => `【空位${blank += 1}】`);
  return value;
}

function collectPlaceholders(text) {
  const source = String(text || '');
  const keys = [];
  const re = new RegExp(PLACEHOLDER_RE.source, 'g');
  let match = re.exec(source);
  while (match) {
    const key = trim(match[1]);
    if (key && !keys.includes(key)) keys.push(key);
    match = re.exec(source);
  }
  return keys;
}

function normalizeTemplate(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const title = trim(raw.title);
  if (!title) return null;
  const rawSentences = Array.isArray(raw.sentences) ? raw.sentences : [];
  const sentences = rawSentences
    .filter((item) => item && trim(item.advanced))
    .map((item, index) => {
      const advanced = normalizePlaceholders(trim(item.advanced));
      const standard = normalizePlaceholders(trim(item.standard) || advanced);
      const basic = normalizePlaceholders(trim(item.basic) || standard);
      const declared = Array.isArray(item.slotsUsed) ? item.slotsUsed.map(trim).filter(Boolean) : [];
      const detected = collectPlaceholders(advanced);
      return {
        id: trim(item.id) || `sent_${index + 1}`,
        block: Number(item.block) || 1,
        seq: Number(item.seq) || index + 1,
        functionTag: trim(item.functionTag) || '功能句',
        advanced,
        standard,
        basic,
        zh: trim(item.zh),
        tips: Array.isArray(item.tips) ? item.tips.map(trim).filter(Boolean) : [],
        slotsUsed: [...new Set([...declared, ...detected])],
      };
    });
  if (!sentences.length) return null;

  const segs = [...new Set(sentences.map((item) => item.block))];
  const blocks = Array.isArray(raw.blocks) && raw.blocks.length
    ? raw.blocks.map((item, index) => ({
      seg: Number(item.seg) || index + 1,
      role: trim(item.role) || '段落',
      intent: trim(item.intent),
    }))
    : segs.map((seg) => ({ seg, role: '段落', intent: '' }));

  const slotMap = new Map();
  (Array.isArray(raw.slots) ? raw.slots : []).forEach((item) => {
    const key = trim(item.key);
    if (!key) return;
    slotMap.set(key, {
      key,
      role: trim(item.role),
      required: Boolean(item.required),
      valueType: trim(item.valueType) || '名词短语',
    });
  });

  // 自动补全：句子里的挖空若没有对应 slot，自动生成
  const detectedKeys = new Set();
  sentences.forEach((sentence) => {
    collectPlaceholders(sentence.advanced).forEach((key) => detectedKeys.add(key));
  });
  detectedKeys.forEach((key) => {
    if (slotMap.has(key)) return;
    slotMap.set(key, { key, role: '自动识别的替换位', required: true, valueType: '名词短语' });
  });
  const slots = [...slotMap.values()];

  const slotExamples = (Array.isArray(raw.slotExamples) ? raw.slotExamples : [])
    .map((item) => {
      const out = {
        label: trim(item.label),
        values: item.values && typeof item.values === 'object' ? { ...item.values } : {},
      };
      // 中文对照（挖空卡片下方小字）：原样保留，导入丢失会导致整篇漏中文
      if (item.valuesZh && typeof item.valuesZh === 'object') {
        const valuesZh = {};
        Object.entries(item.valuesZh).forEach(([key, value]) => {
          const zh = trim(value);
          if (zh) valuesZh[key] = zh;
        });
        if (Object.keys(valuesZh).length) out.valuesZh = valuesZh;
      }
      return out;
    })
    .filter((item) => item.label);

  const demoRaw = raw.demo && typeof raw.demo === 'object' ? raw.demo : {};
  const demoMapping = demoRaw.mapping && typeof demoRaw.mapping === 'object' ? { ...demoRaw.mapping } : {};
  const demoMappingZh = demoRaw.mappingZh && typeof demoRaw.mappingZh === 'object' ? { ...demoRaw.mappingZh } : {};
  if (slotExamples[0]) {
    Object.entries(slotExamples[0].values || {}).forEach(([key, value]) => {
      if (demoMapping[key] === undefined) demoMapping[key] = value;
    });
    Object.entries(slotExamples[0].valuesZh || {}).forEach(([key, value]) => {
      if (demoMappingZh[key] === undefined) demoMappingZh[key] = value;
    });
  }
  const demo = {
    topicTitle: trim(demoRaw.topicTitle) || trim(raw.subtitle) || title,
    promptZh: trim(demoRaw.promptZh),
    keywords: Array.isArray(demoRaw.keywords) ? demoRaw.keywords.map(trim).filter(Boolean) : [],
    typeLabel: trim(demoRaw.typeLabel) || trim(raw.questionType) || '导入模板',
    mapping: demoMapping,
    mappingZh: demoMappingZh,
  };

  // 范文精读（含中文翻译）与真题清单（含中文题干）：导入时原样保留，丢了会整块漏中文
  const samples = (Array.isArray(raw.samples) ? raw.samples : [])
    .map((item) => ({
      title: trim(item.title),
      level: trim(item.level),
      en: trim(item.en),
      zh: trim(item.zh),
    }))
    .filter((item) => item.en || item.zh);

  const questions = (Array.isArray(raw.questions) ? raw.questions : [])
    .map((item) => ({
      label: trim(item.label),
      promptZh: trim(item.promptZh),
    }))
    .filter((item) => item.label);

  // 金句库（按主题分类的结尾句）：二元类模板的核心字段，丢了侧栏就没有主题分类
  const goldQuotes = (Array.isArray(raw.goldQuotes) ? raw.goldQuotes : [])
    .map((item) => ({
      label: trim(item.label),
      en: trim(item.en),
      zh: trim(item.zh),
    }))
    .filter((item) => item.label && item.en);

  return {
    id: trim(raw.id) || makeId('wtpl'),
    title,
    subtitle: trim(raw.subtitle),
    summary: trim(raw.summary),
    questionType: trim(raw.questionType) || 'custom',
    examLevel: trim(raw.examLevel) || '四级 / 六级',
    themeColor: trim(raw.themeColor) || '#4f7cff',
    blocks,
    sentences,
    slots,
    demo,
    slotExamples,
    samples,
    questions,
    goldQuotes,
  };
}

/** 已导入的模板列表（内置模板由前端常量提供，不入库） */
function listTemplates() {
  const target = db();
  const rows = target.prepare(
    'SELECT * FROM writing_templates WHERE is_deleted = 0 ORDER BY created_at ASC',
  ).all();
  const templates = rows.map((row) => {
    const payload = parseJsonLoose(row.payload_json);
    if (!payload) return null;
    return { ...payload, id: row.id, title: row.title, sourceDoc: row.source_doc || '', imported: true };
  }).filter(Boolean);
  return { ok: true, templates };
}

function importTemplate({ template, sourceDoc = '' } = {}) {
  const normalized = normalizeTemplate(template);
  if (!normalized) return fail('E-WR-101', '模板结构不完整：至少需要一个模板名和一句英文');
  // 硬门禁：中文覆盖 < 80% 直接拒绝入库，防止漏译模板混进逐句精讲
  const sentences = normalized.sentences || [];
  const missingZh = sentences.filter((item) => !trim(item.zh)).length;
  const coverage = sentences.length
    ? Math.round(((sentences.length - missingZh) / sentences.length) * 100)
    : 0;
  if (coverage < 80) {
    return fail('E-WR-105', `中文覆盖不足（${coverage}%）：${missingZh}/${sentences.length} 句缺中文翻译，请先补全 sentences[].zh 再导入`);
  }
  const quality = assessTemplate(normalized);
  normalized.quality = quality;
  normalized.missingZh = missingZh;
  const target = db();
  const now = nowIso();
  const existing = target.prepare('SELECT id FROM writing_templates WHERE id = ?').get(normalized.id);
  if (existing) {
    target.prepare(`
      UPDATE writing_templates SET title = ?, question_type = ?, source_doc = ?, payload_json = ?,
        updated_at = ?, is_deleted = 0 WHERE id = ?
    `).run(normalized.title, normalized.questionType, trim(sourceDoc) || null, JSON.stringify(normalized), now, normalized.id);
  } else {
    target.prepare(`
      INSERT INTO writing_templates
        (id, title, question_type, source_doc, is_builtin, payload_json, is_deleted, created_at, updated_at)
      VALUES (?, ?, ?, ?, 0, ?, 0, ?, ?)
    `).run(normalized.id, normalized.title, normalized.questionType, trim(sourceDoc) || null, JSON.stringify(normalized), now, now);
  }
  return { ok: true, template: normalized, quality, missingZh, coverage };
}

function deleteTemplate({ id } = {}) {
  const target = db();
  const templateId = trim(id);
  if (!templateId) return fail('E-WR-104', '缺少模板 id');
  const row = target.prepare('SELECT id, title, is_builtin FROM writing_templates WHERE id = ?').get(templateId);
  target.prepare('UPDATE writing_templates SET is_deleted = 1, updated_at = ? WHERE id = ?').run(nowIso(), templateId);
  // 删除即进回收站：人工编辑按同 id 覆盖保存，删除的版本仍可从回收站找回
  try {
    ctx.dataTrash?.pushItem?.({
      kind: 'writing-template',
      label: row?.title || templateId,
      detail: '人工编辑/导入模板',
      payload: { id: templateId },
    });
  } catch (error) {
    console.warn('[写作模板] 写入回收站失败:', error?.message || error);
  }
  return { ok: true, id: templateId };
}

/** 用平台 AI 把整段讲义文本解析成模板 JSON（返回后由前端预览、确认入库） */
async function parseTemplateText({ text } = {}) {
  const content = trim(text);
  if (!content) return fail('E-WR-102', '请先粘贴模板文本');
  let status = { available: false };
  try {
    status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false };
  } catch {
    status = { available: false };
  }
  if (!status.available || !ctx.aiComplete) {
    return fail('E-WR-AI-001', '未配置 AI，无法自动解析；可改为粘贴结构化的模板 JSON 导入。');
  }
  let output = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(60000)
      : undefined;
    const result = await ctx.aiComplete({
      system: TEMPLATE_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: content.slice(0, 16000) }],
      maxTokens: 4000,
      fast: false,
      signal,
    });
    if (result && result.success === false) return fail('E-WR-AI-002', result.error || 'AI 解析失败');
    output = String((result && result.content) || '');
  } catch (error) {
    return fail('E-WR-AI-002', error?.message || 'AI 解析失败');
  }
  const normalized = normalizeTemplate(parseJsonLoose(output));
  if (!normalized) return fail('E-WR-AI-003', 'AI 返回的结构无法识别，请改用粘贴 JSON 导入');
  // AI 漏译兜底：对没给 zh 的句子再补一轮翻译
  const backfill = await backfillZh(normalized);
  const quality = assessTemplate(normalized);
  normalized.quality = quality;
  return { ok: true, template: normalized, quality, backfill };
}

const ZH_BACKFILL_PROMPT = `你是四六级写作模板翻译助手。输入 JSON：{"sentences":[{"seq":1,"en":"英文句"}]}。
请把每句英文翻译成通顺的中文，【替换位】占位符原样保留（如【现象】不要翻译）。
只输出 JSON，不要解释、不要代码块：{"zh":[{"seq":1,"zh":"中文"}]}，seq 必须与输入一一对应。`;

/** 对缺中文（zh 为空）的句子批量补译：一次 AI 调用；AI 不可用或失败时静默返回，不阻断导入。 */
async function backfillZh(normalized) {
  if (!normalized || !Array.isArray(normalized.sentences)) return { filled: 0, requested: 0 };
  const missing = normalized.sentences.filter((item) => !trim(item.zh));
  if (!missing.length) return { filled: 0, requested: 0 };
  let status = { available: false };
  try {
    status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false };
  } catch {
    status = { available: false };
  }
  if (!status.available || !ctx.aiComplete) return { filled: 0, requested: missing.length, reason: 'ai-unavailable' };
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(60000)
      : undefined;
    const result = await ctx.aiComplete({
      system: ZH_BACKFILL_PROMPT,
      messages: [{
        role: 'user',
        content: JSON.stringify({
          sentences: missing.map((item) => ({ seq: item.seq, en: item.advanced })),
        }),
      }],
      maxTokens: Math.min(4000, 500 + missing.length * 150),
      fast: false,
      signal,
    });
    if (result && result.success === false) return { filled: 0, requested: missing.length, reason: result.error || 'ai-failed' };
    const parsed = parseJsonLoose(String((result && result.content) || ''));
    const rows = Array.isArray(parsed?.zh) ? parsed.zh : Array.isArray(parsed) ? parsed : [];
    const bySeq = new Map();
    rows.forEach((row) => {
      const zh = trim(row && row.zh);
      if (zh) bySeq.set(Number(row.seq), zh);
    });
    let filled = 0;
    normalized.sentences.forEach((item) => {
      if (trim(item.zh)) return;
      const zh = bySeq.get(Number(item.seq));
      if (zh) { item.zh = zh; filled += 1; }
    });
    return { filled, requested: missing.length };
  } catch (error) {
    return { filled: 0, requested: missing.length, reason: error?.message || 'ai-failed' };
  }
}

const WORD_HINT_PROMPT = `你是四六级英语词汇助手。输入一个英文单词或词组，以及它所在的例句。
请结合例句语境给出简洁中文释义：包含词性，控制在 24 个汉字内（如「v. 预料、预期」「n. 万灵药、万能对策」）。
只输出 JSON，不要解释、不要代码块：{"hintZh":"中文释义"}`;

/** AI 按例句语境补全中文释义；AI 不可用或失败时返回空串，由调用方决定降级策略 */
async function aiHintForWord(focus, example) {
  let status = { available: false };
  try {
    status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false };
  } catch {
    status = { available: false };
  }
  if (!status.available || !ctx.aiComplete) return '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(20000)
      : undefined;
    const result = await ctx.aiComplete({
      system: WORD_HINT_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify({ word: focus, example }) }],
      maxTokens: 200,
      fast: true,
      signal,
    });
    if (result && result.success === false) return '';
    const parsed = parseJsonLoose(String((result && result.content) || ''));
    return trim(parsed && parsed.hintZh);
  } catch {
    return '';
  }
}

/**
 * 一键加入积累本：中文释义没填时直接让 AI 按例句补全，再走 addWord 落库。
 * 不再要求用户先弹窗确认；AI 不可用/补全失败时返回 E-WR-AI-001，前端退回手动填写。
 */
async function addWordAuto({ hintZh, ...rest } = {}) {
  const hint = trim(hintZh);
  if (hint) {
    const result = addWord({ ...rest, hintZh: hint });
    return result.ok ? { ...result, hintZh: hint, aiFilled: false } : result;
  }
  const focus = trim(rest.focusEn);
  if (!focus) return fail('E-WR-001');
  const aiHint = await aiHintForWord(focus, trim(rest.exampleEn) || focus);
  if (!aiHint) return fail('E-WR-AI-001', 'AI 未配置或补全失败，请手动填写中文释义');
  const result = addWord({ ...rest, hintZh: aiHint });
  if (!result.ok) return result;
  return { ...result, hintZh: aiHint, aiFilled: true };
}

/** 从 .docx 的 word/document.xml 提取纯文本（base64 传入） */
function extractDocxText({ base64 } = {}) {
  try {
    const AdmZip = require('adm-zip');
    const buffer = Buffer.from(String(base64 || ''), 'base64');
    if (!buffer.length) return fail('E-WR-103', '文件为空');
    const zip = new AdmZip(buffer);
    const entry = zip.getEntry('word/document.xml');
    if (!entry) return fail('E-WR-103', '这个文件不是有效的 .docx');
    const xml = entry.getData().toString('utf8');
    const text = xml
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { ok: true, text };
  } catch (error) {
    return fail('E-WR-103', error?.message || 'docx 解析失败');
  }
}

/** 评估结构完整度：分数 + 问题清单 + 是否需要人工校对 */
function assessTemplate(template) {
  const issues = [];
  let score = 0;
  const sentences = template.sentences || [];
  if (template.title) score += 10; else issues.push('缺少模板名');
  if (sentences.length >= 5) score += 15; else issues.push(`句子偏少（${sentences.length} 句）`);
  const zhRatio = sentences.length ? sentences.filter((item) => item.zh).length / sentences.length : 0;
  if (zhRatio >= 0.8) score += 15;
  else issues.push(`中文覆盖不足（${Math.round(zhRatio * 100)}%）`);
  const tipRatio = sentences.length
    ? sentences.filter((item) => item.tips?.length).length / sentences.length
    : 0;
  if (tipRatio >= 0.5) score += 10;
  else if (tipRatio > 0) { score += 5; issues.push('部分句子缺要点讲解'); }
  else issues.push('缺少要点讲解');
  if (template.slots?.length) score += 15;
  else if (sentences.some((item) => item.slotsUsed?.length)) {
    score += 8;
    issues.push('替换位未显式列出（已自动补全）');
  } else issues.push('未识别到替换位');
  const slotKeys = new Set((template.slots || []).map((item) => item.key));
  let misaligned = 0;
  sentences.forEach((sentence) => (sentence.slotsUsed || []).forEach((key) => {
    if (!slotKeys.has(key)) misaligned += 1;
  }));
  if (misaligned === 0) score += 10; else issues.push(`有 ${misaligned} 处替换位未对齐`);
  const mappingKeys = Object.keys(template.demo?.mapping || {});
  if (mappingKeys.length) score += 15; else issues.push('示例映射为空，点挖空看不到内容');
  if (template.demo?.topicTitle) score += 5; else issues.push('缺少示例话题名');
  if (template.demo?.promptZh) score += 5;
  const critical = issues.some((item) => /句子偏少|中文覆盖不足|未识别到替换位|示例映射为空/.test(item));
  return { score: Math.min(100, score), issues, needsReview: critical };
}

/** AI 不可用 / 解析失败时的规则兜底：按行拆英文句，挖空自动识别（质量低，会提示校对） */
function parseTemplateByRule(text) {
  const content = String(text || '').trim();
  if (!content) return null;
  const isEnglish = (line) => /[A-Za-z]{3,}/.test(line) && line.length > 20;
  const lines = content.split(/\n+/).map(trim).filter(Boolean);
  const englishLines = lines.filter(isEnglish);
  if (!englishLines.length) return null;
  const title = lines.find((line) => !isEnglish(line) && line.length <= 40) || '导入模板';
  const sentences = [];
  let block = 1;
  let seq = 1;
  for (const line of lines) {
    if (/^(第一段|开头|引言)/.test(line)) { block = 1; continue; }
    if (/^(第二段|主体)/.test(line)) { block = 2; continue; }
    if (/^(第三段|结尾|结论)/.test(line)) { block = 3; continue; }
    if (!isEnglish(line)) continue;
    const advanced = normalizePlaceholders(line);
    sentences.push({
      block,
      seq: seq++,
      functionTag: '自动识别',
      advanced,
      standard: advanced,
      basic: advanced,
      zh: '',
      tips: [],
      slotsUsed: collectPlaceholders(advanced),
    });
  }
  if (!sentences.length) return null;
  return normalizeTemplate({
    id: makeId('wtpl'),
    title,
    subtitle: '规则兜底导入',
    summary: '由规则从纯文本粗略拆分，建议校对',
    questionType: 'custom',
    examLevel: '四级 / 六级',
    blocks: [
      { seg: 1, role: '开头', intent: '自动识别' },
      { seg: 2, role: '主体', intent: '自动识别' },
      { seg: 3, role: '结尾', intent: '自动识别' },
    ],
    sentences,
    slots: [],
    demo: { topicTitle: title, promptZh: '', keywords: [], typeLabel: '规则导入', mapping: {} },
    slotExamples: [],
  });
}

/** 一键自动导入：JSON → AI → 规则兜底；高置信度直接入库，低置信度返回草稿供校对 */
async function autoImport({ text, sourceDoc = '' } = {}) {
  const content = trim(text);
  if (!content) return fail('E-WR-102', '请先粘贴模板文本');
  let template = null;
  let via = 'json';

  if (content.startsWith('{')) {
    template = normalizeTemplate(parseJsonLoose(content));
    via = 'json';
  }
  if (!template) {
    let status = { available: false };
    try {
      status = (ctx.aiStatus ? ctx.aiStatus(ctx.getSettings ? ctx.getSettings() : null) : null) || { available: false };
    } catch {
      status = { available: false };
    }
    if (status.available && ctx.aiComplete) {
      const parsed = await parseTemplateText({ text: content });
      if (parsed.ok) { template = parsed.template; via = 'ai'; }
    }
  }
  if (!template) {
    template = parseTemplateByRule(content);
    via = 'rule';
  }
  if (!template) return fail('E-WR-AI-004', '无法从该文本识别出模板结构');

  // 缺中文自动补译（JSON / AI / 规则三条路径统一兜底），补完重新评估质量
  const backfill = await backfillZh(template);
  const quality = assessTemplate(template);
  template.quality = quality;
  if (!quality.needsReview) {
    const saved = importTemplate({ template, sourceDoc });
    if (saved.ok) return { ok: true, imported: true, via, template: saved.template, quality, backfill };
  }
  return { ok: true, imported: false, via, template, quality, backfill };
}

// ---------------- 资料阅读器（通用讲义结构化 + 导入） ----------------
// 讲义 ≠ 作文模板：它可能是词组速查、技巧讲解、批改报告等「非句序」结构。
// structurizeMaterial 用通用规则把任意纯文本拆成 heading / pair / para / note / bilingual 块，
// 前端 WritingMaterialView 按块渲染，并对英文块提供「跟打」逐字符反馈，融入项目特色机制。

function hasCJK(text) { return /[\u4e00-\u9fa5]/.test(String(text || '')); }
function isLatinOnly(text) {
  const value = String(text || '');
  return /[A-Za-z]/.test(value) && !hasCJK(value);
}

const MATERIAL_NOTE_RE = /^(注意|说明|例句|例子|低级写法|低分写法|低端写法|错误写法|高级处理|更高级|用法|提示|修改|分析|标签|综合评分|语言|内容|结构|审题|思路|考试类型|作文类型)\s*[:：]/;
const MATERIAL_REPORT_SECTION_RE = /^(作文批改报告|批改诊断|整体评价|逻辑与结构分析|逐句批改|全文升级版|学生原文|作文题目)/;

function materialLines(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/\u00a0/g, ' ').trim())
    .filter((line) => line && !/^\[第\d+页\]$/.test(line) && !/^\d{1,3}$/.test(line));
}

/** 识别标题：返回层级（2/3），0 表示不是标题 */
function materialHeadingLevel(line) {
  const text = line.trim();
  if (text.length > 60) return 0;
  if (/^第[一二三四五六七八九十百零两]+[组类篇部章节]/.test(text)) return 2;
  if (/^[一二三四五六七八九十]+、/.test(text)) return 2;
  if (MATERIAL_REPORT_SECTION_RE.test(text) && text.length <= 24) return 2;
  if (/^\d+\.\s*/.test(text) && hasCJK(text) && text.length <= 42) return 3;
  return 0;
}

/** 通用「散文体」讲义（翻译焚诀 / plus）：标题 + 中英对照 + 段落 + 要点 */
function structurizeProse(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const level = materialHeadingLevel(line);
    if (level) { blocks.push({ type: 'heading', level, text: line }); i += 1; continue; }
    if (MATERIAL_NOTE_RE.test(line)) { blocks.push({ type: 'note', text: line }); i += 1; continue; }
    if (hasCJK(line) && !isLatinOnly(line)) {
      // 中文行 + 紧随其后的英文行 → 一组中英对照
      let j = i + 1;
      const enParts = [];
      while (j < lines.length) {
        const next = lines[j];
        if (isLatinOnly(next) && !materialHeadingLevel(next) && !MATERIAL_NOTE_RE.test(next)) {
          enParts.push(next);
          j += 1;
        } else break;
      }
      if (enParts.length) {
        blocks.push({ type: 'pair', zh: line, en: enParts.join('\n') });
        i = j;
        continue;
      }
      blocks.push({ type: 'para', text: line });
      i += 1;
      continue;
    }
    blocks.push({ type: 'para', text: line });
    i += 1;
  }
  return blocks;
}

/** 作文批改报告体：评分/诊断 + 逐句批改（原句↔修改）*/
function structurizeReport(lines) {
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const itemMatch = line.match(/^(\d+)\.\s*原句[:：]\s*(.*)$/);
    if (itemMatch) {
      blocks.push({ type: 'heading', level: 3, text: `第 ${itemMatch[1]} 句` });
      blocks.push({ type: 'pair', label: '原句', en: itemMatch[2].trim() });
      i += 1;
      while (i < lines.length && /^(分析|修改|标签)[:：]/.test(lines[i])) {
        const cur = lines[i];
        if (/^分析[:：]/.test(cur)) blocks.push({ type: 'note', label: '分析', text: cur.replace(/^分析[:：]\s*/, '') });
        else if (/^修改[:：]/.test(cur)) blocks.push({ type: 'pair', label: '修改', en: cur.replace(/^修改[:：]\s*/, '') });
        else if (/^标签[:：]/.test(cur)) blocks.push({ type: 'note', label: '标签', text: cur.replace(/^标签[:：]\s*/, '') });
        i += 1;
      }
      continue;
    }
    if (MATERIAL_REPORT_SECTION_RE.test(line) && line.length <= 24) {
      blocks.push({ type: 'heading', level: 2, text: line });
      i += 1;
      continue;
    }
    if (/^(考试类型|作文类型|综合评分|语言|内容|结构|审题|思路)[:：]/.test(line)) {
      blocks.push({ type: 'note', text: line });
      i += 1;
      continue;
    }
    blocks.push({ type: 'para', text: line });
    i += 1;
  }
  return blocks;
}

function guessMaterialDocType(text) {
  const source = String(text || '');
  if (/作文批改报告|逐句批改/.test(source)) return 'correction_report';
  if (/低级写法|高级处理|更高级/.test(source)) return 'translation_guide';
  if (/四六级翻译固定搭配|真题出处|第[一二三四五六七八九十]+组/.test(source)) return 'translation_bank';
  return 'material';
}

/**
 * 把任意讲义纯文本结构化——解决「以后资料格式不统一」的问题。
 * @returns {{kind:'material', docType, title, subtitle, blocks:Array}}
 */
function structurizeMaterial(text, { docType = '', title = '' } = {}) {
  const lines = materialLines(text);
  const type = trim(docType) || guessMaterialDocType(text);
  const blocks = type === 'correction_report' ? structurizeReport(lines) : structurizeProse(lines);
  return {
    kind: 'material',
    docType: type,
    title: trim(title) || lines[0] || '资料讲义',
    subtitle: '',
    blocks,
  };
}

function normalizeMaterial(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const blocks = (Array.isArray(raw.blocks) ? raw.blocks : [])
    .filter((block) => block && block.type)
    .map((block) => {
      const type = trim(block.type);
      const out = { type };
      if (type === 'heading') { out.level = Number(block.level) || 2; out.text = trim(block.text); }
      else if (type === 'pair') {
        out.label = trim(block.label);
        out.zh = trim(block.zh);
        out.en = String(block.en || '').trim();
      } else if (type === 'bilingual') { out.en = trim(block.en); out.zh = trim(block.zh); }
      else if (type === 'note') { out.label = trim(block.label); out.text = trim(block.text); }
      else { out.text = trim(block.text); }
      return out;
    })
    .filter((block) => block.text || block.en || block.zh);
  if (!blocks.length) return null;
  return {
    kind: 'material',
    docType: trim(raw.docType) || 'material',
    title: trim(raw.title) || '资料讲义',
    subtitle: trim(raw.subtitle),
    blocks,
  };
}

/** 导入资料讲义：payload 直接给结构化块，或给纯文本由 structurizeMaterial 解析；跳过模板 80% 中文门禁 */
function importMaterial({ title, text, docType, sourceDoc = '', payload } = {}) {
  let material = null;
  if (payload && typeof payload === 'object' && Array.isArray(payload.blocks)) {
    material = normalizeMaterial(payload);
  } else {
    const content = trim(text);
    if (!content) return fail('E-WR-102', '请先粘贴资料文本');
    material = normalizeMaterial(structurizeMaterial(content, { docType, title }));
  }
  if (!material) return fail('E-WR-101', '资料结构为空，无法导入');
  const target = db();
  const now = nowIso();
  material.id = trim(payload && payload.id) || makeId('wmat');
  const existing = target.prepare('SELECT id FROM writing_templates WHERE id = ?').get(material.id);
  if (existing) {
    target.prepare(`
      UPDATE writing_templates SET title = ?, question_type = 'material', source_doc = ?, payload_json = ?,
        updated_at = ?, is_deleted = 0 WHERE id = ?
    `).run(material.title, trim(sourceDoc) || null, JSON.stringify(material), now, material.id);
  } else {
    target.prepare(`
      INSERT INTO writing_templates
        (id, title, question_type, source_doc, is_builtin, payload_json, is_deleted, created_at, updated_at)
      VALUES (?, ?, 'material', ?, 0, ?, 0, ?, ?)
    `).run(material.id, material.title, trim(sourceDoc) || null, JSON.stringify(material), now, now);
  }
  return { ok: true, material };
}

/** 批量导入固定搭配为卡片（进入现有 学习/复习/跟打 流程），按 focus 去重 */
function importCollocations({ items, deckName } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return fail('E-WR-101', '没有可导入的固定搭配');
  const target = db();
  const translationReview = require('../../translationReview.js');
  const deck = trim(deckName) || '四六级翻译固定搭配';
  let created = 0; let duplicate = 0; let skipped = 0; let failed = 0;
  target.transaction(() => {
    for (const item of list) {
      const en = trim(item && item.en);
      const zh = trim(item && item.zh);
      if (!en || !zh) { skipped += 1; continue; }
      try {
        const result = translationReview.addCardFromPaper({
          deckName: deck,
          focusEn: en,
          hintZh: zh,
          exampleEn: en,
          category: 'writing',
          tag: '四六级翻译',
          note: trim(item && item.source) ? `真题出处：${trim(item.source)}` : '',
          sourceRef: '写作·四六级翻译固定搭配',
          origin: 'user',
          sourceType: 'writing',
        });
        if (result && result.cardId) { if (result.duplicate) duplicate += 1; else created += 1; }
        else failed += 1;
      } catch { failed += 1; }
    }
  });
  return { ok: true, deck, total: list.length, created, duplicate, skipped, failed };
}

module.exports = {
  WRITING_DECK,
  CATEGORY_LABELS,
  attach,
  listTemplates,
  importTemplate,
  deleteTemplate,
  parseTemplateText,
  autoImport,
  extractDocxText,
  normalizeTemplate,
  assessTemplate,
  backfillZh,
  addWord,
  addWordAuto,
  addMarkToDeck,
  listMarks,
  removeWord,
  structurizeMaterial,
  normalizeMaterial,
  importMaterial,
  importCollocations,
};
'use strict';
/**
 * 词/短语/句勾画（T-PR-P2-02）：越界与跨段、上下文唯一定位、句级资产、
 * 「勾画 → 文件夹 → 卡片 → 例句 → 回写」单事务链、软删除。
 * 本文件是 paper_examples 的唯一写入点之一，禁止写复习/练习记录表。
 */
const crypto = require('crypto');
const { makeError } = require('../errors.js');
const { sentenceAround, locateWithContext } = require('../../../shared/paperText.js');
const { buildSourceLabel, focusKey: makeFocusKey, textHash, normalizeText } = require('./normalize.js');
const decks = require('./decks.js');
const sentences = require('./sentences.js');
const dict = require('./dict.js');

const CATEGORY_LABELS = { new: '生词', rare: '熟词僻义', writing: '写作词汇', read: '阅读标记' };
const CATEGORIES = new Set(Object.keys(CATEGORY_LABELS));
const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('勾画服务尚未初始化');
  return ctx.getDb();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function categoryOf(value, fallback = 'new') {
  if (CATEGORIES.has(value)) return value;
  return CATEGORIES.has(fallback) ? fallback : 'new';
}

function loadParagraph(paperId, paragraphId) {
  return db().prepare('SELECT * FROM paper_paragraphs WHERE id = ? AND paper_id = ?')
    .get(String(paragraphId || ''), String(paperId || ''));
}

function addMark({ paperId, paragraphId, text, start, end, category = 'new', note = '', markKind = 'word' } = {}) {
  const target = db();
  const paragraph = loadParagraph(paperId, paragraphId);
  if (!paragraph) return { ok: false, code: 'E-PAPER-301' };

  const rawText = String(text || '').trim();
  if (!rawText) return { ok: false, code: 'E-PAPER-304' };
  // 阅读标记：只做阅读时的标注，不参与词典纠错 / 长难句识别 / 入词库
  const readOnly = category === 'read';
  const validation = readOnly ? {} : dict.validate(rawText);
  if (!readOnly && validation.kind === 'sentence' && markKind !== 'sentence') {
    return sentenceMark({ paperId, paragraphId, start, end, category, note });
  }
  let needle = rawText;
  const body = String(paragraph.text || '');
  let from = Number(start);
  let to = Number(end);
  let relocated = false;

  const validRange = Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to <= body.length && from < to;
  if (!validRange) {
    if (Number.isInteger(from) && Number.isInteger(to) && from >= 0 && to <= body.length) return { ok: false, code: 'E-PAPER-304' };
    return { ok: false, code: 'E-PAPER-302' };
  }

  if (body.slice(from, to) !== String(text)) {
    const at = locateWithContext(body, needle, from);
    if (at === null) {
      const elsewhere = target.prepare('SELECT id FROM paper_paragraphs WHERE paper_id = ? AND id <> ? AND instr(text, ?) > 0 LIMIT 1')
        .get(paragraph.paper_id, paragraph.id, needle);
      if (elsewhere) return { ok: false, code: 'E-PAPER-304' };
      return { ok: false, code: 'E-PAPER-303' };
    }
    from = at;
    to = at + needle.length;
    relocated = true;
  }

  const originalText = needle;
  const originalStart = from;
  const originalEnd = to;
  const correctedFlag = !readOnly && Boolean(validation.autoCorrect && validation.corrected && validation.corrected !== needle);
  // 本地词典高置信度纠错：保留原选区起点，按修正后的词长调整终点。
  if (correctedFlag) {
    needle = validation.corrected;
    to = from + needle.length;
  }

  const kind = readOnly
    ? (/\s/.test(needle.trim()) ? 'phrase' : 'word')
    : (validation.kind || (['word', 'phrase', 'sentence'].includes(markKind) ? markKind : 'word'));
  const cat = categoryOf(category);
  const id = makeId('mark');
  const now = nowIso();
  target.prepare(`
    INSERT INTO paper_marks
      (id, paper_id, paragraph_id, start_offset, end_offset, text, category, note, card_id,
       created_at, mark_kind, original_text, original_start, original_end, is_deleted, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, 0, ?)
  `).run(
    id, paragraph.paper_id, paragraph.id, from, to, needle, cat,
    String(note || '').trim() || null, now, kind,
    correctedFlag ? originalText : null,
    correctedFlag ? originalStart : null,
    correctedFlag ? originalEnd : null,
    now,
  );

  return {
    ok: true,
    relocated,
    corrected: correctedFlag
      ? { from: rawText, to: needle }
      : null,
    original: correctedFlag
      ? { text: originalText, start: originalStart, end: originalEnd }
      : null,
    suggestions: validation.suggestions || [],
    gloss: validation.gloss || dict.translate(needle),
    mark: {
      id,
      paperId: paragraph.paper_id,
      paragraphId: paragraph.id,
      startOffset: from,
      endOffset: to,
      text: needle,
      category: cat,
      note: String(note || '').trim(),
      cardId: '',
      markKind: kind,
      sentenceId: null,
      exampleId: null,
      createdAt: now,
    },
  };
}

function sentenceMark({ paperId, paragraphId, start, end, category = 'new', note = '' } = {}) {
  const target = db();
  const paragraph = loadParagraph(paperId, paragraphId);
  if (!paragraph) return { ok: false, code: 'E-PAPER-301' };

  const body = String(paragraph.text || '');
  const from = Number(start);
  const to = Number(end);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > body.length || from >= to) {
    return { ok: false, code: 'E-PAPER-304' };
  }

  const around = sentenceAround(body, from, to);
  if (!around.text || around.start < 0 || around.end > body.length) return { ok: false, code: 'E-PAPER-303' };

  try {
    return target.transaction(() => {
      const created = sentences.createOrReuse({
        paperId,
        paragraphId,
        start: around.start,
        end: around.end,
      });
      if (!created.ok) return created;

      const sentence = created.sentence;
      const id = makeId('mark');
      const now = nowIso();
      const cat = categoryOf(category);
      target.prepare(`
        INSERT INTO paper_marks
          (id, paper_id, paragraph_id, start_offset, end_offset, text, category, note, card_id,
           created_at, mark_kind, sentence_id, is_deleted, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, 'sentence', ?, 0, ?)
      `).run(id, paragraph.paper_id, paragraph.id, around.start, around.end, around.text, cat, String(note || '').trim() || null, now, sentence.id, now);

      return {
        ok: true,
        reused: created.reused,
        sentence: {
          id: sentence.id,
          text: sentence.text,
          parseStatus: sentence.parse_status,
          practiceStatus: sentence.practice_status,
        },
        mark: {
          id,
          paperId: paragraph.paper_id,
          paragraphId: paragraph.id,
          startOffset: around.start,
          endOffset: around.end,
          text: around.text,
          category: cat,
          markKind: 'sentence',
          sentenceId: sentence.id,
          cardId: '',
        },
      };
    })();
  } catch (error) {
    if (error?.code) return { ok: false, code: error.code };
    return { ok: false, code: 'E-PAPER-306', message: error?.message || '' };
  }
}

function upsertExample(target, {
  cardId, focus, example, paper, paragraph, sentence, origin = 'mark', now,
}) {
  const key = makeFocusKey(focus);
  const hash = textHash(example);
  const text = String(example).slice(0, 600);
  const truncated = String(example).length > 600 ? 1 : 0;
  const existing = target.prepare(`
    SELECT * FROM paper_examples WHERE focus_key = ? AND text_hash = ? AND is_deleted = 0
  `).get(key, hash);

  if (existing) {
    const refs = (() => {
      try { return JSON.parse(existing.source_refs_json || '[]') || []; } catch { return []; }
    })();
    const sourceLabel = existing.source_label || buildSourceLabel({
      title: paper?.title || '',
      blockLabel: paragraph?.block_label || '',
      paragraphOrdinal: Number(paragraph?.idx || 0) + 1,
      questionNo: Number(paragraph?.question_no || 0),
    });
    const already = refs.find((item) => item.paperId === (paper?.id || null) && item.sourceLabel === sourceLabel);
    if (already) already.appearCount = (Number(already.appearCount) || 1) + 1;
    else if (refs.length < 20) refs.push({ paperId: paper?.id || null, sourceLabel, appearCount: 1 });
    target.prepare(`
      UPDATE paper_examples SET appear_count = appear_count + 1, source_refs_json = ?,
        card_id = COALESCE(NULLIF(card_id, ''), ?), updated_at = ? WHERE id = ?
    `).run(JSON.stringify(refs), cardId, now, existing.id);
    return { exampleId: existing.id, duplicateExample: true, isPrimary: Number(existing.is_primary) === 1 };
  }

  const primary = target.prepare(`
    SELECT id FROM paper_examples WHERE focus_key = ? AND is_primary = 1 AND is_deleted = 0
  `).get(key) ? 0 : 1;
  const sourceLabel = buildSourceLabel({
    title: paper?.title || '',
    blockLabel: paragraph?.block_label || '',
    paragraphOrdinal: Number(paragraph?.idx || 0) + 1,
    questionNo: Number(paragraph?.question_no || 0),
  });
  const location = {
    blockKey: paragraph?.block_key || '',
    blockLabel: paragraph?.block_label || '',
    paragraphId: paragraph?.id || null,
    paragraphIdx: Number(paragraph?.idx || 0),
    questionNo: Number(paragraph?.question_no || 0) || null,
  };
  const id = makeId('pex');
  target.prepare(`
    INSERT INTO paper_examples
      (id, paper_id, paragraph_id, sentence_id, start_offset, end_offset, card_id, focus_key, text,
       text_hash, is_primary, origin, source_label, location_json, source_refs_json, appear_count,
       truncated, provenance_status, is_deleted, created_at, updated_at, linked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 'resolved', 0, ?, ?, ?)
  `).run(
    id, paper?.id || null, paragraph?.id || null, sentence?.id || null,
    sentence?.start_offset ?? null, sentence?.end_offset ?? null, cardId, key, text, hash,
    primary, origin, sourceLabel, JSON.stringify(location),
    JSON.stringify([{ paperId: paper?.id || null, sourceLabel, appearCount: 1 }]),
    truncated, now, now, now,
  );
  return { exampleId: id, duplicateExample: false, isPrimary: primary === 1 };
}

function addMarkToDeck({ markId, hintZh, note, category, sentence, sentenceZh } = {}) {
  const target = db();
  const mark = target.prepare('SELECT * FROM paper_marks WHERE id = ? AND is_deleted = 0').get(String(markId || ''));
  if (!mark) return { ok: false, code: 'E-PAPER-301' };
  // 阅读标记只做练习标注，不加入词库
  if (mark.category === 'read') {
    return { ok: false, code: 'E-PAPER-308', message: '阅读标记仅用于练习标注，不加入词库' };
  }
  const contentKind = mark.mark_kind || dict.inferKind(mark.text);
  if (contentKind === 'sentence') {
    return { ok: true, kind: 'sentence', cardId: null, sentenceId: mark.sentence_id || null, message: '长难句只进入长难句库' };
  }
  if (!normalizeText(hintZh)) return { ok: false, code: 'E-PAPER-307' };

  const paragraph = target.prepare('SELECT * FROM paper_paragraphs WHERE id = ?').get(mark.paragraph_id);
  if (!paragraph) return { ok: false, code: 'E-PAPER-301' };
  const paper = target.prepare('SELECT * FROM paper_documents WHERE id = ?').get(mark.paper_id);

  if (mark.card_id) {
    const card = target.prepare('SELECT id, deck_id FROM translation_cards WHERE id = ?').get(mark.card_id);
    if (card) {
      const deck = target.prepare('SELECT id, name FROM translation_decks WHERE id = ?').get(card.deck_id);
      if (paper) { try { require('../../translationReview.js').appendCardTag({ cardId: card.id, tag: paper.title }); } catch { /* ignore */ } }
      return { ok: true, duplicate: true, alreadyLinked: true, cardId: card.id, exampleId: mark.example_id || null, deck: deck || null };
    }
  }

  const around = sentenceAround(paragraph.text, mark.start_offset, mark.end_offset);
  const example = normalizeText(sentence) || around.text || mark.text;
  let cat = categoryOf(category, mark.category);
  const focusText = String(mark.text || '').trim();
  if (cat === 'new' && (contentKind === 'phrase' || focusText.split(/\s+/).filter(Boolean).length > 1)) {
    cat = 'phrase';
  }
  const sentenceRow = mark.sentence_id
    ? target.prepare('SELECT * FROM paper_sentences WHERE id = ?').get(mark.sentence_id)
    : null;

  const translationReview = require('../../translationReview.js');
  const deck = decks.ensureForPaper(mark.paper_id);
  const paperTitle = String((paper && paper.title) || '').trim() || '真题卷';
  const now = nowIso();

  try {
    return target.transaction(() => {
      const focus = String(mark.text || '').trim();
      const key = makeFocusKey(focus);
      const existingCard = target.prepare(`
        SELECT id, deck_id FROM translation_cards
        WHERE lemma = ? AND sense_key = 'default' AND card_kind = 'phrase'
          AND COALESCE(deleted_at, '') = '' AND COALESCE(legacy, 0) = 0
        ORDER BY created_at ASC
        LIMIT 1
      `).get(key);
      let cardId = existingCard?.id;
      let cardDeck = existingCard
        ? target.prepare('SELECT id, name FROM translation_decks WHERE id = ?').get(existingCard.deck_id)
        : null;

      if (!cardId) {
        const card = translationReview.addCardFromPaper({
          deckName: deck.name,
          focusEn: focus,
          hintZh: normalizeText(hintZh),
          exampleEn: example,
          sentenceZh: normalizeText(sentenceZh),
          category: cat,
          note: String(note ?? mark.note ?? '').trim(),
          tag: paperTitle,
          sourceRef: paper ? `${paper.title}${paper.file_name ? ` · ${paper.file_name}` : ''}` : '',
        });
        cardId = card.cardId;
        cardDeck = deck;
        if (cardId) {
          target.prepare('UPDATE translation_cards SET deck_id = ? WHERE id = ?').run(deck.id, cardId);
        }
      }
      // 多标签：把本套卷名追加到卡片标签（同一词出现在多套卷时都能被筛到）
      if (cardId) {
        try { translationReview.appendCardTag({ cardId, tag: paperTitle }); } catch { /* ignore */ }
      }

      const exampleResult = upsertExample(target, {
        cardId,
        focus,
        example,
        paper,
        paragraph,
        sentence: sentenceRow,
        origin: mark.mark_kind === 'sentence' ? 'sentence' : 'mark',
        now,
      });

      target.prepare(`
        UPDATE paper_marks SET card_id = ?, example_id = ?, category = ?, note = ?, updated_at = ? WHERE id = ?
      `).run(cardId, exampleResult.exampleId, cat, String(note ?? mark.note ?? '').trim() || null, now, mark.id);

      if (mark.mark_kind === 'sentence' && mark.sentence_id) {
        const status = sentenceRow && sentenceRow.parse_status !== 'none' ? 'eligible' : 'none';
        target.prepare('UPDATE paper_sentences SET practice_status = ?, updated_at = ? WHERE id = ?').run(status, now, mark.sentence_id);
      }

      return {
        ok: true,
        cardId,
        exampleId: exampleResult.exampleId,
        duplicateExample: exampleResult.duplicateExample,
        isPrimary: exampleResult.isPrimary,
        deck: { id: deck.id, name: deck.name },
      };
    })();
  } catch (error) {
    if (error?.code && String(error.code).startsWith('E-PAPER')) return { ok: false, code: error.code, message: error.message };
    return { ok: false, code: 'E-PAPER-306', message: error?.message || '' };
  }
}

function removeMark({ markId } = {}) {
  const target = db();
  const id = String(markId || '');
  const mark = target.prepare('SELECT * FROM paper_marks WHERE id = ?').get(id);
  if (!mark) return { ok: false, code: 'E-PAPER-301' };
  const now = nowIso();
  const cardId = String(mark.card_id || '').trim();
  let cardRemoved = false;

  target.transaction(() => {
    target.prepare('UPDATE paper_marks SET is_deleted = 1, updated_at = ? WHERE id = ?').run(now, id);
    if (mark.mark_kind === 'sentence' && mark.sentence_id) {
      target.prepare("UPDATE paper_sentences SET practice_status = 'none', updated_at = ? WHERE id = ?").run(now, mark.sentence_id);
    }
    if (cardId) {
      // 该词若仍被其它未删除标记（含其它试卷）引用，则保留卡片，仅解除本条标记
      const stillUsed = target.prepare("SELECT COUNT(*) AS n FROM paper_marks WHERE card_id = ? AND is_deleted = 0 AND id <> ?").get(cardId, id).n;
      if (!stillUsed) {
        target.prepare("UPDATE translation_cards SET deleted_at = ?, updated_at = ? WHERE id = ? AND COALESCE(deleted_at, '') = ''").run(now, now, cardId);
        target.prepare("UPDATE paper_examples SET is_deleted = 1, updated_at = ? WHERE card_id = ?").run(now, cardId);
        cardRemoved = true;
      }
    }
  })();

  return { ok: true, markId: id, cardId: cardId || null, cardRemoved, kept: { card: !cardRemoved, example: !cardRemoved } };
}

function revertMark({ markId } = {}) {
  const target = db();
  const mark = target.prepare('SELECT * FROM paper_marks WHERE id = ? AND is_deleted = 0').get(String(markId || ''));
  if (!mark) return { ok: false, code: 'E-PAPER-301' };
  if (!mark.original_text) return { ok: false, code: 'E-PAPER-301', message: '没有可撤销的修正' };
  const now = nowIso();
  target.prepare(`
    UPDATE paper_marks SET text = ?, start_offset = ?, end_offset = ?,
      original_text = NULL, original_start = NULL, original_end = NULL, updated_at = ?
    WHERE id = ?
  `).run(mark.original_text, mark.original_start, mark.original_end, now, mark.id);
  return {
    ok: true,
    markId: mark.id,
    text: mark.original_text,
    startOffset: mark.original_start,
    endOffset: mark.original_end,
  };
}

/** 全局已标记的词（跨试卷，排除长难句），供阅读器把「别处标过的词」淡灰色提示。 */
function markedWords() {
  const rows = db().prepare("SELECT DISTINCT text FROM paper_marks WHERE is_deleted = 0 AND COALESCE(mark_kind, '') <> 'sentence' AND COALESCE(text, '') <> ''").all();
  const words = [];
  const seen = new Set();
  for (const row of rows) {
    const text = String(row.text || '').trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    words.push(text);
  }
  return { ok: true, words };
}

function markInfo({ markId } = {}) {
  const target = db();
  const mark = target.prepare('SELECT * FROM paper_marks WHERE id = ? AND is_deleted = 0').get(String(markId || ''));
  if (!mark) return { ok: false, code: 'E-PAPER-301' };

  const dictionary = dict.validate(mark.text);
  const roots = dict.morphology(mark.text);
  let card = null;
  let examples = [];
  let recommendations = [];

  if (mark.card_id) {
    const row = target.prepare(`
      SELECT * FROM translation_cards WHERE id = ? AND COALESCE(deleted_at, '') = ''
    `).get(mark.card_id);
    if (row) {
      card = {
        id: row.id,
        focusEn: row.focus_en || row.pattern_en || '',
        hintZh: row.hint_zh || row.prompt_zh || '',
        exampleEn: row.answer_en || '',
        sourceRef: row.source_ref || '',
        createdAt: row.created_at || '',
        category: row.primary_category || 'new',
        tag: row.tag || '',
        cardKind: row.card_kind || 'phrase',
      };
      examples = target.prepare(`
        SELECT text, source_label, is_primary, created_at FROM paper_examples
        WHERE card_id = ? AND is_deleted = 0
        ORDER BY is_primary DESC, created_at ASC LIMIT 10
      `).all(row.id).map((item) => ({
        text: item.text,
        sourceLabel: item.source_label || '',
        isPrimary: Number(item.is_primary) === 1,
        createdAt: item.created_at || '',
      }));
      recommendations = target.prepare(`
        SELECT en, zh, status, source FROM card_recommendations
        WHERE card_id = ? AND is_deleted = 0 AND status <> 'rejected'
        ORDER BY CASE status WHEN 'confirmed' THEN 0 ELSE 1 END, created_at ASC LIMIT 10
      `).all(row.id).map((item) => ({
        en: item.en || '',
        zh: item.zh || '',
        status: item.status || 'pending',
        source: item.source || 'ai',
      }));
    }
  }

  return {
    ok: true,
    mark: {
      id: mark.id,
      text: mark.text,
      markKind: mark.mark_kind || 'word',
      category: mark.category || 'new',
      cardId: mark.card_id || '',
      sentenceId: mark.sentence_id || null,
      createdAt: mark.created_at || '',
    },
    card,
    glossary: dictionary.gloss,
    roots,
    suggestions: dictionary.suggestions || [],
    examples,
    recommendations,
  };
}

function relocate(markId) {
  const target = db();
  const mark = target.prepare('SELECT * FROM paper_marks WHERE id = ? AND is_deleted = 0').get(String(markId || ''));
  if (!mark) return { ok: false, code: 'E-PAPER-301' };
  const paragraph = target.prepare('SELECT * FROM paper_paragraphs WHERE id = ?').get(mark.paragraph_id);
  if (!paragraph) return { ok: false, code: 'E-PAPER-301' };

  const at = locateWithContext(String(paragraph.text || ''), mark.text, mark.start_offset);
  if (at === null) return { ok: false, code: 'E-PAPER-303' };
  target.prepare('UPDATE paper_marks SET start_offset = ?, end_offset = ?, updated_at = ? WHERE id = ?')
    .run(at, at + String(mark.text).length, nowIso(), mark.id);
  return { ok: true, startOffset: at, endOffset: at + String(mark.text).length, changed: at !== mark.start_offset };
}

/**
 * 修改标记分类（右键菜单 / 详情面板）：
 * - 只动 paper_marks.category；已入词库的卡片按其 primary_category 同步，保持「标记 ↔ 卡片」分类一致
 * - 长难句：分类只影响标记本身，不动句子库状态
 * - 阅读标记（read）不参与词库分类，切换时只改标记颜色
 */
function updateMarkCategory({ markId, category } = {}) {
  const target = db();
  const mark = target.prepare('SELECT * FROM paper_marks WHERE id = ? AND is_deleted = 0').get(String(markId || ''));
  if (!mark) return { ok: false, code: 'E-PAPER-301' };
  const cat = CATEGORY_LABELS[category] ? category : null;
  if (!cat) return { ok: false, code: 'E-PAPER-309', message: '无效的分类' };
  if (cat === mark.category) return { ok: true, markId: mark.id, category: cat, unchanged: true };

  const now = nowIso();
  const cardId = String(mark.card_id || '').trim();
  // read 与词库分类语义不同：切到 read 时卡片不改成 read（词库无此分类），只改标记
  const cardCat = cat === 'read' ? null : cat;

  target.transaction(() => {
    target.prepare('UPDATE paper_marks SET category = ?, updated_at = ? WHERE id = ?').run(cat, now, mark.id);
    if (cardId && cardCat) {
      try {
        target.prepare('UPDATE translation_cards SET primary_category = ?, updated_at = ? WHERE id = ? AND COALESCE(deleted_at, \'\') = \'\'')
          .run(cardCat, now, cardId);
      } catch { /* 卡片表暂不可写时仅改标记 */ }
    }
  })();

  return { ok: true, markId: mark.id, category: cat, cardId: cardId || null, cardSynced: Boolean(cardId && cardCat) };
}

module.exports = {
  CATEGORY_LABELS,
  addMark,
  sentenceMark,
  addMarkToDeck,
  removeMark,
  revertMark,
  updateMarkCategory,
  markInfo,
  markedWords,
  relocate,
  attach,
};
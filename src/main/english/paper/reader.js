'use strict';
/**
 * 阅读取数（T-PR-P1-05）：overview 只返回块目录，block 按 idx 游标分页，不无界查询。
 */

const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('阅读服务尚未初始化');
  return ctx.getDb();
}

function sectionCounts(paperId) {
  return db().prepare(`
    SELECT section, COUNT(*) AS n FROM paper_paragraphs
    WHERE paper_id = ? AND is_noise = 0 GROUP BY section
  `).all(paperId);
}

function overview({ paperId } = {}) {
  const database = db();
  const paper = database.prepare('SELECT * FROM paper_documents WHERE id = ?').get(String(paperId || ''));
  if (!paper) return { ok: false, code: 'E-PAPER-301' };

  const blocks = database.prepare(`
    SELECT section, block_key, block_label, MIN(block_order) AS block_order,
      COUNT(*) AS paragraph_count,
      SUM(CASE WHEN needs_review = 1 THEN 1 ELSE 0 END) AS needs_review
    FROM paper_paragraphs
    WHERE paper_id = ? AND is_noise = 0
    GROUP BY section, block_key, block_label
    ORDER BY section, block_order
  `).all(paper.id);

  return {
    ok: true,
    paper: {
      id: paper.id,
      title: paper.title,
      kind: paper.kind,
      pageCount: paper.page_count,
      extractStatus: paper.extract_status,
      extractConfidence: paper.extract_confidence,
      noiseCount: paper.noise_count,
      answerStatus: paper.answer_status,
      origin: paper.origin || 'paper',
    },
    blocks: blocks.map((row) => ({
      section: row.section,
      blockKey: row.block_key,
      blockLabel: row.block_label,
      blockOrder: row.block_order,
      paragraphCount: row.paragraph_count,
      needsReview: row.needs_review,
    })),
    sectionCounts: sectionCounts(paper.id),
  };
}

function block({ paperId, section = 'reading', blockKey = '', cursor = 0, limit = 40 } = {}) {
  const database = db();
  if (section === 'writing') {
    return { ok: true, paragraphs: [], nextCursor: Number(cursor) || 0, hasMore: false, total: 0 };
  }
  if (['listening', 'answer_key', 'ignored'].includes(section)) {
    return { ok: true, paragraphs: [], nextCursor: 0, hasMore: false, total: 0 };
  }

  const size = Math.min(80, Math.max(1, Number(limit) || 40));
  const start = Math.max(0, Number(cursor) || 0);
  const clauses = ['paper_id = ?', 'section = ?', 'is_noise = 0', 'idx >= ?'];
  const params = [String(paperId || ''), section, start];
  if (blockKey) { clauses.push('block_key = ?'); params.push(blockKey); }

  const rows = database.prepare(`
    SELECT id, idx, text, section, block_key, block_label, block_order, question_no,
      confidence, needs_review, page_no
    FROM paper_paragraphs
    WHERE ${clauses.join(' AND ')}
    ORDER BY idx ASC LIMIT ?
  `).all(...params, size);

  const total = database.prepare(`
    SELECT COUNT(*) AS n FROM paper_paragraphs
    WHERE paper_id = ? AND section = ? AND is_noise = 0 ${blockKey ? 'AND block_key = ?' : ''}
  `).get(...[String(paperId || ''), section, ...(blockKey ? [blockKey] : [])]).n;

  const nextCursor = rows.length ? rows[rows.length - 1].idx + 1 : start;
  const markByParagraph = new Map();
  if (rows.length) {
    const placeholders = rows.map(() => '?').join(',');
    const marks = database.prepare(`
      SELECT id, paragraph_id, start_offset, end_offset, text, category, note, card_id, mark_kind, sentence_id, example_id
      FROM paper_marks
      WHERE paragraph_id IN (${placeholders}) AND is_deleted = 0
      ORDER BY start_offset ASC
    `).all(...rows.map((row) => row.id));
    for (const mark of marks) {
      const list = markByParagraph.get(mark.paragraph_id) || [];
      list.push({
        id: mark.id,
        startOffset: mark.start_offset,
        endOffset: mark.end_offset,
        text: mark.text,
        category: mark.category,
        note: mark.note || '',
        cardId: mark.card_id || '',
        markKind: mark.mark_kind || 'word',
        sentenceId: mark.sentence_id || null,
        exampleId: mark.example_id || null,
      });
      markByParagraph.set(mark.paragraph_id, list);
    }
  }

  return {
    ok: true,
    paragraphs: rows.map((row) => ({
      id: row.id,
      idx: row.idx,
      text: row.text,
      section: row.section,
      blockKey: row.block_key,
      blockLabel: row.block_label,
      blockOrder: row.block_order,
      questionNo: row.question_no,
      confidence: row.confidence,
      needsReview: row.needs_review,
      pageNo: row.page_no,
      marks: markByParagraph.get(row.id) || [],
    })),
    nextCursor,
    hasMore: rows.length === size,
    total,
    sectionCounts: sectionCounts(String(paperId || '')),
  };
}

function reviewList({ paperId } = {}) {
  const rows = db().prepare(`
    SELECT id, idx, text, section, noise_reason, confidence, needs_review
    FROM paper_paragraphs WHERE paper_id = ? AND (needs_review = 1 OR is_noise = 1)
    ORDER BY idx ASC LIMIT 200
  `).all(String(paperId || ''));
  return { ok: true, items: rows.map((row) => ({
    paragraphId: row.id, idx: row.idx, excerpt: String(row.text || '').slice(0, 120),
    section: row.section, noiseReason: row.noise_reason, confidence: row.confidence,
    needsReview: row.needs_review,
  })) };
}

function reviewUpdate({ paperId, paragraphId, section } = {}) {
  const allowed = ['reading', 'writing', 'listening', 'answer_key', 'front_matter', 'ignored'];
  if (!allowed.includes(section)) return { ok: false, code: 'E-PAPER-302' };
  const result = db().prepare(`
    UPDATE paper_paragraphs SET section = ?, needs_review = 0 WHERE paper_id = ? AND id = ?
  `).run(section, String(paperId || ''), String(paragraphId || ''));
  return result.changes ? { ok: true } : { ok: false, code: 'E-PAPER-301' };
}

function openAt({ paperId, paragraphId } = {}) {
  const row = db().prepare(`
    SELECT id, idx, section, block_key FROM paper_paragraphs WHERE paper_id = ? AND id = ?
  `).get(String(paperId || ''), String(paragraphId || ''));
  if (!row) return { ok: false, code: 'E-PAPER-702' };
  return {
    ok: true,
    section: row.section,
    blockKey: row.block_key,
    paragraphIdx: row.idx,
    paragraphId: row.id,
    canJump: true,
  };
}

module.exports = { attach, overview, block, reviewList, reviewUpdate, openAt };
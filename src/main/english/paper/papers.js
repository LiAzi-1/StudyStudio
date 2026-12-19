'use strict';
/**
 * 真题卷数据域：导入 PDF/Word 原文、浏览、标记生词/熟词僻义/写作词汇，
 * 并把标记的词一键加入词库（进入 FSRS 复习队列）。
 *
 * 表存在英语插件库中（与 translation_* 同库），前缀 paper_。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const translationReview = require('../../translationReview.js');
const { extractPaper } = require('./extract.js');

const CATEGORY_LABELS = { new: '生词', rare: '熟词僻义', writing: '写作词汇', read: '阅读标记' };
const CATEGORIES = new Set(Object.keys(CATEGORY_LABELS));

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function db() {
  const target = translationReview.getPracticeDb();
  if (!target) throw new Error('英语学习插件数据目录不可用');
  translationReview.ensureSchema(target);
  ensureTables(target);
  try { require('./migrate.js').ensureQuizSchema(target); } catch { /* 建表失败不阻断浏览 */ }
  try { require('./migrate.js').ensureAnswerSchema(target); } catch { /* 建表失败不阻断浏览 */ }
  try { require('./migrate.js').ensureArticleSchema(target); } catch { /* 建表失败不阻断浏览 */ }
  return target;
}

function ensureTables(target) {
  target.exec(`
    CREATE TABLE IF NOT EXISTS paper_documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      file_name TEXT,
      kind TEXT NOT NULL DEFAULT 'pdf',
      source_path TEXT,
      page_count INTEGER,
      created_at TEXT,
      updated_at TEXT,
      is_deleted INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS paper_paragraphs (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      idx INTEGER NOT NULL,
      text TEXT NOT NULL,
      is_heading INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS paper_marks (
      id TEXT PRIMARY KEY,
      paper_id TEXT NOT NULL,
      paragraph_id TEXT NOT NULL,
      start_offset INTEGER NOT NULL DEFAULT 0,
      end_offset INTEGER NOT NULL DEFAULT 0,
      text TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'new',
      note TEXT,
      card_id TEXT,
      created_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_paper_paragraphs_paper ON paper_paragraphs(paper_id, idx);
    CREATE INDEX IF NOT EXISTS idx_paper_marks_paper ON paper_marks(paper_id, paragraph_id);
  `);
  // 老库兜底：paper_documents 早期没有 is_deleted 列（软删进回收站需要）
  try { target.exec("ALTER TABLE paper_documents ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0"); } catch { /* 已存在 */ }
}

async function importPaper({ filePath, title } = {}) {
  // P1-04：导入编排移交 importService（结构提取 + 单事务落库）；保留旧返回形状
  const service = require('./importService.js');
  service.attach({ getDb: () => db() });
  return service.importPaper({ filePath, title });
}

function listPapers() {
  return db().prepare(`
    SELECT d.*,
      (SELECT COUNT(*) FROM paper_paragraphs p WHERE p.paper_id = d.id) AS paragraph_count,
      (SELECT COUNT(*) FROM paper_marks m WHERE m.paper_id = d.id AND m.is_deleted = 0) AS mark_count,
      (SELECT COUNT(DISTINCT m.card_id) FROM paper_marks m WHERE m.paper_id = d.id AND m.is_deleted = 0 AND m.card_id IS NOT NULL) AS card_count
    FROM paper_documents d
    WHERE COALESCE(d.is_deleted, 0) = 0
    ORDER BY d.created_at DESC
  `).all();
}

function getPaper({ paperId } = {}) {
  const target = db();
  const paper = target.prepare('SELECT * FROM paper_documents WHERE id = ? AND COALESCE(is_deleted, 0) = 0').get(String(paperId || ''));
  if (!paper) return { ok: false, code: 'E-PAPER-404', message: '试卷不存在或已被删除' };
  const paragraphs = target
    .prepare('SELECT id, idx, text, is_heading FROM paper_paragraphs WHERE paper_id = ? ORDER BY idx ASC')
    .all(paper.id);
  const marks = target
    .prepare('SELECT * FROM paper_marks WHERE paper_id = ? AND is_deleted = 0 ORDER BY paragraph_id ASC, start_offset ASC')
    .all(paper.id);
  const byParagraph = new Map();
  for (const mark of marks) {
    const list = byParagraph.get(mark.paragraph_id) || [];
    list.push({ ...mark, category: CATEGORIES.has(mark.category) ? mark.category : 'new', card_id: mark.card_id || '' });
    byParagraph.set(mark.paragraph_id, list);
  }
  return {
    ok: true,
    paper,
    paragraphs: paragraphs.map((row) => ({ ...row, marks: byParagraph.get(row.id) || [] })),
    markCount: marks.length,
  };
}

function addMark(payload = {}) {
  const marks = require('./marks.js');
  marks.attach({ getDb: () => db() });
  const result = marks.addMark(payload);
  if (!result.ok) {
    const error = new Error(result.message || result.code || '标记写入失败');
    error.code = result.code;
    throw error;
  }
  const mark = result.mark;
  return {
    success: true,
    relocated: Boolean(result.relocated),
    mark: {
      id: mark.id,
      paper_id: mark.paperId,
      paragraph_id: mark.paragraphId,
      start_offset: mark.startOffset,
      end_offset: mark.endOffset,
      text: mark.text,
      category: mark.category,
      note: mark.note,
      card_id: '',
      created_at: mark.createdAt,
      mark_kind: mark.markKind,
    },
  };
}

function removeMark(payload = {}) {
  return removePaperMark(payload);
}

function deletePaper({ paperId } = {}) {
  const target = db();
  const id = String(paperId || '');
  const paper = target.prepare('SELECT id, title, deck_id FROM paper_documents WHERE id = ? AND COALESCE(is_deleted, 0) = 0').get(id);
  if (!paper) return { success: false, error: '试卷不存在或已删除' };
  const now = new Date().toISOString();
  target.transaction(() => {
    // 软删：只把试卷标记为已删除，段落/标记/长难句保留，便于从回收站恢复
    target.prepare('UPDATE paper_documents SET is_deleted = 1, updated_at = ? WHERE id = ?').run(now, id);
    // 例句脱离该试卷，避免阅读器引用到已删试卷
    target.prepare(`
      UPDATE paper_examples SET paper_id = NULL, paragraph_id = NULL, sentence_id = NULL,
        provenance_status = 'paper_deleted', updated_at = ? WHERE paper_id = ?
    `).run(now, id);
    if (paper.deck_id) {
      const deck = target.prepare("SELECT * FROM translation_decks WHERE id = ? AND deck_kind = 'paper'").get(paper.deck_id);
      if (deck) {
        // 词库里的卡片不删除：把试卷专属词库转成普通词库继续可用
        target.prepare("UPDATE translation_decks SET deck_kind = 'manual', paper_id = NULL, updated_at = ? WHERE id = ?")
          .run(now, deck.id);
      }
    }
  })();
  try {
    require('../../dataTrash.js').pushItem({
      kind: 'paper',
      label: paper.title || id,
      detail: '真题卷（含标记与长难句，可恢复）',
      payload: { id },
    });
  } catch (error) {
    console.warn('[真题卷] 写入回收站失败:', error?.message || error);
  }
  return { success: true };
}

function removePaperMark(payload = {}) {
  const result = require('./marks.js').removeMark(payload);
  if (!result.ok) {
    const error = new Error(result.message || '标记删除失败');
    error.code = result.code;
    throw error;
  }
  return { success: true, removed: 1 };
}

/**
 * 把一条标记加入词库：中文释义必填，英文例句默认取标记所在句。
 * 返回 cardId，并把 card_id/example_id 回写到标记上，避免重复入库。
 */
function addMarkToDeck(payload = {}) {
  const result = require('./marks.js').addMarkToDeck(payload);
  if (!result.ok) {
    const error = new Error(result.message || '加入词库失败');
    error.code = result.code;
    throw error;
  }
  return {
    success: true,
    cardId: result.cardId,
    exampleId: result.exampleId,
    duplicateExample: result.duplicateExample,
    duplicate: Boolean(result.alreadyLinked || result.duplicate),
    alreadyLinked: Boolean(result.alreadyLinked),
    deck: result.deck,
  };
}

module.exports = {
  CATEGORY_LABELS,
  importPaper,
  listPapers,
  getPaper,
  addMark,
  removeMark,
  deletePaper,
  addMarkToDeck,
};

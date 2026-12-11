'use strict';
/**
 * 历史长难句误标迁移：mark_kind 非 sentence、但文本按现有规则应判为长句的标记，
 * 统一转为 sentence，创建/复用 paper_sentences，并软删该标记自动生成的整句卡与例句。
 * 不做阅读记录/练习记录的改动；执行前自动备份整库；重复执行扫描数为 0。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { sentenceAround } = require('../../../shared/paperText.js');
const { textHash } = require('./normalize.js');
const dict = require('./dict.js');

const FIX_VERSION = 1;

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function backup(db) {
  try {
    const file = String((db && db.name) || '');
    if (!file || file === ':memory:' || !fs.existsSync(file)) return '';
    const dir = path.join(path.dirname(file), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `mark-kind-fix-${nowIso().replace(/[:.]/g, '-')}.db`);
    db.pragma('wal_checkpoint(TRUNCATE)');
    fs.copyFileSync(file, target);
    return target;
  } catch {
    return '';
  }
}

function collect(db) {
  const rows = db.prepare(`
    SELECT m.id, m.paper_id, m.paragraph_id, m.start_offset, m.end_offset, m.text,
      m.mark_kind, m.card_id, p.text AS paragraph_text, d.title AS paper_title
    FROM paper_marks m
    JOIN paper_paragraphs p ON p.id = m.paragraph_id
    LEFT JOIN paper_documents d ON d.id = m.paper_id
    WHERE m.is_deleted = 0 AND COALESCE(m.mark_kind, 'word') <> 'sentence'
    ORDER BY m.created_at ASC
  `).all();

  return rows
    .filter((row) => dict.inferKind(row.text) === 'sentence')
    .map((row) => {
      const around = sentenceAround(row.paragraph_text || '', row.start_offset, row.end_offset);
      return {
        ...row,
        sentence_text: around.text,
        sentence_start: around.start,
        sentence_end: around.end,
      };
    })
    .filter((row) => row.sentence_text && row.sentence_start >= 0);
}

function preview(db) {
  if (!db || typeof db.prepare !== 'function') {
    return { ok: false, code: 'E-PAPER-901', message: '缺少数据库' };
  }
  const rows = collect(db);
  return {
    ok: true,
    fixVersion: FIX_VERSION,
    scanned: rows.length,
    items: rows.slice(0, 50).map((row) => ({
      markId: row.id,
      paperId: row.paper_id,
      paperTitle: row.paper_title || '',
      text: String(row.sentence_text).slice(0, 120),
      cardId: row.card_id || '',
    })),
  };
}

function apply(db, { removeCards = true } = {}) {
  if (!db || typeof db.prepare !== 'function') {
    return { ok: false, code: 'E-PAPER-901', message: '缺少数据库' };
  }
  const rows = collect(db);
  if (!rows.length) {
    return {
      ok: true, fixVersion: FIX_VERSION, scanned: 0, migrated: 0,
      sentencesCreated: 0, sentencesReused: 0, cardsRemoved: 0, skipped: [], backupPath: '',
    };
  }

  const backupPath = backup(db);
  const now = nowIso();
  const stats = { migrated: 0, sentencesCreated: 0, sentencesReused: 0, cardsRemoved: 0 };
  const skipped = [];

  const run = db.transaction(() => {
    const findSentence = db.prepare(`
      SELECT * FROM paper_sentences WHERE paper_id = ? AND text_hash = ? AND is_deleted = 0 LIMIT 1
    `);
    const insertSentence = db.prepare(`
      INSERT INTO paper_sentences
        (id, paper_id, paragraph_id, start_offset, end_offset, text, text_hash,
         parse_status, practice_status, practice_count, is_deleted, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'none', 'none', 0, 0, ?, ?)
    `);
    const updateMark = db.prepare(`
      UPDATE paper_marks
      SET mark_kind = 'sentence', sentence_id = ?, start_offset = ?, end_offset = ?,
        text = ?, card_id = NULL, example_id = NULL, updated_at = ?
      WHERE id = ?
    `);
    const getCard = db.prepare('SELECT id, focus_en, pattern_en FROM translation_cards WHERE id = ?');
    const softDeleteCard = db.prepare(`
      UPDATE translation_cards SET deleted_at = ?, updated_at = ? WHERE id = ? AND COALESCE(deleted_at, '') = ''
    `);
    const softDeleteExamples = db.prepare(`
      UPDATE paper_examples SET is_deleted = 1, updated_at = ? WHERE card_id = ? AND is_deleted = 0
    `);

    for (const row of rows) {
      try {
        const hash = textHash(row.sentence_text);
        let sentence = findSentence.get(row.paper_id, hash);
        if (sentence) {
          stats.sentencesReused += 1;
        } else {
          const id = makeId('sent');
          insertSentence.run(
            id, row.paper_id, row.paragraph_id, row.sentence_start, row.sentence_end,
            row.sentence_text, hash, now, now,
          );
          sentence = { id };
          stats.sentencesCreated += 1;
        }

        if (removeCards && row.card_id) {
          const card = getCard.get(row.card_id);
          const focus = card ? String(card.focus_en || card.pattern_en || '') : '';
          if (card && dict.inferKind(focus) === 'sentence') {
            softDeleteCard.run(now, now, card.id);
            softDeleteExamples.run(now, card.id);
            stats.cardsRemoved += 1;
          }
        }

        updateMark.run(sentence.id, row.sentence_start, row.sentence_end, row.sentence_text, now, row.id);
        stats.migrated += 1;
      } catch (error) {
        skipped.push({ markId: row.id, reason: error && error.message ? error.message : 'failed' });
      }
    }
  });
  run();

  return {
    ok: true,
    fixVersion: FIX_VERSION,
    scanned: rows.length,
    ...stats,
    skipped: skipped.slice(0, 20),
    backupPath,
  };
}

module.exports = {
  FIX_VERSION,
  preview,
  apply,
};
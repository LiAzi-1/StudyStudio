'use strict';
/**
 * 导入编排（T-PR-P1-04）：S0 解析 → S1 结构提取 → 单事务落库。
 * 失败不误判为“导入失败”；无阅读区/题号少/噪声高 → partial 仍落库。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { extractPaper } = require('./extract.js');
const { extractStructure } = require('./structure.js');
const { normalizeTitle, sourceHash } = require('./normalize.js');
const { RULE_VERSION } = require('./constants.js');

const ctx = { getDb: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('导入服务尚未初始化');
  return ctx.getDb();
}

function makePaperId() {
  return `paper_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
}

async function importPaper({ filePath, title = '', force = false } = {}) {
  if (!filePath || !fs.existsSync(filePath)) {
    return { success: false, code: 'E-PAPER-101', message: '试卷导入失败：文件不存在' };
  }

  let extracted;
  try {
    extracted = await extractPaper(filePath);
  } catch (error) {
    return { success: false, code: 'E-PAPER-103', message: error?.message || '试卷解析失败' };
  }
  if (!extracted?.paragraphs?.length) {
    return { success: false, code: 'E-PAPER-103', message: '试卷无可用文字（可能是扫描版）' };
  }

  const database = db();
  const buffer = fs.readFileSync(filePath);
  const hash = sourceHash(buffer);
  const finalTitle = String(title || extracted.title || path.basename(filePath, path.extname(filePath))).trim();
  const titleNorm = normalizeTitle(finalTitle);

  const existing = database.prepare('SELECT id, title FROM paper_documents WHERE source_hash = ? LIMIT 1').get(hash);
  if (existing && !force) {
    return {
      success: false,
      needConfirm: true,
      code: 'E-PAPER-104',
      message: '检测到相同内容的试卷',
      paperId: existing.id,
      title: existing.title,
    };
  }

  const structure = extractStructure({
    paragraphs: extracted.paragraphs,
    headings: extracted.headings || [],
    items: extracted.items || [],
  });
  const status = (structure.flags.noReading || structure.flags.fewQuestions || structure.flags.highNoise) ? 'partial' : 'ready';
  const paperId = makePaperId();
  const now = new Date().toISOString();

  try {
    database.transaction(() => {
      database.prepare(`
        INSERT INTO paper_documents (
          id, title, file_name, kind, source_path, page_count, created_at, updated_at,
          title_norm, source_hash, extract_status, section_count, question_count, noise_count,
          answer_status, rule_version, extract_confidence, needs_review
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `).run(
        paperId, finalTitle, path.basename(filePath), extracted.kind || 'txt', filePath,
        extracted.pageCount || 0, now, now, titleNorm, hash, status,
        structure.sections.length, structure.questionNos.length, structure.noiseCount,
        'none', RULE_VERSION, structure.confidence, status === 'partial' ? 1 : 0,
      );

      const insert = database.prepare(`
        INSERT INTO paper_paragraphs (
          id, paper_id, idx, text, is_heading, section, block_key, block_order, block_label,
          question_no, page_no, confidence, needs_review, noise_reason, is_noise
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
      `);
      structure.paragraphMeta.forEach((meta, idx) => {
        insert.run(
          `${paperId}_p${idx}`, paperId, idx, extracted.paragraphs[idx],
          extracted.headings?.[idx] ? 1 : 0, meta.section, meta.blockKey || 'legacy-whole',
          meta.blockOrder || 1, meta.blockLabel || '', meta.questionNo,
          meta.pageNo, meta.confidence, meta.needsReview, meta.noiseReason, meta.isNoise,
        );
      });
    })();
  } catch (error) {
    return { success: false, code: 'E-PAPER-201', message: error?.message || '试卷入库失败' };
  }

  return {
    success: true,
    paperId,
    title: finalTitle,
    kind: extracted.kind,
    paragraphs: extracted.paragraphs.length,
    pageCount: extracted.pageCount || 0,
    fileName: path.basename(filePath),
    extractStatus: status,
    structure: {
      sections: structure.sections,
      flags: structure.flags,
      noiseCount: structure.noiseCount,
      confidence: structure.confidence,
      note: structure.note,
    },
  };
}

function reExtract({ paperId } = {}) {
  const database = db();
  const paper = database.prepare('SELECT * FROM paper_documents WHERE id = ?').get(String(paperId || ''));
  if (!paper) return { ok: false, code: 'E-PAPER-301' };

  const rows = database.prepare('SELECT idx, text, is_heading, page_no FROM paper_paragraphs WHERE paper_id = ? ORDER BY idx ASC').all(paper.id);
  const pageFirst = new Set();
  const pageLast = new Map();
  const seenPage = new Set();
  rows.forEach((row, index) => {
    if (row.page_no == null) return;
    if (!seenPage.has(row.page_no)) {
      seenPage.add(row.page_no);
      pageFirst.add(index);
    }
    pageLast.set(row.page_no, index);
  });
  const structure = extractStructure({
    paragraphs: rows.map((row) => row.text || ''),
    headings: rows.map((row) => Boolean(row.is_heading)),
    items: rows.map((row, index) => ({
      pageNo: row.page_no ?? null,
      inPageFirst: pageFirst.has(index),
      inPageLast: pageLast.get(row.page_no) === index,
    })),
  });
  const status = (structure.flags.noReading || structure.flags.fewQuestions || structure.flags.highNoise) ? 'partial' : 'ready';
  const now = new Date().toISOString();

  database.transaction(() => {
    const update = database.prepare(`
      UPDATE paper_paragraphs SET section = ?, block_key = ?, block_order = ?, block_label = ?,
        question_no = ?, confidence = ?, needs_review = ?, noise_reason = ?, is_noise = ?
      WHERE paper_id = ? AND idx = ?
    `);
    structure.paragraphMeta.forEach((meta, idx) => {
      update.run(meta.section, meta.blockKey || 'legacy-whole', meta.blockOrder || 1, meta.blockLabel || '',
        meta.questionNo, meta.confidence, meta.needsReview, meta.noiseReason, meta.isNoise, paper.id, idx);
    });
    database.prepare(`
      UPDATE paper_documents SET extract_status = ?, section_count = ?, question_count = ?,
        noise_count = ?, extract_confidence = ?, needs_review = ?, rule_version = ?, updated_at = ?
      WHERE id = ?
    `).run(status, structure.sections.length, structure.questionNos.length, structure.noiseCount,
      structure.confidence, status === 'partial' ? 1 : 0, RULE_VERSION, now, paper.id);
  })();

  return { ok: true, paperId: paper.id, extractStatus: status, structure };
}

module.exports = { attach, importPaper, reExtract };
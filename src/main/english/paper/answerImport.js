'use strict';
/**
 * 解析试卷（答案卷）导入与例句修复。
 * - importAnswerDoc：复用 extractPaper 抽取 PDF/docx 文本，解析「题号 + 答案 + 解析」，按题号与真题卷对齐入库。
 * - getAnswers：按真题卷读取答案/解析，供阅读器展示。
 * - exampleRepair：把「词表型」主例句用同一真题卷正文里的真实原句替换，并同步卡片 answer_en。
 * 幂等建表，不提升 dataSchemaVersion。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const translationReview = require('../../translationReview.js');
const { extractPaper } = require('./extract.js');
const { ensureAnswerSchema } = require('./migrate.js');
const { detectWordBank } = require('./wordBank.js');

const ctx = { getDb: null };
function attach(options = {}) { if (options.getDb) ctx.getDb = options.getDb; }
function db() {
  if (!ctx.getDb) throw new Error('解析卷服务尚未初始化');
  const target = ctx.getDb();
  translationReview.ensureSchema(target);
  ensureAnswerSchema(target);
  return target;
}
function makeId(prefix) { return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`; }
function nowIso() { return new Date().toISOString(); }
function hashText(text) { return crypto.createHash('sha256').update(String(text || '')).digest('hex').slice(0, 32); }

const SINGLE_RE = /^\s*[（(]?\s*(\d{1,3})\s*[)）]?\s*[.．、:：]?\s*([A-Oa-o0](?:\s*[,，、\s]\s*[A-Oa-o0])*)\b(.*)$/;
const RANGE_RE = /^\s*(\d{1,3})\s*[-–~—至到]\s*(\d{1,3})\s*[:：.．、]?\s*([A-Oa-o0][A-Oa-o0\s,，、]*)$/;
const PAIR_RE = /(?:^|[\s(（])(\d{1,3})\s*[.．、:：)）]\s*([A-Oa-o0])(?![A-Za-z])/g;


function normalizeAnswerLetter(value) {
  return String(value || '').toUpperCase().replace(/0/g, 'O').replace(/[^A-O]/g, '');
}

function cleanAnalysis(value) {
  return String(value || '')
    .replace(/^\s*[（(]?\s*(?:解析|分析|详解)\s*[)）]?\s*[:：]?\s*/, '')
    .replace(/^[)）.,;:．、\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseAnswers(text) {
  const lines = String(text || '').split(/\r?\n/);
  const map = new Map();
  const norm = (value) => String(value || '').toUpperCase().replace(/0/g, 'O').replace(/[^A-O]/g, '');
  const addAnswer = (no, ans, analysis, sourceIdx, override = false) => {
    const n = Number(no);
    const a = norm(ans);
    if (!Number.isFinite(n) || n <= 0 || !a) return;
    const existing = map.get(n);
    if (!existing) {
      map.set(n, { questionNo: n, answer: a, analysis: cleanAnalysis(analysis), sourceIdx });
      return;
    }
    if (override) existing.answer = a;
    if (!existing.analysis) {
      const extra = cleanAnalysis(analysis);
      if (extra) existing.analysis = extra;
    }
  };

  // 第一遍：答案串 / 区间 / 表格（权威答案）
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (!line || !line.trim()) continue;
    if (line.includes('\t')) {
      const cells = line.split('\t').map((c) => c.trim());
      const qm = (cells[0] || '').match(/(\d{1,3})/);
      if (qm) addAnswer(qm[1], cells[1], cells.slice(2).join(' '), idx, true);
      continue;
    }
    const range = line.match(RANGE_RE);
    if (range) {
      const start = Number(range[1]);
      const letters = norm(range[3].replace(/[^A-Oa-o0]/g, ''));
      for (let k = 0, no = start; no <= Number(range[2]) && k < letters.length; no += 1, k += 1) addAnswer(no, letters[k], '', idx, true);
      continue;
    }
    const pairs = [...line.matchAll(PAIR_RE)];
    if (pairs.length >= 2) {
      for (const m of pairs) addAnswer(m[1], m[2], '', idx, true);
    }
  }

  // 第二遍：单题详解，仅补齐答案串未覆盖的题号，或补中文解析
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (!line || !line.trim() || line.includes('\t')) continue;
    if (RANGE_RE.test(line)) continue;
    const pairs = [...line.matchAll(PAIR_RE)];
    if (pairs.length === 1) {
      const m = pairs[0];
      const rest = line.slice(m.index + m[0].length);
      const n = Number(m[1]);
      if (!map.has(n)) addAnswer(m[1], m[2], rest, idx);
      else if (!map.get(n).analysis && /[\u4e00-\u9fa5]/.test(rest)) addAnswer(m[1], m[2], rest, idx);
      continue;
    }
    if (pairs.length === 0) {
      const single = line.match(SINGLE_RE);
      if (single && !map.has(Number(single[1]))) addAnswer(single[1], single[2], single[3], idx);
    }
  }
  return [...map.values()].sort((a, b) => a.questionNo - b.questionNo);
}

function sentenceAroundSafe(text, start, end) {
  try {
    const { sentenceAround } = require('../../../shared/paperText.js');
    if (typeof sentenceAround === 'function') {
      const r = sentenceAround(text, start, end);
      if (typeof r === 'string') return r;
      if (r && typeof r === 'object' && typeof r.text === 'string') return r.text;
    }
  } catch { /* 回退 */ }
  const s = String(text || '');
  let from = start;
  let to = Math.max(end, start);
  while (from > 0 && !/[.!?。！？]/.test(s[from - 1])) from -= 1;
  while (to < s.length && !/[.!?。！？]/.test(s[to])) to += 1;
  if (to < s.length) to += 1;
  return s.slice(from, to).trim();
}

async function importAnswerDoc({ filePath, paperId, title } = {}) {
  const target = db();
  const pid = String(paperId || '').trim();
  if (!pid) return { ok: false, code: 'E-ANS-400', message: '缺少目标真题卷' };
  if (!filePath || !fs.existsSync(filePath)) return { ok: false, code: 'E-ANS-401', message: '文件不存在' };
  const paper = target.prepare('SELECT id FROM paper_documents WHERE id = ?').get(pid);
  if (!paper) return { ok: false, code: 'E-ANS-404', message: '目标真题卷不存在' };
  const parsed = await extractPaper(filePath);
  const paragraphs = Array.isArray(parsed.paragraphs) ? parsed.paragraphs.filter(Boolean) : [];
  if (!paragraphs.length) return { ok: false, code: 'E-ANS-402', message: '解析卷未提取到文本' };
  const answers = parseAnswers(paragraphs.join('\n'));
  if (!answers.length) return { ok: false, code: 'E-ANS-403', message: '未识别到题号与答案，请检查解析卷格式' };
  const docId = makeId('ansdoc');
  const now = nowIso();
  target.transaction(() => {
    target.prepare(`INSERT INTO paper_answer_documents
      (id, paper_id, title, file_name, kind, source_path, source_hash, extract_status, question_count, matched_count, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      docId, pid, String(title || parsed.title || path.basename(filePath)), path.basename(filePath),
      parsed.kind || 'txt', filePath, hashText(paragraphs.join('\n')), 'ready', answers.length, answers.length, now, now,
    );
    const insP = target.prepare('INSERT INTO paper_answer_paragraphs (id, answer_doc_id, idx, text) VALUES (?,?,?,?)');
    paragraphs.forEach((text, i) => insP.run(makeId('ansp'), docId, i, String(text)));
    const delA = target.prepare('DELETE FROM paper_answers WHERE paper_id = ? AND question_no = ?');
    const insA = target.prepare(`INSERT INTO paper_answers
      (id, paper_id, answer_doc_id, section, question_no, question_type, answer, analysis, answer_source, confidence, needs_review, source_paragraph_idx, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    for (const a of answers) {
      delA.run(pid, a.questionNo);
      insA.run(makeId('ans'), pid, docId, null, a.questionNo, 'choice', a.answer, a.analysis || '', 'answer_file',
        0.7, 0, a.sourceIdx == null ? null : a.sourceIdx, now, now);
    }
    target.prepare("UPDATE paper_documents SET answer_status = 'ready', answer_source = 'answer_file', updated_at = ? WHERE id = ?").run(now, pid);
  })();
  return { ok: true, answerDocId: docId, questionCount: answers.length, answers };
}

function getAnswers({ paperId } = {}) {
  const rows = db().prepare('SELECT question_no, answer, analysis, answer_source, needs_review FROM paper_answers WHERE paper_id = ? ORDER BY question_no ASC').all(String(paperId || ''));
  return {
    ok: true,
    answers: rows.map((r) => ({ questionNo: r.question_no, answer: r.answer, analysis: r.analysis, source: r.answer_source, needsReview: Boolean(r.needs_review) })),
  };
}

function exampleRepair({ paperId, dryRun = true, database = null } = {}) {
  const target = database || db();
  const pid = String(paperId || '');
  const examples = target.prepare('SELECT * FROM paper_examples WHERE paper_id = ? AND is_deleted = 0 AND is_primary = 1').all(pid);
  const paragraphs = target.prepare('SELECT id, text FROM paper_paragraphs WHERE paper_id = ? ORDER BY idx ASC').all(pid)
    .filter((p) => !detectWordBank(p.text));
  const proposals = [];
  for (const ex of examples) {
    if (!detectWordBank(ex.text)) continue;
    const focus = String(ex.focus_key || '').trim();
    if (!focus) continue;
    const low = focus.toLowerCase();
    let found = null;
    for (const p of paragraphs) {
      const t = String(p.text || '');
      const at = t.toLowerCase().indexOf(low);
      if (at < 0) continue;
      const sentence = sentenceAroundSafe(t, at, at + focus.length);
      if (sentence && sentence.toLowerCase().includes(low) && !detectWordBank(sentence)) {
        found = { paragraphId: p.id, text: sentence };
        break;
      }
    }
    if (found) proposals.push({ exampleId: ex.id, cardId: ex.card_id, focus, from: String(ex.text || '').slice(0, 90), to: found.text, paragraphId: found.paragraphId });
  }
  if (dryRun) return { ok: true, dryRun: true, count: proposals.length, proposals };
  const now = nowIso();
  target.transaction(() => {
    for (const pr of proposals) {
      target.prepare('UPDATE paper_examples SET text = ?, text_hash = ?, paragraph_id = ?, updated_at = ? WHERE id = ?')
        .run(pr.to, hashText(pr.to), pr.paragraphId, now, pr.exampleId);
      if (pr.cardId) target.prepare('UPDATE translation_cards SET answer_en = ?, updated_at = ? WHERE id = ?').run(pr.to, now, pr.cardId);
    }
  })();
  return { ok: true, dryRun: false, repaired: proposals.length, proposals };
}

module.exports = { attach, parseAnswers, detectWordBank, importAnswerDoc, getAnswers, exampleRepair };
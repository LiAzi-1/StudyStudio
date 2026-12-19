'use strict';
/**
 * 外刊文章 AI 出题（阅读模块）：
 *  1. 抽取上传文件（PDF / DOCX / TXT）的正文与插图（插图保留原位置）；
 *  2. 调用 AI 判断文档包含几篇文章并拆分；
 *  3. 逐篇按应试风格（六级 / 考研阅读）生成 5 道四选一题（含答案与中文解析）；
 *  4. 每篇文章落成一份阅读文档（origin='article'），题目作为段落追加在文末、
 *     答案写入 paper_answers，阅读器原有能力（标记 / 长难句 / 阅读标记 / 答案弹层）全部可用。
 *
 * 只写 paper_* 表，不写复习 / 练习记录表。
 */
const crypto = require('crypto');
const path = require('path');
const { extractPaper } = require('./extract.js');
const { ensureArticleSchema, ensureAnswerSchema } = require('./migrate.js');
const { normalizeTitle } = require('./normalize.js');

const ctx = { getDb: null, getSettings: null, aiStatus: null, aiComplete: null };

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
  if (options.getSettings) ctx.getSettings = options.getSettings;
  if (options.aiStatus) ctx.aiStatus = options.aiStatus;
  if (options.aiComplete) ctx.aiComplete = options.aiComplete;
}

function db() {
  if (!ctx.getDb) throw new Error('阅读服务尚未初始化');
  const target = ctx.getDb();
  try { require('../../translationReview.js').ensureSchema(target); } catch { /* 已有 schema */ }
  try { ensureAnswerSchema(target); } catch { /* 已有表 */ }
  ensureArticleSchema(target);
  return target;
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function aiReady(settings) {
  let status = { available: false };
  try {
    status = (ctx.aiStatus ? ctx.aiStatus(settings ?? (ctx.getSettings ? ctx.getSettings() : null)) : null) || { available: false };
  } catch { status = { available: false }; }
  return Boolean(status.available && ctx.aiComplete);
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
}

async function callJson({ system, user, maxTokens, timeout, requestId, settings, failCode, failLabel }) {
  let content = '';
  try {
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeout) : undefined;
    const result = await ctx.aiComplete({
      system, messages: [{ role: 'user', content: user }], maxTokens, fast: true, signal, requestId, settings,
    });
    if (result && result.success === false) return { ok: false, code: `${failCode}-2`, message: result.error || `${failLabel}失败` };
    content = String((result && result.content) || '');
  } catch (error) {
    if (error && (error.name === 'AbortError' || /abort/i.test(String(error.message || '')))) {
      return { ok: false, code: `${failCode}-9`, message: '已取消' };
    }
    return { ok: false, code: `${failCode}-3`, message: (error && error.message) || `${failLabel}失败` };
  }
  const parsed = extractJson(content);
  if (!parsed) return { ok: false, code: `${failCode}-4`, message: 'AI 未给出可用结果' };
  return { ok: true, data: parsed };
}

/* ------------------------------ 纯函数 ------------------------------ */

/** 把 AI 返回的文章范围规范化为 [{ title, start, end }]，过滤越界与重叠。 */
function normalizeArticles(raw, paragraphCount) {
  const total = Math.max(0, Number(paragraphCount) || 0);
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.articles) ? raw.articles : []);
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    let start = Number(item.start ?? item.startIdx ?? item.from);
    let end = Number(item.end ?? item.endIdx ?? item.to);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    start = Math.max(0, Math.min(total - 1, Math.trunc(start)));
    end = Math.max(0, Math.min(total - 1, Math.trunc(end)));
    if (end < start) [start, end] = [end, start];
    if (end - start < 1) continue; // 至少两段才成篇
    out.push({ title: String(item.title || '').trim(), start, end });
  }
  out.sort((a, b) => a.start - b.start);
  const cleaned = [];
  let cursor = 0;
  for (const item of out) {
    const start = Math.max(item.start, cursor);
    if (item.end - start < 1) continue;
    cleaned.push({ ...item, start });
    cursor = item.end + 1;
  }
  return cleaned;
}

/** 规范化 AI 生成的题目：5 道四选一，答案字母 A–D，中文解析。 */
function normalizeGeneratedQuestions(raw, limit = 5) {
  const list = Array.isArray(raw) ? raw : (Array.isArray(raw?.questions) ? raw.questions : []);
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const stem = String(item.stem ?? item.question ?? item.content ?? '').replace(/\s+/g, ' ').trim();
    if (!stem) continue;
    let options = [];
    const rawOptions = item.options;
    if (Array.isArray(rawOptions)) {
      options = rawOptions.map((opt) => {
        if (opt && typeof opt === 'object') return String(opt.content ?? opt.text ?? opt.value ?? '').trim();
        return String(opt ?? '').trim();
      });
    } else if (rawOptions && typeof rawOptions === 'object') {
      options = ['A', 'B', 'C', 'D'].map((key) => String(rawOptions[key] ?? rawOptions[key.toLowerCase()] ?? '').trim());
    }
    options = options
      .map((opt) => String(opt || '').replace(/^[A-D][).、:：]\s*/i, '').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (options.length < 4) continue;
    options = options.slice(0, 4);
    let answer = String(item.answer ?? item.correct ?? item.key ?? '').trim();
    const letter = answer.toUpperCase().match(/^[A-D]/)?.[0] || '';
    if (letter) {
      answer = letter;
    } else {
      const idx = options.findIndex((opt) => opt.toLowerCase() === answer.toLowerCase());
      if (idx < 0) continue;
      answer = String.fromCharCode(65 + idx);
    }
    const analysis = String(item.analysis ?? item.explanation ?? item.explain ?? '').replace(/\s+/g, ' ').trim();
    out.push({ stem, options, answer, analysis });
    if (out.length >= limit) break;
  }
  return out;
}

/** 题目段落文本：阅读器 parseQuestions 按「题号. + 题干 + A)–D)」解析，答案另存 paper_answers。 */
function formatQuestionParagraph(no, question) {
  const stem = String(question?.stem || '').replace(/\s+/g, ' ').trim();
  const options = (question?.options || []).map((opt) => String(opt || '').replace(/\s+/g, ' ').trim());
  const letters = ['A', 'B', 'C', 'D'];
  const optionText = options.slice(0, 4).map((opt, index) => `${letters[index]})${opt}`).join(' ');
  // 题号补零成两位：阅读器按「两位题号 + . + 大写字母」识别题目段落（1 → 01）
  return `${String(Number(no)).padStart(2, '0')}. ${stem} ${optionText}`.trim();
}

/** 把段落列表压成给 AI 识别文章边界的大纲（编号: 摘要）。 */
function buildOutline(paragraphs, maxChars = 12000) {
  const lines = [];
  let used = 0;
  for (let i = 0; i < paragraphs.length; i += 1) {
    const text = String(paragraphs[i] || '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const line = `${i}: ${text.slice(0, 100)}`;
    if (used + line.length + 1 > maxChars) break;
    used += line.length + 1;
    lines.push(line);
  }
  return lines.join('\n');
}

/* ------------------------------ AI 提示词 ------------------------------ */

const SPLIT_SYSTEM = '你是英语外刊编辑。用户上传的文档可能包含一篇或多篇文章。'
  + '请根据给出的段落列表（格式为「段落编号: 开头摘要」）判断文档包含几篇文章，并给出每篇文章的标题与起止段落编号（含首尾，编号必须来自列表）。'
  + '注意：同一篇文章的标题、导语、正文、图注属于同一篇；不同文章通常有新标题/新导语/新主题。'
  + '只输出 JSON：{"articles":[{"title":"文章标题","start":0,"end":12}]}，不要输出其他文字。';

const QUESTION_SYSTEM = '你是大学英语六级 / 考研英语命题专家。请根据用户提供的英文外刊文章，按标准化考试的阅读理解命题风格出 5 道四选一单项选择题。'
  + '5 道题尽量覆盖：主旨大意、细节理解、推理判断、词义/句意猜测、观点态度或篇章结构；'
  + '题干与选项均用英文，选项必须恰好 4 个且只有 1 个正确（干扰项要似是而非）；'
  + '每题给出正确答案字母与中文简明解析（说明原文依据）。'
  + '只输出 JSON：{"questions":[{"stem":"题干","options":["选项A","选项B","选项C","选项D"],"answer":"A","analysis":"中文解析"}]}，不要输出其他文字。';

/**
 * 判断抽取出的段落更像词汇表 / 中文笔记而不是英文文章：
 * 大量段落含中文释义、几乎没有成句的纯英文段落、段落普遍短碎。
 */
function looksLikeVocabularyList(paragraphs) {
  const list = (paragraphs || []).map((text) => String(text || '').trim()).filter(Boolean);
  if (list.length < 8) return false;
  let cjk = 0;
  let prose = 0;
  let totalLen = 0;
  for (const text of list) {
    totalLen += text.length;
    const hasCjk = /[\u3400-\u9fff]/.test(text);
    if (hasCjk) cjk += 1;
    const words = (text.match(/[A-Za-z][A-Za-z'’-]*/g) || []).length;
    if (!hasCjk && words >= 8) prose += 1;
  }
  const cjkRatio = cjk / list.length;
  const proseRatio = prose / list.length;
  const avgLen = totalLen / list.length;
  return cjkRatio >= 0.3 && proseRatio < 0.35 && avgLen < 90;
}

/* ------------------------------ 落库 ------------------------------ */

function persistArticle({ extracted, range, title, bodyParagraphs, questions, filePath }) {
  const target = db();
  const paperId = makeId('paper');
  const now = nowIso();
  const fileBase = path.basename(String(filePath || ''));
  const hash = crypto.createHash('sha256').update(`${filePath}|${title}|${now}`).digest('hex').slice(0, 32);
  const bodyCount = bodyParagraphs.length;
  // 插图：全局 insertBefore 换算成文章内下标（在 body 第 idx 段之前；idx==bodyCount 表示正文末尾）
  const figures = [];
  for (const img of extracted.images || []) {
    const before = Number(img.insertBefore);
    if (!Number.isFinite(before)) continue;
    if (before < range.start || before > range.end + 1) continue;
    const local = before - range.start;
    if (local < 0 || local > bodyCount) continue;
    figures.push({ idx: local, width: Number(img.width) || 0, height: Number(img.height) || 0, pageNo: img.pageNo ?? null, data: img.data });
  }

  target.transaction(() => {
    target.prepare(`
      INSERT INTO paper_documents (
        id, title, file_name, kind, source_path, page_count, created_at, updated_at,
        title_norm, source_hash, extract_status, section_count, question_count, noise_count,
        answer_status, rule_version, extract_confidence, needs_review, origin, article_meta
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      paperId, title, fileBase, 'article', String(filePath || ''), extracted.pageCount || 0, now, now,
      normalizeTitle(title), hash, 'ready', 1, questions.length, 0,
      questions.length ? 'ready' : 'none', 'article-ai-1', 'high', 0, 'article',
      JSON.stringify({ source: extracted.kind || 'txt', figures: figures.length }),
    );

    const insertParagraph = target.prepare(`
      INSERT INTO paper_paragraphs (
        id, paper_id, idx, text, is_heading, section, block_key, block_order, block_label,
        question_no, page_no, confidence, needs_review, noise_reason, is_noise
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    bodyParagraphs.forEach((text, index) => {
      insertParagraph.run(
        `${paperId}_p${index}`, paperId, index, text, 0, 'reading', 'blk_article', 1, 'reading',
        null, null, 'high', 0, '', 0,
      );
    });
    questions.forEach((question, index) => {
      const no = index + 1;
      const idx = bodyCount + index;
      insertParagraph.run(
        `${paperId}_p${idx}`, paperId, idx, formatQuestionParagraph(no, question), 0, 'reading', 'blk_article', 1, 'reading',
        no, null, 'high', 0, '', 0,
      );
    });

    const insertAnswer = target.prepare(`
      INSERT INTO paper_answers (
        id, paper_id, answer_doc_id, section, question_no, question_type, answer, analysis,
        answer_source, confidence, needs_review, source_paragraph_idx, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    questions.forEach((question, index) => {
      insertAnswer.run(
        makeId('pans'), paperId, null, 'reading', index + 1, 'choice', question.answer, question.analysis || '',
        'ai', 0.9, 0, bodyCount + index, now, now,
      );
    });

    const insertFigure = target.prepare(`
      INSERT INTO paper_figures (id, paper_id, idx, width, height, page_no, data, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?)
    `);
    figures.forEach((figure) => {
      insertFigure.run(makeId('pfig'), paperId, figure.idx, figure.width, figure.height, figure.pageNo, figure.data, now, now);
    });
  })();

  return { paperId, title, paragraphs: bodyCount, questions: questions.length, figures: figures.length };
}

async function generateQuestionsFor({ title, text, requestId, settings, failCode = 'E-PAPER-422' }) {
  const res = await callJson({
    system: QUESTION_SYSTEM,
    user: JSON.stringify({ title, article: String(text || '').slice(0, 9000), questionCount: 5 }),
    maxTokens: 2600,
    timeout: 120000,
    requestId,
    settings,
    failCode,
    failLabel: '生成题目',
  });
  if (!res.ok) return { ok: false, message: res.message, code: res.code };
  const questions = normalizeGeneratedQuestions(res.data?.questions ?? res.data, 5);
  if (!questions.length) return { ok: false, message: 'AI 未返回有效题目', code: `${failCode}-4` };
  return { ok: true, questions };
}

/* ------------------------------ 对外接口 ------------------------------ */

/** 导入外刊文章：识别 1~N 篇 → 逐篇出 5 题 → 落库。 */
async function importArticles({ filePath, title = '', requestId = '' } = {}) {
  if (!filePath) return { ok: false, code: 'E-PAPER-401', message: '缺少文件路径' };
  const settings = ctx.getSettings ? ctx.getSettings() : null;
  if (!aiReady(settings)) return { ok: false, code: 'E-PAPER-420', message: '未配置 AI 服务，请先在设置中配置模型后再使用 AI 出题' };

  let extracted;
  try {
    extracted = await extractPaper(filePath, { article: true });
  } catch (error) {
    return { ok: false, code: 'E-PAPER-103', message: error?.message || '文章解析失败' };
  }
  if (!extracted?.paragraphs?.length) {
    const nonEnglish = Number(extracted?.skippedNonEnglishPages) || 0;
    return {
      ok: false,
      code: 'E-PAPER-103',
      message: nonEnglish
        ? 'PDF 没有可用的英文文字层（页面是扫描图或非英文笔记），无法用于外刊出题'
        : '文章无可读文字（可能是扫描版 PDF）',
    };
  }
  const paragraphs = extracted.paragraphs;
  if (looksLikeVocabularyList(paragraphs)) {
    return {
      ok: false,
      code: 'E-PAPER-104',
      message: '该文件看起来是词汇表或中文笔记（大量中文释义、段落零碎），不是英文文章；请改用文章原文（PDF / DOCX / TXT）出题',
    };
  }
  const fallbackTitle = String(title || extracted.title || path.basename(filePath)).trim() || '外刊文章';

  // 1) AI 识别文章边界；失败则整份按一篇文章处理
  let ranges = [];
  try {
    const outline = buildOutline(paragraphs);
    const res = await callJson({
      system: SPLIT_SYSTEM,
      user: JSON.stringify({ filename: path.basename(String(filePath || '')), paragraphs: outline }),
      maxTokens: 1200,
      timeout: 60000,
      requestId: requestId ? `${requestId}-split` : '',
      settings,
      failCode: 'E-PAPER-421',
      failLabel: '识别文章',
    });
    if (res.ok) ranges = normalizeArticles(res.data?.articles ?? res.data, paragraphs.length);
  } catch { ranges = []; }
  if (!ranges.length) ranges = [{ title: fallbackTitle, start: 0, end: paragraphs.length - 1 }];

  // 2) 逐篇出题 + 落库
  const articles = [];
  const errors = [];
  for (let i = 0; i < ranges.length; i += 1) {
    const range = ranges[i];
    const bodyParagraphs = paragraphs.slice(range.start, range.end + 1).map((text) => String(text || '').trim()).filter(Boolean);
    if (bodyParagraphs.length < 2) {
      errors.push({ title: range.title || `文章 ${i + 1}`, message: '段落过少，已跳过' });
      continue;
    }
    const articleTitle = String(range.title || '').trim() || (ranges.length === 1 ? fallbackTitle : `${fallbackTitle} · 文章 ${i + 1}`);
    const generated = await generateQuestionsFor({
      title: articleTitle,
      text: bodyParagraphs.join('\n'),
      requestId: requestId ? `${requestId}-q${i}` : '',
      settings,
    });
    const questions = generated.ok ? generated.questions : [];
    if (!generated.ok) errors.push({ title: articleTitle, message: generated.message || '生成题目失败' });
    const saved = persistArticle({
      extracted, range, title: articleTitle, bodyParagraphs, questions, filePath,
    });
    articles.push(saved);
  }

  if (!articles.length) {
    return { ok: false, code: 'E-PAPER-421', message: errors[0]?.message || '未能识别出可导入的文章' };
  }
  return {
    ok: true,
    articles,
    paperIds: articles.map((item) => item.paperId),
    count: articles.length,
    errors,
  };
}

/** 重新为某篇 AI 文章出题（替换原有 AI 题目与答案）。 */
async function regenerateQuestions({ paperId = '', requestId = '' } = {}) {
  const target = db();
  const paper = target.prepare('SELECT * FROM paper_documents WHERE id = ? AND COALESCE(is_deleted, 0) = 0').get(String(paperId || ''));
  if (!paper) return { ok: false, code: 'E-PAPER-404', message: '文章不存在或已被删除' };
  if ((paper.origin || 'paper') !== 'article') return { ok: false, code: 'E-PAPER-405', message: '只有 AI 出题文章支持重新出题' };
  const settings = ctx.getSettings ? ctx.getSettings() : null;
  if (!aiReady(settings)) return { ok: false, code: 'E-PAPER-420', message: '未配置 AI 服务，请先在设置中配置模型' };

  const bodyRows = target.prepare(`
    SELECT id, text FROM paper_paragraphs WHERE paper_id = ? AND question_no IS NULL ORDER BY idx ASC
  `).all(paper.id);
  if (!bodyRows.length) return { ok: false, code: 'E-PAPER-301', message: '文章正文为空' };
  const generated = await generateQuestionsFor({
    title: paper.title,
    text: bodyRows.map((row) => row.text).join('\n'),
    requestId,
    settings,
    failCode: 'E-PAPER-423',
  });
  if (!generated.ok) return { ok: false, code: 'E-PAPER-423', message: generated.message || '生成题目失败' };
  const questions = generated.questions;
  const now = nowIso();
  const bodyCount = bodyRows.length;

  target.transaction(() => {
    target.prepare('DELETE FROM paper_paragraphs WHERE paper_id = ? AND question_no IS NOT NULL').run(paper.id);
    target.prepare("DELETE FROM paper_answers WHERE paper_id = ? AND answer_source = 'ai'").run(paper.id);
    const insertParagraph = target.prepare(`
      INSERT INTO paper_paragraphs (
        id, paper_id, idx, text, is_heading, section, block_key, block_order, block_label,
        question_no, page_no, confidence, needs_review, noise_reason, is_noise
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const insertAnswer = target.prepare(`
      INSERT INTO paper_answers (
        id, paper_id, answer_doc_id, section, question_no, question_type, answer, analysis,
        answer_source, confidence, needs_review, source_paragraph_idx, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    questions.forEach((question, index) => {
      const no = index + 1;
      const idx = bodyCount + index;
      insertParagraph.run(
        `${paper.id}_p${idx}`, paper.id, idx, formatQuestionParagraph(no, question), 0, 'reading', 'blk_article', 1, 'reading',
        no, null, 'high', 0, '', 0,
      );
      insertAnswer.run(
        makeId('pans'), paper.id, null, 'reading', no, 'choice', question.answer, question.analysis || '',
        'ai', 0.9, 0, idx, now, now,
      );
    });
    target.prepare('UPDATE paper_documents SET question_count = ?, answer_status = ?, updated_at = ? WHERE id = ?')
      .run(questions.length, 'ready', now, paper.id);
  })();

  return { ok: true, paperId: paper.id, questions: questions.length };
}

function figures({ paperId = '' } = {}) {
  const rows = db().prepare(`
    SELECT id, idx, width, height, page_no, data FROM paper_figures WHERE paper_id = ? ORDER BY idx ASC, created_at ASC
  `).all(String(paperId || ''));
  return { ok: true, figures: rows.map((row) => ({ id: row.id, idx: row.idx, width: row.width, height: row.height, pageNo: row.page_no, data: row.data })) };
}

function listArticles() {
  const rows = db().prepare(`
    SELECT d.id, d.title, d.created_at, d.question_count,
      (SELECT COUNT(*) FROM paper_paragraphs p WHERE p.paper_id = d.id AND p.question_no IS NULL) AS body_count
    FROM paper_documents d
    WHERE COALESCE(d.is_deleted, 0) = 0 AND COALESCE(d.origin, 'paper') = 'article'
    ORDER BY d.created_at DESC
  `).all();
  return { ok: true, articles: rows.map((row) => ({ id: row.id, title: row.title, createdAt: row.created_at, questionCount: row.question_count, bodyCount: row.body_count })) };
}

module.exports = {
  attach,
  importArticles,
  regenerateQuestions,
  figures,
  listArticles,
  normalizeArticles,
  normalizeGeneratedQuestions,
  formatQuestionParagraph,
  buildOutline,
  looksLikeVocabularyList,
};

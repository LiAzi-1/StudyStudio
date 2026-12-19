'use strict';
/**
 * 试卷结构提取纯函数（T-PR-P1-03）。
 * 顺序固定：噪声标记 → 分区 → 块/题号。同输入输出逐字节一致（elapsedMs 由调用方注入）。
 */

const crypto = require('crypto');
const { SECTIONS, CONFIDENCES, RULE_VERSION } = require('./constants.js');
const { normalizeTitle } = require('./normalize.js');

const ROMAN_CHARS = 'ivx\\u2160-\\u217f0-9';
const PREFIX_SECTION = new RegExp(
  `\\b(?:part|section)\\s+[${ROMAN_CHARS}]+\\s*[.：:、)]?\\s*(writing|listening|reading|translation|写作|阅读|听力|翻译)`,
  'i',
);
const ANSWER_KEY = /^(answer\s*key|answers|参考答案|答案与解析|答案)/i;
const KEYWORD_SECTION = [
  [/^(listening|听力)/i, 'listening'],
  [/^(reading|阅读)/i, 'reading'],
  [/^(writing|写作)/i, 'writing'],
  [/^(translation|翻译)/i, 'writing'],
];

const PAGE_NUMBER = /^[-—–]?\s*\d{1,3}\s*[-—–]?$/;
// 真实 PDF 常把题号与题干粘连（36.Jackson / 46.What）：分隔符后无空格时，
// 仅在后接大写字母或左括号时才认作题号，避免把小数（3.5）与日期（2024.6）误判。
const QUESTION_PATTERN = /^\s*(?:\((\d{1,3})\)|(\d{1,3})(?:[.、)]\s+|[.、)](?=[A-Z(])))|^\s*(?:section\s+[a-d]|part\s+[ivx]+|passage\s+[a-d])\b/i;
const BLOCK_TITLE = null;

function blockTitleOf(text) {
  const head = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (!head) return '';
  const part = head.match(/^part\s+[ivx\u2160-\u217f0-9]+\s*[.：:、)]?\s*(?:reading comprehension|listening comprehension|writing|translation)/i);
  if (part) return part[0].replace(/\s+/g, ' ').slice(0, 60);
  const section = head.match(/^section\s+[a-d]\b/i);
  if (section) return section[0].slice(0, 20);
  const passage = head.match(/^passage\s+[a-z0-9]+\b/i);
  if (passage) return passage[0].slice(0, 20);
  const questions = head.match(/^questions?\s+\d+\s*(?:to|-)\s*\d+/i);
  if (questions) return questions[0].slice(0, 20);
  return '';
}

function sha1(text) {
  return crypto.createHash('sha1').update(String(text || '')).digest('hex').slice(0, 10);
}

function sectionOfWord(word) {
  const value = String(word || '').toLowerCase();
  if (value === 'listening' || value === '听力') return 'listening';
  if (value === 'reading' || value === '阅读') return 'reading';
  if (value === 'writing' || value === '写作') return 'writing';
  if (value === 'translation' || value === '翻译') return 'writing';
  return null;
}

function detectSectionHeading(text, headings, index) {
  const value = String(text || '').trim();
  if (!value) return null;
  const head = value.slice(0, 200);

  if (ANSWER_KEY.test(head)) return 'answer_key';

  // 真实 CET 卷常把 "Part I Writing (30 minutes) Directions:..." 提取成同一段，
  // 因此带 Part/Section 前缀的标题不受 80 字限制；罗马数字兼容 Unicode Ⅱ/Ⅲ。
  const prefixed = head.match(PREFIX_SECTION);
  if (prefixed) return sectionOfWord(prefixed[1]);

  if (value.length > 80) return null;
  if (!headings?.[index] && value.length > 40) return null;
  for (const [pattern, section] of KEYWORD_SECTION) {
    if (pattern.test(value)) return section;
  }
  return null;
}

function looksLikeHeader(text) {
  const value = String(text || '').trim();
  return value.length <= 60
    && !/[.!?。！？]$/.test(value)
    && /\b(19|20)\d{2}\b|大学|学院|考试|examination|college|university/i.test(value);
}

function looksLikeAnswerDense(text) {
  const value = String(text || '');
  const letters = (value.match(/[A-Za-z]/g) || []).length;
  const digits = (value.match(/\d/g) || []).length;
  return digits > 0 && letters > 0 && digits / Math.max(letters + digits, 1) >= 0.6;
}

function markNoise(paragraphs, items, headings) {
  const metas = paragraphs.map((text, index) => ({
    index,
    text: String(text || ''),
    noiseReason: '',
    isNoise: 0,
  }));

  const compactOf = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const headerCounts = new Map();
  const compactCounts = new Map();
  paragraphs.forEach((text, index) => {
    const key = compactOf(text);
    if (!key) return;
    if (key.length <= 30) compactCounts.set(key, (compactCounts.get(key) || 0) + 1);
    const item = items?.[index];
    if (item?.inPageFirst && looksLikeHeader(text)) {
      const headerKey = key.toLowerCase();
      headerCounts.set(headerKey, (headerCounts.get(headerKey) || 0) + 1);
    }
  });

  const total = paragraphs.length;
  for (let index = 0; index < paragraphs.length; index += 1) {
    const text = String(paragraphs[index] || '').trim();
    const compact = compactOf(text);
    const item = items?.[index];
    if (!text) { metas[index].noiseReason = 'empty'; continue; }

    // 长段保护：>120 字且无页码/页眉特征，一律不判 noise
    const longProtected = text.length > 120;

    if (PAGE_NUMBER.test(text) && text.length <= 12 && !longProtected) {
      metas[index].noiseReason = 'page_number';
      metas[index].isNoise = 1;
      continue;
    }
    // 店铺/公众号/扫码等广告水印
    if (!longProtected && /(?:淘宝|天猫|图书专营|企业店|扫码|公众号|微信|QQ群)/i.test(compact)) {
      metas[index].noiseReason = 'watermark';
      metas[index].isNoise = 1;
      continue;
    }
    // 重复出现的短行（不同页的同一水印/页眉，空白差异已归一）
    if (!longProtected && compact.length <= 30 && (compactCounts.get(compact) || 0) >= 3) {
      metas[index].noiseReason = 'watermark';
      metas[index].isNoise = 1;
      continue;
    }
    // · 2024年6月六级真题(第一套) · 3 这类页眉/页脚
    if (!longProtected && compact.length <= 40
      && /(?:真题|大学英语|考试).{0,24}[·•]|[·•].{0,24}(?:真题|大学英语|考试)/i.test(compact)) {
      metas[index].noiseReason = 'header';
      metas[index].isNoise = 1;
      continue;
    }
    if (item?.inPageFirst && headerCounts.get(compact.toLowerCase()) >= 2 && !longProtected) {
      metas[index].noiseReason = 'header';
      metas[index].isNoise = 1;
      continue;
    }
    if (item?.inPageLast && text.length <= 40 && (PAGE_NUMBER.test(text) || /^\d{1,3}$/.test(text)) && !longProtected) {
      metas[index].noiseReason = 'footer';
      metas[index].isNoise = 1;
      continue;
    }
    if (text.length <= 120 && /listening|听力|conversation|directions:/i.test(text) && !headings?.[index]) {
      metas[index].noiseReason = 'listening_note';
      metas[index].isNoise = 1;
      continue;
    }
    const tailStart = Math.floor(total * 0.8);
    if (index >= tailStart && looksLikeAnswerDense(text) && !longProtected) {
      metas[index].noiseReason = 'answer_key';
      metas[index].isNoise = 1;
    }
  }
  return metas;
}

function assignSections(paragraphs, headings, noiseMetas) {
  const sections = [];
  let current = 'reading';
  let sawSectionSignal = false;
  let answerTail = false;

  for (let index = 0; index < paragraphs.length; index += 1) {
    const noise = noiseMetas[index];
    const heading = detectSectionHeading(paragraphs[index], headings, index);
    if (heading) {
      current = heading;
      sawSectionSignal = true;
      answerTail = heading === 'answer_key';
      if (!sections.includes(heading)) sections.push(heading);
    } else if (answerTail) {
      current = 'answer_key';
    } else if (!sawSectionSignal) {
      // 卷首只覆盖开头连续的短标题行；一旦进入正文或离开卷首窗口，必须恢复 reading，
      // 否则没有 Part/Section 标题的普通 PDF 会整份落入 front_matter，阅读区为空。
      const isFrontMatter = index < Math.max(1, Math.floor(paragraphs.length * 0.05))
        && String(paragraphs[index]).trim().length < 80
        && !/[.!?。！？]$/.test(String(paragraphs[index]).trim());
      if (isFrontMatter) current = 'front_matter';
      else if (current === 'front_matter') current = 'reading';
      if (!sections.includes(current)) sections.push(current);
    }
    noise.section = SECTIONS.includes(current) ? current : 'reading';
    if (!sections.includes(noise.section)) sections.push(noise.section);
  }

  return { sections, sawSectionSignal, note: sawSectionSignal ? '' : '未识别到明确分区' };
}

function extractStructure({ paragraphs = [], headings = [], items = [], options = {} } = {}) {
  const noiseMetas = markNoise(paragraphs, items, headings);
  const { sections, sawSectionSignal, note } = assignSections(paragraphs, headings, noiseMetas);

  const blocks = [];
  const blockKeys = new Map();
  const paragraphMeta = [];
  const questionNos = [];
  let currentBlock = null;
  let lastQuestion = 0;
  let truncated = false;
  const sectionOrder = new Map();

  for (let index = 0; index < paragraphs.length; index += 1) {
    const text = String(paragraphs[index] || '').trim();
    const meta = noiseMetas[index];
    const previousSection = index > 0 ? noiseMetas[index - 1].section : null;
    let headingTitle = blockTitleOf(text);
    // Section C 只是 Passage One/Two 的导语，不单独成块；并入前一阅读块。
    if (headingTitle === 'Section C' && /^passage\s/i.test(String(paragraphs[index + 1] || ''))) {
      headingTitle = '';
    }

    let startsBlock = false;
    if (!currentBlock) startsBlock = true;
    else if (meta.section !== previousSection) startsBlock = true;
    else if (headingTitle) startsBlock = true;
    else if (items?.[index]?.pageNo && items?.[index - 1]?.pageNo !== items[index].pageNo && text.length < 120) startsBlock = true;

    let questionNo = 0;
    const head = text.slice(0, 12);
    if (QUESTION_PATTERN.test(head)) {
      const match = head.match(/(\d{1,3})/);
      questionNo = match ? Number(match[1]) : 0;
      if (questionNos.length >= 200) truncated = true;
      else if (questionNo > 0) questionNos.push(questionNo);
      if (currentBlock && questionNo > 0 && lastQuestion && questionNo !== lastQuestion + 1 && questionNo < lastQuestion) {
        meta.needsReview = 1;
      }
      if (currentBlock && questionNo > 0) lastQuestion = questionNo;
      if (currentBlock && questionNo > 0 && (questionNo - lastQuestion) > 1) startsBlock = true;
    }

    if (startsBlock) {
      const sectionLabel = meta.section;
      const baseKey = `blk_${sha1(`${normalizeTitle(headingTitle)}|${text.slice(0, 40)}`)}`;
      const count = blockKeys.get(baseKey) || 0;
      blockKeys.set(baseKey, count + 1);
      const blockKey = count === 0 ? baseKey : `${baseKey}-${count + 1}`;
      const order = (sectionOrder.get(meta.section) || 0) + 1;
      sectionOrder.set(meta.section, order);
      const label = `${sectionLabel}${headingTitle ? ` · ${headingTitle}` : ''}`.slice(0, 60);
      currentBlock = { blockKey, section: meta.section, blockLabel: label, blockOrder: order, paragraphCount: 0, questionNos: [], needsReview: 0 };
      blocks.push(currentBlock);
      lastQuestion = 0;
    }

    if (currentBlock) {
      currentBlock.paragraphCount += 1;
      if (questionNo > 0) currentBlock.questionNos.push(questionNo);
      if (meta.needsReview) currentBlock.needsReview = 1;
    }
    paragraphMeta.push({
      section: meta.section,
      blockKey: currentBlock?.blockKey || '',
      blockLabel: currentBlock?.blockLabel || '',
      blockOrder: currentBlock?.blockOrder || 0,
      questionNo: questionNo || null,
      noiseReason: meta.noiseReason || '',
      isNoise: meta.isNoise || 0,
      confidence: 'medium',
      needsReview: meta.needsReview || 0,
      pageNo: items?.[index]?.pageNo ?? null,
    });
  }

  const noiseCount = paragraphMeta.filter((meta) => meta.isNoise).length;
  const readingCount = paragraphMeta.filter((meta) => meta.section === 'reading' && !meta.isNoise).length;
  const answerCount = paragraphMeta.filter((meta) => meta.section === 'answer_key').length;
  const longParagraph = paragraphs.some((text) => String(text || '').length > 2000);
  const flags = {
    noReading: readingCount === 0,
    fewQuestions: questionNos.length < 3,
    highNoise: paragraphs.length > 0 && noiseCount / paragraphs.length > 0.4,
    answerOnly: paragraphMeta.length > 0 && answerCount / paragraphMeta.length > 0.5,
    longParagraph,
  };

  const signalCount = (sawSectionSignal ? 1 : 0) + (questionNos.length >= 3 ? 1 : 0);
  const confidence = signalCount >= 2 ? 'high' : signalCount === 1 ? 'medium' : 'low';
  for (const meta of paragraphMeta) {
    if (meta.section === 'reading' && !meta.isNoise) meta.confidence = confidence;
    if (confidence === 'low' && meta.section === 'reading' && !meta.isNoise) meta.needsReview = 1;
  }

  return {
    ruleVersion: RULE_VERSION,
    sections: SECTIONS.filter((section) => paragraphMeta.some((meta) => meta.section === section)).map((section) => ({
      section,
      paragraphs: paragraphMeta.filter((meta) => meta.section === section).length,
    })),
    blocks,
    paragraphMeta,
    questionNos: truncated ? questionNos.slice(0, 200) : questionNos,
    truncated,
    noiseCount,
    headerSamples: [...new Set(paragraphs.filter((text) => looksLikeHeader(text)).map((text) => String(text).trim()))].slice(0, 5),
    confidence,
    flags,
    note: options.note ?? note,
    extractVersion: RULE_VERSION,
  };
}

module.exports = { extractStructure, detectSectionHeading, looksLikeHeader, looksLikeAnswerDense };
'use strict';
/**
 * 例句长难句拆解（规则兜底，离线可用）：输出与 CETPath 对齐的结构化成分。
 * 结果只读展示，不进入判分。
 *
 * 结构：{ en, main:[{t,r}], parts:[{t,r,of,note}], points:[], zh }
 * - main：主干成分（主语 / 谓语 / 宾语 | 表语），按句中先后
 * - parts：从句与修饰成分，号码与正文一致
 */

const { SENTENCE_MAX_CHARS } = require('../phrase/constants.js');
const { STOPWORDS } = require('./morphemes.js');

const CLAUSE_MARKERS = [
  'that', 'which', 'who', 'whom', 'whose', 'when', 'while', 'if',
  'because', 'although', 'though', 'since', 'as', 'whether', 'where',
];

const ATTRIBUTIVE = new Set(['that', 'which', 'who', 'whom', 'whose']);
const ADVERBIAL = new Set(['when', 'while', 'if', 'because', 'although', 'though', 'since', 'as', 'whether', 'where']);

const PREPOSITIONS = new Set([
  'in', 'on', 'at', 'for', 'with', 'without', 'by', 'from', 'to', 'of', 'about',
  'into', 'over', 'under', 'through', 'during', 'among', 'between', 'against', 'upon',
]);

const AUX = new Set([
  'is', 'are', 'was', 'were', 'am', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'shall', 'should', 'can', 'could', 'may',
  'might', 'must',
]);

const COMMON_VERBS = new Set([
  'witness', 'witnesses', 'witnessed', 'show', 'shows', 'showed', 'shown', 'make', 'makes', 'made',
  'take', 'takes', 'took', 'taken', 'give', 'gives', 'gave', 'given', 'lead', 'leads', 'led',
  'cause', 'causes', 'caused', 'bring', 'brings', 'brought', 'remain', 'remains', 'remained',
  'become', 'becomes', 'became', 'seem', 'seems', 'seemed', 'suggest', 'suggests', 'suggested',
  'indicate', 'indicates', 'indicated', 'prove', 'proves', 'proved', 'mean', 'means', 'meant',
  'need', 'needs', 'needed', 'use', 'uses', 'used', 'help', 'helps', 'helped', 'allow', 'allows',
  'allowed', 'enable', 'enables', 'enabled', 'improve', 'improves', 'improved', 'increase',
  'increases', 'increased', 'reduce', 'reduces', 'reduced', 'affect', 'affects', 'affected',
  'influence', 'influences', 'influenced', 'play', 'plays', 'played', 'rise', 'rises', 'rose',
  'grow', 'grows', 'grew', 'grown', 'change', 'changes', 'changed', 'create', 'creates', 'created',
  'provide', 'provides', 'provided', 'require', 'requires', 'required', 'include', 'includes',
  'included', 'consider', 'considers', 'considered', 'believe', 'believes', 'believed', 'think',
  'thinks', 'thought', 'know', 'knows', 'knew', 'known', 'find', 'finds', 'found', 'get', 'gets',
  'got', 'keep', 'keeps', 'kept', 'put', 'puts', 'say', 'says', 'said', 'tell', 'tells', 'told',
  'see', 'sees', 'saw', 'seen', 'look', 'looks', 'looked', 'appear', 'appears', 'appeared',
  'happen', 'happens', 'happened', 'occur', 'occurs', 'occurred', 'exist', 'exists', 'existed',
  'depend', 'depends', 'depended', 'differ', 'differs', 'differed', 'result', 'results', 'resulted',
  'argue', 'argues', 'argued', 'claim', 'claims', 'claimed', 'state', 'states', 'stated',
]);

/** 带下标的英文词元；标点单独成 token，方便按原文切片 */
function tokenize(text) {
  const tokens = [];
  const re = /[A-Za-z][A-Za-z']*|[0-9]+|[^\sA-Za-z0-9]/g;
  let match;
  while ((match = re.exec(text))) {
    tokens.push({ text: match[0], start: match.index, end: match.index + match[0].length, isWord: /^[A-Za-z0-9]/.test(match[0]) });
  }
  return tokens;
}

function isVerbToken(token) {
  const word = String(token.text || '').toLowerCase();
  if (!token.isWord) return false;
  if (AUX.has(word) || COMMON_VERBS.has(word)) return true;
  if (STOPWORDS.has(word)) return false;
  return word.length >= 4 && /(ed|ing)$/.test(word);
}

function findClauseStart(words) {
  for (let index = 2; index < words.length; index += 1) {
    const marker = String(words[index].text || '').toLowerCase();
    if (!CLAUSE_MARKERS.includes(marker)) continue;
    const lookahead = words.slice(index + 1, index + 7);
    if (lookahead.some(isVerbToken) || lookahead.some((token) => /^(the|a|an|it|they|he|she|we|you|this|these|those)$/i.test(token.text))) {
      return index;
    }
  }
  return -1;
}

function clauseRole(marker) {
  const word = String(marker || '').toLowerCase();
  if (ATTRIBUTIVE.has(word)) return '定语从句';
  if (ADVERBIAL.has(word)) return '状语从句';
  return '从句';
}

function sliceOf(text, start, end) {
  return text.slice(start, end).replace(/^[\s,;]+|[\s,;.?!]+$/g, '');
}

/**
 * @param {string} example 英文例句
 * @param {{ zh?: string }} [options] zh 为句子中文翻译（卡片 prompt_zh）
 */
function ruleParse(example, options = {}) {
  const text = String(example || '').trim();
  if (!text) return { ok: false, code: 'E-BREAK-001', message: '例句为空' };
  if (text.length > SENTENCE_MAX_CHARS) return { ok: false, code: 'E-BREAK-001', message: '例句过长' };

  const words = tokenize(text).filter((token) => token.isWord);
  if (words.length < 2) return { ok: false, code: 'E-BREAK-001', message: '例句过短' };

  const clauseIndex = findClauseStart(words);
  const mainEnd = clauseIndex > 0 ? words[clauseIndex].start : text.length;
  const mainWords = clauseIndex > 0 ? words.slice(0, clauseIndex) : words;

  const verbIndex = mainWords.findIndex(isVerbToken);
  const main = [];
  if (verbIndex > 0) {
    const subject = mainWords.slice(0, verbIndex);
    let verbEnd = verbIndex + 1;
    if (AUX.has(String(mainWords[verbIndex].text).toLowerCase()) && mainWords[verbIndex + 1] && isVerbToken(mainWords[verbIndex + 1])) {
      verbEnd += 1;
    }
    const verb = mainWords.slice(verbIndex, verbEnd);
    const object = mainWords.slice(verbEnd);
    const subjectText = sliceOf(text, subject[0].start, subject[subject.length - 1].end);
    const verbText = sliceOf(text, verb[0].start, verb[verb.length - 1].end);
    const objectText = object.length ? sliceOf(text, object[0].start, object[object.length - 1].end) : '';
    if (subjectText) main.push({ t: subjectText, r: '主语' });
    if (verbText) main.push({ t: verbText, r: '谓语' });
    if (objectText) {
      const beVerb = AUX.has(String(verb[0].text).toLowerCase()) && /^(is|are|was|were|am|be|been|being)$/.test(String(verb[0].text).toLowerCase());
      main.push({ t: objectText, r: beVerb ? '表语' : '宾语' });
    }
  } else if (mainWords.length) {
    main.push({ t: sliceOf(text, mainWords[0].start, mainWords[mainWords.length - 1].end), r: '句子主干' });
  }

  const parts = [];
  if (clauseIndex > 0) {
    const marker = words[clauseIndex].text;
    const clauseText = sliceOf(text, words[clauseIndex].start, words[words.length - 1].end);
    if (clauseText) parts.push({ t: clauseText, r: clauseRole(marker), note: `由 ${marker} 引导`, start: words[clauseIndex].start });
  }

  // 介词短语：主干范围内的修饰成分
  const mainStart = words[0].start;
  for (let index = 1; index < mainWords.length - 1; index += 1) {
    const token = mainWords[index];
    if (!PREPOSITIONS.has(String(token.text).toLowerCase())) continue;
    const endWord = mainWords[Math.min(mainWords.length - 1, index + 3)];
    const phraseText = sliceOf(text, token.start, endWord.end);
    if (!phraseText || phraseText.split(/\s+/).length < 2) continue;
    const anchor = mainWords.slice(Math.max(0, index - 2), index);
    const anchorText = anchor.length ? sliceOf(text, anchor[0].start, anchor[anchor.length - 1].end) : '';
    if (parts.some((part) => part.t === phraseText)) continue;
    parts.push({
      t: phraseText,
      r: '介词短语',
      of: anchorText || undefined,
      note: '作定语或状语，可先略读',
      start: token.start,
    });
    if (parts.length >= 6) break;
  }
  parts.sort((left, right) => (left.start || 0) - (right.start || 0));
  parts.forEach((part) => { delete part.start; });

  const points = [];
  if (main.length >= 2) {
    points.push(`先抓主干：${main.map((piece) => `${piece.r}「${piece.t}」`).join(' + ')}`);
  }
  const clause = parts.find((part) => /从句/.test(part.r));
  if (clause) points.push(`${clause.note || '从句'}，先跳过再回读，不影响主干理解`);
  const modifiers = parts.filter((part) => part.r === '介词短语');
  if (modifiers.length) points.push(`有 ${modifiers.length} 处介词短语作修饰，先把它们括起来`);
  if (!points.length) points.push('按「主干 → 从句 → 修饰」的顺序拆，先找谓语动词');

  return {
    ok: true,
    mode: 'rule',
    parse: {
      en: text,
      main: main.slice(0, 6),
      parts: parts.slice(0, 8),
      points: points.slice(0, 5),
      zh: String(options.zh || '').trim(),
      hint: String(options.zh || '').trim(),
    },
  };
}

module.exports = { ruleParse, CLAUSE_MARKERS, clauseRole, tokenize };

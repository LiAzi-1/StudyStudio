'use strict';
/**
 * 记忆树（T-M3-01/02/03）：根 = 考点词组；树干 = 词根词缀公式；
 * 四枝 = 同根词 / 可替换表达 / 短语搭配 / 易混词。
 *
 * 数据全部来自 translation_cards，纯函数；不落表，由服务层做 5 分钟进程内缓存。
 *
 * 判定口径（0.7.9 重构）：
 * - 同根词：同一词族（sustain / sustainable / sustainability），用 wordFamily.relateWords
 * - 可替换表达：词库里同义的其它说法（acceptedAnswers、推荐表达），与同根词分开成枝，
 *   否则「同根词」里混着近义表达、近义表达里混着同根词，两边都不准
 * - 短语搭配：含同一中心词的多词表达
 * - 易混词：拼写几乎一样但不是同族（principle / principal、adopt / adapt），
 *   或者 AI 补充时明确标为易混的拓展词
 */

const { jaccard, normalizeVariant } = require('../phrase/variants.js');
const { analyzePhrase, pickHeadword } = require('./morphemes.js');
const { relateWords, familyScore, guessPos, isSingleWord, editDistance } = require('./wordFamily.js');

const WORD_SPLIT = /[^a-z0-9']+/;
const BRANCH_LIMIT = 8;

function wordsOf(text) {
  return normalizeVariant(text).split(WORD_SPLIT).filter(Boolean);
}

function parseBlocks(value) {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map((item) => String(item)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** 推荐表达是 {en, zh} 列表（老数据可能是纯字符串） */
function parseRecommendations(value) {
  let list = [];
  if (Array.isArray(value)) list = value;
  else {
    try {
      const parsed = JSON.parse(value || '[]');
      list = Array.isArray(parsed) ? parsed : [];
    } catch {
      list = [];
    }
  }
  return list
    .map((item) => (typeof item === 'string'
      ? { en: String(item).trim(), zh: '' }
      : { en: String(item?.en || '').trim(), zh: String(item?.zh || '').trim() }))
    .filter((item) => item.en);
}

function normalizeCard(card = {}) {
  return {
    cardId: card.cardId || card.id || '',
    focusEn: String(card.focusEn || card.focus_en || '').trim(),
    tag: String(card.tag || '').trim(),
    deckId: card.deckId || card.deck_id || '',
    acceptedAnswers: Array.isArray(card.acceptedAnswers)
      ? card.acceptedAnswers
      : Array.isArray(card.accepted_answers) ? card.accepted_answers : [],
    recommendations: Array.isArray(card.recommendations)
      ? card.recommendations
      : parseRecommendations(card.recommendations_json),
    exampleEn: String(card.exampleEn || card.example_en || card.answer_en || '').trim(),
    hintZh: String(card.hintZh || card.hint_zh || '').trim(),
    state: Number(card.state) || 0,
    blocks: parseBlocks(card.blocks || card.focus_blocks),
    isExtension: Boolean(Number(card.isExtension ?? card.is_extension ?? 0)),
    extKind: String(card.extKind || card.ext_kind || '').trim(),
    extParentKey: String(card.extParentKey || card.ext_parent_key || '').trim(),
  };
}

/** 判断某卡片表达里是否出现某个整词 */
function containsWord(text, word) {
  const target = String(word || '').toLowerCase();
  if (!target) return false;
  return wordsOf(text).includes(target);
}

function buildFormula(subject) {
  const analysis = analyzePhrase(subject.focusEn);
  if (!analysis) return null;
  const parts = [];
  if (analysis.prefix) parts.push({ role: 'prefix', text: analysis.prefix.text, meaning: analysis.prefix.meaning });
  if (analysis.root) parts.push({ role: 'root', text: analysis.root.text, meaning: analysis.root.meaning });
  if (analysis.suffix) parts.push({ role: 'suffix', text: analysis.suffix.text, meaning: analysis.suffix.meaning });
  if (!parts.some((part) => part.role === 'root') && parts.length < 2) return null;
  return { parts, result: analysis.word };
}

/**
 * 同义替换（acceptedAnswers / 推荐表达）按词族归位：
 * 与原词同族的进「同根词」，其余进「可替换表达」。
 * 历史数据里 AI 把同根词写进了推荐表达，这里读时纠正，不改库。
 */
function splitVariants(subject, headword) {
  const kin = [];
  const variant = [];
  const seen = new Set();

  const push = (text, gloss, source) => {
    const raw = String(text || '').trim();
    if (!raw) return;
    const key = normalizeVariant(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);
    const relation = isSingleWord(raw) ? relateWords(headword, raw) : null;
    const item = {
      text: raw,
      gloss: gloss || subject.hintZh,
      cardId: subject.cardId,
      state: subject.state,
      source,
      pos: guessPos(raw),
    };
    if (relation === 'kin') kin.push({ ...item, kind: 'word', relation: 'kin' });
    else variant.push({ ...item, kind: 'variant', relation: 'synonym' });
  };

  for (const text of subject.acceptedAnswers) push(text, subject.hintZh, 'accepted');
  for (const item of subject.recommendations) push(item.en, item.zh, 'recommend');
  return { kin, variant };
}

function buildRelations({ root, cards = [] } = {}) {
  const subject = normalizeCard(root);
  if (!subject.focusEn) return { ok: false, code: 'E-TREE-001', root: null, branches: [] };

  const subjectWords = wordsOf(subject.focusEn);
  const headword = pickHeadword(subject.focusEn);
  const subjectSingle = subjectWords.length <= 1;
  const subjectKey = normalizeVariant(subject.focusEn);
  const others = (Array.isArray(cards) ? cards : [])
    .map(normalizeCard)
    .filter((card) => card.focusEn && card.cardId !== subject.cardId);

  const { kin: kinVariants, variant: synonyms } = splitVariants(subject, headword);

  const kinCards = [];
  const phrases = [];
  const confusables = [];
  const claimed = new Set([...kinVariants, ...synonyms].map((item) => normalizeVariant(item.text)));

  for (const card of others) {
    const key = normalizeVariant(card.focusEn);
    if (!key || key === subjectKey || claimed.has(key)) continue;
    const cardWords = wordsOf(card.focusEn);
    const cardSingle = cardWords.length <= 1;
    const cardHead = cardSingle ? card.focusEn : pickHeadword(card.focusEn);

    // AI 补充的拓展词直接按它声明的类型归位（语义易混不一定拼写相近）
    if (card.isExtension && card.extParentKey && card.extParentKey === subjectKey && card.extKind) {
      const item = {
        text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
        exampleEn: card.exampleEn, isExtension: true, pos: guessPos(card.focusEn),
      };
      if (card.extKind === 'confusable') confusables.push({ ...item, kind: 'confusable', score: 0.99 });
      else if (card.extKind === 'phrase') phrases.push({ ...item, kind: 'phrase' });
      else kinCards.push({ ...item, kind: 'word', relation: 'kin', familyScore: 0.9 });
      claimed.add(key);
      continue;
    }

    if (cardSingle) {
      const relation = relateWords(headword, cardHead);
      if (relation === 'kin') {
        kinCards.push({
          text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
          exampleEn: card.exampleEn, kind: 'word', relation: 'kin', pos: guessPos(card.focusEn),
          familyScore: familyScore(headword, cardHead),
        });
        claimed.add(key);
      } else if (relation === 'confusable' && subjectSingle) {
        confusables.push({
          text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
          exampleEn: card.exampleEn, kind: 'confusable',
          score: Number((1 - editDistance(headword, cardHead) / Math.max(headword.length, cardHead.length)).toFixed(4)),
        });
        claimed.add(key);
      }
      continue;
    }

    // 多词表达：含中心词或中心词的同族词 → 短语搭配
    const related = cardWords.some((word) => word === headword || relateWords(headword, word) === 'kin');
    if (related) {
      phrases.push({
        text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
        exampleEn: card.exampleEn, kind: 'phrase',
      });
      claimed.add(key);
      continue;
    }

    // 词组级易混：字面重合高但不是同义（the number of / the amount of 之外的近形结构）
    if (jaccard(card.focusEn, subject.focusEn) >= 0.5) {
      confusables.push({
        text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
        exampleEn: card.exampleEn, kind: 'confusable', score: 0.6,
      });
      claimed.add(key);
    }
  }

  kinCards.sort((left, right) => (right.familyScore - left.familyScore)
    || (right.state - left.state)
    || left.text.localeCompare(right.text));
  phrases.sort((left, right) => (right.state - left.state) || left.text.localeCompare(right.text));
  confusables.sort((left, right) => (right.score - left.score) || left.text.localeCompare(right.text));

  const kin = [...kinVariants, ...kinCards].slice(0, BRANCH_LIMIT);
  const variant = synonyms.slice(0, BRANCH_LIMIT);

  return {
    ok: true,
    root: {
      text: subject.focusEn,
      tag: subject.tag,
      headword,
      hintZh: subject.hintZh,
      exampleEn: subject.exampleEn,
      state: subject.state,
    },
    formula: buildFormula(subject),
    blocks: subject.blocks,
    branches: [
      { type: 'kin', label: '同根词', items: kin },
      { type: 'variant', label: '可替换表达', items: variant },
      { type: 'phrase', label: '短语搭配', items: phrases.slice(0, BRANCH_LIMIT) },
      { type: 'confusable', label: '易混词', items: confusables.slice(0, BRANCH_LIMIT) },
    ],
    counts: {
      kin: kin.length,
      variant: variant.length,
      phrase: Math.min(phrases.length, BRANCH_LIMIT),
      confusable: Math.min(confusables.length, BRANCH_LIMIT),
    },
  };
}

function emptyBranchHint(branches = []) {
  return (Array.isArray(branches) ? branches : [])
    .filter((branch) => !branch.items.length)
    .map((branch) => branch.type);
}

module.exports = { normalizeCard, buildRelations, emptyBranchHint, parseBlocks, containsWord };

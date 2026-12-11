'use strict';
/** 小测纯函数：范围过滤、挖空计算、目标词块（不依赖数据库/Electron，便于单测）。 */

const { cardInCategory } = require('../category.js');

function wordsOf(text) {
  return String(text || '').split(/\s+/).filter(Boolean);
}

/**
 * 单词 / 词组判定口径。
 *
 * 只认 focus_en 的形态，不信 card_kind / focus_type —— 这两个字段在历史数据里
 * 被批量写成了 'phrase'（实测 4398 张卡里 4394 张 card_kind=phrase，其中
 * soundtrack / inducing / slept 这类明显是单词），直接用它们会让「仅单词」
 * 筛选几乎抽不到题。
 *
 * 规则：含空格 → 词组；单词形态但带省略号或 X/Y/sb/sth 占位符 → 句型，也算词组。
 */
const PLACEHOLDER_RE = /(?:^|[\s(\[])(?:[XY]|sb|sth)(?=$|[\s)\],.;:])|\.{2,}|…/;

function isPhraseCard(card) {
  const focus = String((card && (card.focus_en || card.focusEn)) || '').trim();
  if (!focus) return false;
  if (/\s/.test(focus)) return true;
  return PLACEHOLDER_RE.test(focus);
}

function cardKindOf(card) {
  return isPhraseCard(card) ? 'phrase' : 'word';
}

function focusTarget(card) {
  let blocks = [];
  try {
    blocks = Array.isArray(card.focus_blocks) ? card.focus_blocks : JSON.parse(card.focus_blocks || '[]');
  } catch { blocks = []; }
  const clean = blocks.map((item) => String(item)).filter(Boolean);
  if (clean.length) return clean.join(' ');
  return String(card.focus_en || card.answer_en || '').trim();
}

/**
 * answer_en 是否算「能拿来挖空的例句」。
 *
 * 历史导入把近两千张卡的 answer_en 直接写成了 focus_en（例句就是词条本身），
 * 这类卡在小测里只能退化成「看中文默写」。抽题时用同一口径把它们排除掉，
 * 保证「小测永远在句子语境里拼写」——这也是自检 E-CARD-002 补全的判定标准，
 * 两处共用一个实现，避免补全补好了但抽题仍按老口径过滤。
 */
function looksLikeSentence(text, focus) {
  const value = String(text || '').trim();
  const word = String(focus || '').trim();
  if (!value) return false;
  // 例句就是词条本身（最常见的历史遗留形态）
  if (word && value.toLowerCase() === word.toLowerCase()) return false;
  // 选词填空选项表 A)xxx I)xxx …
  if ((value.match(/[A-O]\)\s*[A-Za-z]/g) || []).length >= 5) return false;
  const tokens = value.split(/\s+/).filter(Boolean);
  if (tokens.length < 3) return false;
  return true;
}

/**
 * 比 looksLikeSentence 更严：这是「要写进词库的例句」，得是完整句子。
 * 短语（the biology of the whale、a pair of socks）也算含目标词、词数也够，
 * 但小测里挖空就成了填搭配，不该当例句。
 * 判据：词数 ≥6，或者 ≥3 词且带句末标点（Anybody will do. 这种短句要留下）。
 */
function looksLikeWrittenSentence(text, focus) {
  const value = String(text || '').trim();
  if (!looksLikeSentence(value, focus)) return false;
  const tokens = value.split(/\s+/).filter(Boolean).length;
  if (tokens >= 6) return true;
  return tokens >= 3 && /[.!?]["')\]]?$/.test(value);
}

/** 卡片是否具备可用于挖空的例句 */
function hasUsableExample(card) {
  if (!card) return false;
  const focus = focusTarget(card) || String(card.focus_en || '');
  return looksLikeWrittenSentence(card.answer_en, focus);
}

function filterCards(cards, scope = {}, typedIds = null) {  const list = Array.isArray(cards) ? cards : [];
  const decks = Array.isArray(scope.decks) ? scope.decks.filter(Boolean) : [];
  const categories = Array.isArray(scope.categories) ? scope.categories.filter(Boolean) : [];
  const kinds = Array.isArray(scope.kinds) ? scope.kinds.filter(Boolean) : [];
  const sources = Array.isArray(scope.sources) ? scope.sources.filter(Boolean) : [];
  const typedSet = typedIds instanceof Set ? typedIds : new Set(typedIds || []);
  const wantTypedOnly = sources.length > 0 && !sources.includes('all');
  return list.filter((card) => {
    if (!card || !card.id) return false;
    if (decks.length && !decks.includes(card.deck_id || card.deckId)) {
      // 已跟背/已学过的词跨词库保留：在 A 词库背过 apple，选 B 词库小测时也应能被抽到
      const learned = typedSet.has(card.id) || Number(card.state) > 0;
      if (!learned) return false;
    }
    if (!cardInCategory(card, categories)) return false;
    if (kinds.length) {
      const isPhrase = isPhraseCard(card);
      if (!kinds.includes(isPhrase ? 'phrase' : 'word')) return false;
    }
    if (wantTypedOnly) {
      // 「已学」= 跟打记录过 或 FSRS 复习过（state>0），跨词库都算
      const learned = typedSet.has(card.id) || Number(card.state) > 0;
      if (!learned) return false;
    }
    return true;
  });
}

function computeBlank(example, card) {
  const text = String((example && example.text) || '');
  const start = Number(example && example.blank_start);
  const end = Number(example && example.blank_end);
  if (text && Number.isFinite(start) && Number.isFinite(end) && end > start && start >= 0) {
    return { text, blankStart: start, blankEnd: end, expected: text.slice(start, end), blanked: true, manual: (example.blank_source === 'manual') };
  }
  const focus = focusTarget(card);
  if (text && focus) {
    const at = text.toLowerCase().indexOf(focus.toLowerCase());
    if (at >= 0) {
      return { text, blankStart: at, blankEnd: at + focus.length, expected: text.slice(at, at + focus.length), blanked: true, manual: false };
    }
  }
  return { text, blankStart: 0, blankEnd: 0, expected: focus, blanked: false, manual: false };
}

module.exports = {
  wordsOf,
  focusTarget,
  filterCards,
  computeBlank,
  isPhraseCard,
  cardKindOf,
  looksLikeSentence,
  looksLikeWrittenSentence,
  hasUsableExample,
};
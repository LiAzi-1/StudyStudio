'use strict';
/**
 * 词条分类：生词 / 熟词僻义 / 写作词汇 / 词组。
 *
 * 老规则只看 prompt/answer 里有没有「写作」「观点」「僻义」这些字，真实库 4398 张
 * 有 4259 张落到「生词」，分类等于没有。这里改成按**卡片自带的元信息**判断：
 *
 * - `card_kind`（已按词条形态算好）→ 词组/句型
 * - `tag` 里的「B尽量会拼写」这类备注 → 写作词汇（用户明确要求：带拼写的默认写作）
 * - `alternatives_en` / `pitfall` 里的「熟词僻义」标注 → 熟词僻义
 *
 * 释义（hint）里出现「建议」「提出」这种词很常见（suggest、propose 的释义都有），
 * 不能当写作线索，否则半个词库都成写作词汇；这类模糊词只看备注/易错点字段。
 */

const CATEGORY_LABELS = { new: '生词', rare: '熟词僻义', writing: '写作词汇', phrase: '词组', mastered: '熟词' };

/** primary 取值优先级：熟词(手动标熟) > 僻义 > 词组 > 写作 > 生词 */
const CATEGORY_PRIORITY = ['mastered', 'rare', 'phrase', 'writing', 'new'];

/** 熟词僻义标注（释义里出现也算，因为这类卡通常就是靠释义区分的） */
const RARE_HINTS = ['熟词僻义', '熟词生义', '僻义', '生僻义', '引申义', '一词多义', '冷僻义'];

/** 「要求会写」的备注：救命词表里 B 类写的就是「B尽量会拼写」 */
const SPELL_HINTS = ['拼写', '会拼', '默写', '拼对', '写对', '拼错'];

/** 明确的写作用途 */
const WRITING_HINTS = ['写作', '作文', '书面表达', '议论文', '写作词汇'];

/** 句型占位符：X / + / ... 这类 */
const PATTERN_MARK = /(^|\s)[Xx](\s|$)|[+＋]|\.\.\.|…/;

const MAX_TEXT = 600;

function joinText(...values) {
  return values
    .filter((item) => item !== null && item !== undefined && item !== '')
    .map((item) => String(item))
    .join(' ')
    .slice(0, MAX_TEXT);
}

function anyHint(text, hints) {
  if (!text) return '';
  return hints.find((word) => text.includes(word)) || '';
}

/**
 * 分类主函数。
 * @param {object} card 允许两种命名：DB 行（focus_en / card_kind）或内部驼峰
 */
function classifyCard(card = {}) {
  const focus = String(card.focus || card.focus_en || '').trim();
  const kind = String(card.cardKind || card.card_kind || '').trim();
  const hint = card.hint ?? card.hint_zh ?? '';
  const trigger = card.trigger ?? card.trigger_zh ?? '';
  const tag = card.tag ?? '';
  const pitfall = card.pitfall ?? '';
  const note = card.note ?? card.note_zh ?? '';
  const hintNote = card.hintNote ?? card.hint_note ?? '';
  const alternatives = card.alternatives ?? card.alternatives_en ?? '';

  // 释义类文本：判「僻义」用，释义里出现引申义是有效信号
  const definitionText = joinText(hint, trigger, note, hintNote);
  // 备注类文本：判「写作」用，只看作者自己写的标注
  const metaText = joinText(tag, pitfall, note, hintNote, alternatives, card.extra);
  const allText = joinText(definitionText, metaText);

  const categories = [];
  const reasons = [];

  // 1) 词组 / 句型：按词条形态，占位符（X、+、...）也算
  const isPhrase = kind === 'phrase'
    || kind === 'pattern'
    || /\s/.test(focus)
    || PATTERN_MARK.test(focus);
  if (isPhrase) {
    categories.push('phrase');
    reasons.push('词条是词组或句型');
  }

  // 2) 熟词僻义
  const rareHit = anyHint(allText, RARE_HINTS);
  if (rareHit) {
    categories.push('rare');
    reasons.push(`标注了${rareHit}`);
  }

  // 3) 写作词汇：备注要求「会拼写」的（救命词 B 类）优先，其次是明确写了写作/作文
  //    不再认「强调/对比/建议」这类模糊词——辨析文案里到处都是，会把 C/D 类词也拉进来
  const spellHit = anyHint(metaText, SPELL_HINTS);
  const writingHit = anyHint(metaText, WRITING_HINTS);
  if (spellHit) {
    categories.push('writing');
    reasons.push(`备注要求${spellHit}`);
  } else if (writingHit) {
    categories.push('writing');
    reasons.push(`备注写明${writingHit}`);
  }

  if (!categories.length) {
    categories.push('new');
    reasons.push('没有词组/僻义/写作线索，默认生词');
  }

  const primary = CATEGORY_PRIORITY.find((item) => categories.includes(item)) || 'new';
  const confidence = primary === 'new' ? 0.4 : categories.length > 1 ? 0.78 : 0.82;
  return { primary, categories, confidence, reason: reasons.join('；') };
}

/** 把 DB 行映射成 classifyCard 的入参 */
function classifyRow(row = {}) {
  return classifyCard(row);
}

/**
 * 按分类筛卡片的 SQL 片段。
 * 一张卡可以同时是「熟词僻义」和「写作词汇」（categories 是多标签 JSON），
 * 只比 primary_category 会让这些卡在写作词汇里筛不出来。
 */
function categorySql(ids) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => CATEGORY_LABELS[id]);
  if (!list.length) return { clause: '', params: [] };
  const parts = list.map(() => "(primary_category = ? OR COALESCE(categories, '') LIKE ?)");
  const params = [];
  for (const id of list) params.push(id, `%"${id}"%`);
  return { clause: `(${parts.join(' OR ')})`, params };
}

/** 卡片是否属于某个分类（多标签），供内存过滤用 */
function cardInCategory(card = {}, ids = []) {
  const list = (Array.isArray(ids) ? ids : [ids]).filter((id) => CATEGORY_LABELS[id]);
  if (!list.length) return true;
  const primary = card.primary_category || card.primaryCategory || 'new';
  if (list.includes(primary)) return true;
  const own = Array.isArray(card.categories)
    ? card.categories
    : (() => {
      try { return JSON.parse(card.categories || '[]'); } catch { return []; }
    })();
  return list.some((id) => own.includes(id));
}

/** 给统计用：批量分类并汇总 */
function summarize(rows = []) {
  const stats = { new: 0, rare: 0, writing: 0, phrase: 0, mastered: 0 };
  const multi = { count: 0 };
  for (const row of rows) {
    const result = classifyRow(row);
    stats[result.primary] += 1;
    if (result.categories.length > 1) multi.count += 1;
  }
  return { stats, multi };
}

module.exports = {
  CATEGORY_LABELS,
  CATEGORY_PRIORITY,
  RARE_HINTS,
  SPELL_HINTS,
  WRITING_HINTS,
  classifyCard,
  classifyRow,
  categorySql,
  cardInCategory,
  summarize,
};

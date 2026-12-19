/**
 * 表达归类：区分「搭配 / 用法」与「近义 / 同义」。
 *
 * 判据很简单也很稳：看这条英文表达**是否用到了目标词**。
 *  - 用到目标词 → 搭配 / 用法（如 grow → grow up / grow into / grow rapidly）
 *  - 替换掉目标词 → 近义 / 同义（如 grow → increase / expand / develop）
 *
 * 词典短语搭配天然含目标词，必然归「搭配」；只有推荐表达、近义答案可能跨两类，
 * 用这个函数把混在一起的表达按语义分到两边，观看页 / 编辑器 / 移动端共用同一套规则。
 */

/** 归一化：去掉标点干扰、转小写 */
function norm(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

/**
 * @param {string} word 目标词（focus_en / display_en）
 * @param {string} en   候选英文表达
 * @returns {boolean} true=搭配/用法（用到目标词）；false=近义/同义（替换目标词）
 */
export function expressionUsesWord(word, en) {
  const w = norm(word);
  const raw = norm(en);
  if (!raw) return true;      // 空表达默认归搭配，避免误伤
  if (!w) return true;        // 无目标词时无法判断，保守归搭配

  // 目标本身是多词短语：只要表达里包含整条短语就算搭配/用法
  if (/\s/.test(w)) return raw.includes(w);

  // 目标单词：按「词干 / 组合词」判断是否被用到
  const tokens = raw.split(/[^a-z'-]+/).filter(Boolean);
  // 粗词干：截掉常见词尾（-s / -ed / -ing / -y…），至少保留 4 个字母
  const stem = w.length >= 5 ? w.slice(0, Math.max(4, w.length - 2)) : w;
  return tokens.some((token) => {
    const tt = token.replace(/[^a-z]/g, '');
    if (!tt) return false;
    if (tt === w) return true;                              // 原词
    if (stem.length >= 4 && tt.startsWith(stem)) return true; // 词形变化 grew/grown/growing…
    if (w.length >= 4 && tt.includes(w)) return true;        // 复合词 waistline 含 waist
    return false;
  });
}

/** 把一列表达拆成 { collocations, synonyms } 两组（保持原顺序） */
export function splitExpressions(word, list = []) {
  const collocations = [];
  const synonyms = [];
  for (const item of Array.isArray(list) ? list : []) {
    if (!item) continue;
    if (expressionUsesWord(word, item.en)) collocations.push(item);
    else synonyms.push(item);
  }
  return { collocations, synonyms };
}

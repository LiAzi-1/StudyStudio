/**
 * 小测字符槽纯函数：把"已输入文本"映射到与答案等长的槽位串。
 * 未填字母用 `_`，词间空格保留；revealFirst 为 true 时每个单词首字母预填。
 */
export function seedSlots(value, expected, revealFirst = true) {
  const chars = Array.from(String(expected || ''));
  const slots = chars.map((char) => (char === ' ' ? ' ' : '_'));
  const typed = Array.from(String(value || '')).filter((char) => char !== '_' && char !== ' ');
  let cursor = 0;
  for (const char of typed) {
    while (cursor < chars.length && chars[cursor] === ' ') cursor += 1;
    if (cursor >= chars.length) break;
    slots[cursor] = char;
    cursor += 1;
  }
  if (revealFirst) {
    chars.forEach((char, index) => {
      const isStart = index === 0 || chars[index - 1] === ' ';
      if (isStart && char !== ' ' && slots[index] === '_') slots[index] = char;
    });
  }
  return slots.join('');
}

export function nextEmptySlot(answer) {
  return String(answer || '').indexOf('_');
}

/** 用户已输入与答案的最长公共前缀长度（忽略空格与占位符 `_`） */
export function correctPrefixLength(value, expected) {
  const exp = Array.from(String(expected || ''));
  const inp = Array.from(String(value || '')).filter((c) => c !== '_' && c !== ' ');
  let len = 0;
  let ei = 0;
  let ii = 0;
  while (ei < exp.length && ii < inp.length) {
    if (exp[ei] === ' ') { ei += 1; continue; }
    if (exp[ei] === inp[ii]) { len += 1; ei += 1; ii += 1; } else break;
  }
  return len;
}

/**
 * 字母提示：把答案映射成槽位串，至少露出前 revealCount 个字母，
 * 同时保证不低于「用户已拼对前缀 + 1 个字母」。
 * 例：answer=apple, value=app  →  appl_
 *     answer=apple, value=appbl →  appl_
 */
export function revealHint(value, expected, revealCount = 0) {
  const exp = Array.from(String(expected || ''));
  const slots = exp.map((c) => (c === ' ' ? ' ' : '_'));
  const prefix = correctPrefixLength(value, expected);
  const reveal = Math.max(Number(revealCount) || 0, prefix + 1);
  let count = 0;
  for (let k = 0; k < exp.length; k += 1) {
    if (exp[k] === ' ') continue;
    count += 1;
    if (count <= reveal) slots[k] = exp[k];
  }
  return slots.join('');
}

/** 纯下划线槽位（仅显示字数，不暴露任何字母） */
export function underscoreSlots(expected) {
  return Array.from(String(expected || '')).map((c) => (c === ' ' ? ' ' : '_')).join('');
}

/** 按完整单词分组并保留原字符索引，供槽位只按词换行。 */
export function groupMaskTokens(value) {
  const groups = [];
  Array.from(String(value || '')).forEach((char, index) => {
    const type = char === ' ' ? 'space' : 'word';
    const previous = groups[groups.length - 1];
    if (previous?.type === type) previous.tokens.push({ char, index });
    else groups.push({ type, tokens: [{ char, index }] });
  });
  return groups;
}
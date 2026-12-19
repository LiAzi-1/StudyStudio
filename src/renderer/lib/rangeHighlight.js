/**
 * 文本区间高亮：真题卷阅读与写作模块共用一份实现。
 * 匹配语义以真题卷 highlightFocus 为基准（大小写不敏感的子串匹配），
 * 写作模块在此之上开启 wordBoundary，避免把单词内部误命中。
 */

export function escapeReg(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 在一段文本里找出一个词/短语的全部命中区间 */
export function findNeedleRanges(text, needle, { wordBoundary = false } = {}) {
  const source = String(text || "");
  const word = String(needle || "").trim();
  if (!source || !word) return [];
  const ranges = [];
  if (wordBoundary) {
    const head = /^[A-Za-z]/.test(word) ? "(?<![A-Za-z])" : "";
    const tail = /[A-Za-z]$/.test(word) ? "(?![A-Za-z])" : "";
    const re = new RegExp(`${head}${escapeReg(word)}${tail}`, "gi");
    let match = re.exec(source);
    while (match) {
      ranges.push({ start: match.index, end: match.index + match[0].length });
      if (match[0].length === 0) re.lastIndex += 1;
      match = re.exec(source);
    }
    return ranges;
  }
  const lower = source.toLowerCase();
  const key = word.toLowerCase();
  let index = lower.indexOf(key);
  while (index >= 0) {
    ranges.push({ start: index, end: index + word.length });
    index = lower.indexOf(key, index + word.length);
  }
  return ranges;
}

/** 把非重叠区间渲染成「文本片段 + 高亮节点」；renderMark 返回带 key 的高亮元素 */
export function renderRanges(text, ranges, renderMark) {
  const source = String(text || "");
  const list = (ranges || []).filter(
    (range) => Number.isFinite(range?.start) && Number.isFinite(range?.end) && range.end > range.start,
  );
  if (!list.length) return null;
  const nodes = [];
  let cursor = 0;
  list.forEach((range, index) => {
    const start = Math.max(0, Math.min(range.start, source.length));
    const end = Math.max(start, Math.min(range.end, source.length));
    if (start < cursor) return;
    if (start > cursor) nodes.push(source.slice(cursor, start));
    nodes.push(renderMark(source.slice(start, end), { ...range, start, end }, index));
    cursor = end;
  });
  if (cursor < source.length) nodes.push(source.slice(cursor));
  return nodes;
}
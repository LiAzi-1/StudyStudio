/**
 * 移动端跟打的纯逻辑（ESM，便于测试）。
 * 与桌面端 BrowsePane 的跟打行为保持一致：只练固定词块、逐字符判分、空格切词、退格回退。
 */

export const SHADOW_CHAR_RE = /[A-Za-z0-9'’\-.,;:?!()/]/;

/** 跟打目标：优先 focus_blocks（固定词块），旧数据回退 focus_en */
export function shadowTargetOf(card) {
  const blocks = Array.isArray(card?.focusBlocks) ? card.focusBlocks.filter(Boolean) : [];
  const text = blocks.length ? blocks.join(' ') : String(card?.focusEn || '');
  return String(text).trim().split(/\s+/).filter(Boolean);
}

const PH_WORD_RE = /^(?:x|y|(?:\+)?(?:noun|n|v|adj|adv|sb|sth)|\.{2,}|…)$/i;
const FOCUS_PLACEHOLDER_MAP = {
  名词: 'noun', 动词: 'verb', 形容词: 'adj.', 副词: 'adv.', 代词: 'pron.', 短语: 'phrase',
  句子: 'sentence', 某人: 'sb.', 某事: 'sth.', 某物: 'sth.', 某地: 'somewhere', 某时: 'sometime',
  观点: 'view', 信息: 'information', 内容: 'content', 原因: 'reason', 结果: 'result',
  影响: 'impact', 变化: 'change', 发展: 'development', 问题: 'issue', 措施: 'measure',
  方式: 'way', 方法: 'method', 情况: 'situation',
};

export function displayFocus(text) {
  let output = String(text || '');
  for (const [zh, en] of Object.entries(FOCUS_PLACEHOLDER_MAP)) output = output.split(zh).join(en);
  return output.replace(/\s+/g, ' ').trim();
}

function normalizeWordKey(word) {
  return String(word || '').toLowerCase().replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '');
}

function hasFocusPlaceholder(card) {
  const focus = String(card?.focusEn || '');
  return /(^|\s)(?:x|y|\+\s?(?:noun|n|v|adj|adv|sb|sth)|\.{2,}|…)(?=\s|$)/i.test(focus);
}

function viewTemplateOf(card) {
  return displayFocus(card?.focusEn || '')
    .replace(/(?:\.{2,}|…)\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * 与桌面 buildDisplayTokens 一致：固定词块参与打字，占位符以灰字穿插显示、不参与输入。
 */
export function buildDisplayTokens(card) {
  const fixedWords = shadowTargetOf(card);
  const plain = fixedWords.map((text) => ({ text, ph: false }));
  const sourceText = hasFocusPlaceholder(card) ? viewTemplateOf(card) : (card?.displayEn || card?.focusEn || '');
  const raw = String(sourceText || '').split(/\s+/).filter(Boolean);
  const tokens = raw.map((text) => ({ text, ph: PH_WORD_RE.test(text) }));
  const fixedTemplates = tokens.filter((token) => !token.ph);
  if (fixedTemplates.length !== fixedWords.length || !fixedTemplates.length) return plain;
  const templateKeys = fixedTemplates.map((token) => normalizeWordKey(token.text)).filter(Boolean);
  const fixedKeys = fixedWords.map((text) => normalizeWordKey(text)).filter(Boolean);
  if (templateKeys.join(' ') !== fixedKeys.join(' ')) return plain;
  let cursor = 0;
  return tokens.map((token) => {
    if (token.ph) return token;
    const fixed = fixedWords[cursor++] || '';
    const trimmed = String(token.text || '').replace(/^[^A-Za-z0-9']+|[^A-Za-z0-9']+$/g, '');
    if (trimmed && trimmed.length === fixed.length && normalizeWordKey(trimmed) === normalizeWordKey(fixed)) {
      return { text: trimmed, ph: false };
    }
    return { text: fixed || trimmed || token.text, ph: false };
  });
}

/** 只接收英文/数字与常见标点，中文输入法与联想词不写入轨道；按目标词长度截断 */
export function sanitizeShadowText(value, target) {
  return Array.from(String(value || ''))
    .filter((ch) => SHADOW_CHAR_RE.test(ch) || target.includes(ch))
    .join('')
    .slice(0, String(target || '').length);
}

/** 软键盘输入可能带空格：空格只负责切词，不写入内容 */
export function splitShadowInput(value) {
  const text = String(value || '');
  const spaceAt = text.indexOf(' ');
  if (spaceAt >= 0) return { text: text.slice(0, spaceAt), commit: true };
  return { text, commit: false };
}

/** 全部固定词逐字符命中（大小写不敏感），与桌面端 allGreen 判定一致 */
export function shadowAllGreen(words, typed) {
  if (!Array.isArray(words) || !words.length) return false;
  return words.every((word, index) => (
    String((typed || [])[index] || '').toLowerCase() === String(word || '').toLowerCase()
  ));
}

/** 当前词为空时退格：回退上一词并删除其最后一个字符；已在首词则原样返回 */
export function backspaceShadow(typed, index) {
  if (index <= 0) return { typed, index };
  const previousIndex = index - 1;
  const next = Array.isArray(typed) ? typed.slice() : [];
  next[previousIndex] = String(next[previousIndex] || '').slice(0, -1);
  return { typed: next, index: previousIndex };
}
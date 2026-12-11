'use strict';
/**
 * 文本清洗（R1~R3）：只做归一，不改变业务语义。
 */

function cleanText(value) {
  return String(value == null ? '' : value)
    .replace(/\\r\\n/g, ' ')
    .replace(/\\n/g, ' ')
    .replace(/\\r/g, ' ')
    .replace(/\\t/g, ' ')
    .normalize('NFKC')
    .replace(/＋/g, '+')
    .replace(/…/g, '...')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 抽出中文括注作为提示备注（如「（多用于正式文体）」） */
function extractHintNote(value) {
  const text = cleanText(value);
  const match = text.match(/[（(]([^（）()]{2,40})[)）]/);
  if (!match) return { text, note: '' };
  return {
    text: text.replace(match[0], ' ').replace(/\s+/g, ' ').trim(),
    note: match[1].trim(),
  };
}

module.exports = { cleanText, extractHintNote };
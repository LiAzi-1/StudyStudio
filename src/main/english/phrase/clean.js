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

/** 领域标签：[医] [计] [机] [经] [化] [数] [物] [生] [律] 等（1-2 个汉字包裹） */
const DOMAIN_TAG_RE = /\[\s*[\u4e00-\u9fa5]{1,2}\s*\]/g;

/**
 * 清洗「释义」专用：在 cleanText 基础上，剥掉 ECDICT 混进来的领域标签（[医]/[计]/[机]…），
 * 这些标签对学习者是无意义噪声，且会让释义看起来「牛头不对马嘴」。
 * 只用于中文释义字段，不用于例句/英文答案（避免误伤）。
 */
function stripGloss(value) {
  const s = String(value == null ? '' : value);
  if (!s) return '';
  // 快速通道：绝大多数释义无转义字符、也无领域标签，只需压缩空白即可。
  // 注意：不做 NFKC，避免把中文全角标点（；、，）改成半角，污染释义。
  if (!/[\\[]/.test(s)) return s.replace(/\s+/g, ' ').trim();
  return s
    .replace(/\\r\\n|\\n|\\r|\\t/g, ' ') // ECDICT 里以字面反斜杠 n 存的分行
    .replace(/[\r\n\t]/g, ' ')          // 真正的换行/制表
    .replace(DOMAIN_TAG_RE, ' ')        // [医] [计] [机] 等领域标签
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

module.exports = { cleanText, stripGloss, extractHintNote };
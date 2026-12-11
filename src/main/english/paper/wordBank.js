'use strict';
/**
 * 选词填空「选项表」识别（纯函数，无 IO）。
 *
 * 真题卷的选词填空会把 15 个选项排成一段：`A)alleviate I)loose B)clarity J)majestic …`。
 * 历史上这段文字曾被当成正文例句存进 paper_examples，导致：
 * - 阅读器点词看到的「例句」是选项列表；
 * - 小测把这串选项当题面，挖空毫无意义。
 *
 * 判定口径：一段文字里出现 ≥5 个 `A)xxx` 形式的选项标记，即视为选项表。
 * 用于例句修复、抽题跳过与插件自检三处，保证口径一致。
 */

const OPTION_MARK_RE = /[A-O]\)\s*[A-Za-z]/g;
const WORD_BANK_MIN_HITS = 5;

function countOptionMarks(text) {
  return (String(text || '').match(OPTION_MARK_RE) || []).length;
}

function detectWordBank(text) {
  return countOptionMarks(text) >= WORD_BANK_MIN_HITS;
}

module.exports = { detectWordBank, countOptionMarks, WORD_BANK_MIN_HITS };

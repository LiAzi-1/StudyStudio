'use strict';
/**
 * 「用法 / 搭配 / 议论文用法」单元格 → 推荐表达（英文 + 中文）。
 *
 * 资料格式千差万别，同一条信息可能是：
 *   `高频搭配：a performance appraisal（绩效考核）、an objective appraisal（客观评估）。例句：…`
 *   `高频搭配 be proportional to（与……成正比）`
 *   `play a prominent role/part in...`
 *   `a performance appraisal / an objective appraisal`
 *   `conduct a census（进行普查），可用于说明…`
 * 这里只做确定性解析，不调 AI；解析不出来的宁可少收，也不塞进半截英文。
 */

const CJK_RE = /[\u4e00-\u9fa5]/;
/** 开头的栏目标签，去掉后才是正文 */
const LABEL_RE = /^(?:高频搭配|常用搭配|高频句式|常用句式|高频用法|常用用法|常用表达|核心表达|推荐表达|推荐用法|搭配|句式|用法|表达)\s*[:：]?\s*/;
/** 「例句 / 例」标记，前面可能紧跟中文说明；`举例：` 里的「例」不算标记 */
const EXAMPLE_RE = /(?:例句|例子|(?<![举比图案示特])例)\s*[:：]\s*/;
/** `高频搭配：` `让步/立论常用句式：` 这类栏目冒号，后面跟的是搭配而不是例句 */
const LABEL_COLON_RE = /^(?:[^：:]{0,12}(?:搭配|句式|用法|表达|句型))\s*[:：]/;
/** 例句之后的用途说明，切掉 */
const NOTE_RE = /(?:可用于|适合用于|可用来|常用于|常用来|多用于|多用来|议论文中|适合论证|用以|用来|用于|表示)/;
/** 表达里允许的句末标点（`...`、`…` 是占位，不算整句） */
const PLACEHOLDER_TAIL_RE = /(?:\.{2,}|…)\s*$/;
const SENTENCE_TAIL_RE = /[.?!。？！]\s*$/;

function squeeze(text) {
  return String(text || '').replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
}

function stripEdges(text) {
  return String(text || '')
    .replace(/^[\s，,、;；:：\-—–·|]+/, '')
    .replace(/[\s，,、;；:：\-—–·|]+$/, '')
    .replace(/^(?:中文|中译|译文|翻译)\s*[:：]\s*/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 去掉句末的句号/分号：`an objective appraisal（客观评估）。` 的括号才收得住 */
function stripTailSentence(text) {
  return String(text || '').replace(/[\s。；;]+$/, '');
}

/** `让步/立论常用句式：Provided (that)…` —— 冒号前没有英文的，说明是栏目名，直接丢掉 */
function dropChineseLabel(text) {
  const value = String(text || '');
  const colonAt = value.search(/[：:]/);
  if (colonAt <= 0) return value;
  if (/[A-Za-z]/.test(value.slice(0, colonAt))) return value;
  return value.slice(colonAt + 1);
}

/** 按分隔符切分，括号内的分隔符不切（`（与……成正/反比）` 里的 `/` 不能被当分隔符） */
function splitTopLevel(text, separators) {
  const out = [];
  let depth = 0;
  let buffer = '';
  for (const ch of String(text || '')) {
    if (ch === '（' || ch === '(' || ch === '〔') depth += 1;
    else if (ch === '）' || ch === ')' || ch === '〕') depth = Math.max(0, depth - 1);
    if (depth === 0 && separators.includes(ch)) {
      out.push(buffer);
      buffer = '';
      continue;
    }
    buffer += ch;
  }
  out.push(buffer);
  return out;
}

/** 括号内的中文当注释；没有括号时按「第一个汉字」切开 */
function splitPair(text) {
  let raw = stripTailSentence(squeeze(text));
  if (!raw) return null;
  // `可搭配 Without retorting angrily...` —— 中文在前、英文在后，先摘掉中文引导词
  if (CJK_RE.test(raw[0])) {
    raw = raw.replace(/^[\u4e00-\u9fa5/、（）()]{0,12}?(?:搭配|句式|用法|表达|结构)\s*[:：]?\s*/, '');
    if (!raw) return null;
  }
  const paren = raw.match(/^(.*?)[（(]([^（）()]*)[）)]\s*$/);
  if (paren) {
    const en = stripEdges(paren[1]);
    const zh = stripEdges(paren[2]);
    return en ? { en, zh } : null;
  }
  const cjkAt = raw.search(CJK_RE);
  if (cjkAt === 0) return null;
  if (cjkAt > 0) {
    const en = stripEdges(raw.slice(0, cjkAt));
    const zh = stripEdges(raw.slice(cjkAt));
    return en ? { en, zh } : null;
  }
  return { en: stripEdges(raw), zh: '' };
}

/** 一个表达是否像「可背的表达」而不是整句 */
function looksLikeExpression(en) {
  const text = squeeze(en);
  if (!text || !/[A-Za-z]/.test(text)) return false;
  if (text.length > 80) return false;
  const words = text.split(' ').filter(Boolean);
  if (!words.length || words.length > 8) return false;
  if (SENTENCE_TAIL_RE.test(text) && !PLACEHOLDER_TAIL_RE.test(text) && words.length >= 6) return false;
  return true;
}

function pushPair(list, seen, piece) {
  const pair = splitPair(dropChineseLabel(piece));
  if (!pair || !looksLikeExpression(pair.en)) return;
  const key = pair.en.toLowerCase().replace(/[^a-z0-9' ]+/g, '').replace(/\s+/g, ' ').trim();
  if (!key || seen.has(key)) return;
  seen.add(key);
  list.push({ en: pair.en, zh: pair.zh });
}

/**
 * 例句：允许整句，中文可能在括号里，也可能空格隔开或带 `中文：` 前缀。
 * @returns {{en:string, zh:string}|null}
 */
function parseExample(text) {
  const raw = squeeze(text).replace(/^[\s:：，,。]+/, '');
  if (!raw) return null;
  const cut = raw.search(NOTE_RE);
  const body = cut > 0 ? raw.slice(0, cut) : raw;
  const paren = body.match(/^(.*?)[（(]([^（）()]*)[）)]\s*$/);
  let en = paren ? paren[1] : body;
  let zh = paren ? paren[2] : '';
  if (!zh) {
    const cjkAt = en.search(CJK_RE);
    if (cjkAt > 0) {
      zh = en.slice(cjkAt);
      en = en.slice(0, cjkAt);
    }
  }
  en = stripEdges(en);
  zh = stripEdges(zh);
  if (!/[A-Za-z]{2}/.test(en)) return null;
  return { en, zh };
}

/**
 * @param {string} text 用法单元格原文
 * @returns {{pairs:Array<{en:string,zh:string}>, example:{en:string,zh:string}|null, notes:string}}
 */
function parseUsageCell(text) {
  const raw = squeeze(text);
  if (!raw) return { pairs: [], example: null, notes: '' };

  let head = raw;
  let exampleText = '';
  const exampleAt = raw.match(EXAMPLE_RE);
  if (exampleAt) {
    head = raw.slice(0, exampleAt.index);
    exampleText = raw.slice(exampleAt.index + exampleAt[0].length);
  } else {
    // 没有「例句：」标记时，`说明：I do not recollect …` 这种冒号后面直接跟英文的也算例句；
    // 但 `高频搭配：conduct a census` 的冒号后面是搭配列表，不能当例句吞掉
    const colonAt = LABEL_COLON_RE.test(head) ? -1 : head.search(/[：:]\s*[A-Za-z]/);
    if (colonAt > 0) {
      exampleText = head.slice(colonAt + 1);
      head = head.slice(0, colonAt);
    }
  }
  if (!exampleText) {
    // `用于论证。"Many employees resent …"（许多员工…）` —— 引号里的整句就是例句
    const quoted = raw.match(/["“]([^"”]{15,300})["”]\s*([（(][^（）()]{2,120}[）)])?/);
    if (quoted) exampleText = `${quoted[1]}${quoted[2] || ''}`;
  }

  let notes = '';
  if (exampleText) {
    const tailAt = exampleText.search(NOTE_RE);
    if (tailAt > 0) {
      notes = squeeze(exampleText.slice(tailAt));
      exampleText = exampleText.slice(0, tailAt);
    }
  } else {
    const tailAt = head.search(NOTE_RE);
    if (tailAt > 0) {
      notes = squeeze(head.slice(tailAt));
      head = head.slice(0, tailAt);
    }
  }

  const pairs = [];
  const seen = new Set();
  // `A / B / C` 这种用斜杠并列的，先统一成顿号；`role/part` 这种词内斜杠（无空格）保留
  const normalizedHead = head.replace(/\s+\/\s+/g, '、').replace(/\s*／\s*/g, '、');
  for (const chunk of splitTopLevel(normalizedHead, ['、', '；', ';', '|', '\n'])) {
    const piece = chunk.replace(LABEL_RE, '').trim();
    if (!piece) continue;
    // 括号外的逗号多半也是分隔符（`A（中文），B（中文）`），中文碎片会在校验时被丢掉
    for (const part of splitTopLevel(piece, ['，', ','])) {
      pushPair(pairs, seen, part.replace(LABEL_RE, ''));
      if (pairs.length >= 6) break;
    }
    if (pairs.length >= 6) break;
  }

  return { pairs, example: parseExample(exampleText), notes };
}

/** 音标单元格：`/ˌʌndəˈɡəʊ/；美 /ˌʌndərˈɡoʊ/` → `/ˌʌndəˈɡəʊ/ /ˌʌndərˈɡoʊ/` */
function parsePhoneticCell(text) {
  const raw = squeeze(text);
  if (!raw) return '';
  const groups = raw.match(/\/[^/]{1,40}\//g);
  if (!groups || !groups.length) return '';
  return groups.slice(0, 2).map((item) => item.replace(/\s+/g, '')).join(' ');
}

module.exports = { parseUsageCell, parsePhoneticCell, looksLikeExpression };

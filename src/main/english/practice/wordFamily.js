'use strict';
/**
 * 词族判定（记忆树 / 推荐表达 / 拓展词共用）。
 *
 * 之前只有一个「整词包含」判同根（containsWord），词库里不可能有同一个词两次，
 * 所以同根词分支几乎永远为空；于是 AI 生成的同根词全都落进了「推荐表达」。
 * 反过来「易混词」用 jaccard + 拼接串编辑距离，把 economy / economic 这种
 * 同族词也判成易混，看起来就不「易混」。
 *
 * 这里给出一个可解释的二分：
 *   kin        同族（词根相同、派生不同）：sustain / sustainable / sustainability
 *   confusable 形近易混（拼写几乎一样但不同源）：principle / principal、adopt / adapt
 *   其它       无关
 *
 * 只做单词语料；多词短语交给「短语搭配」分支，不参与词族判定。
 * 刻意保守：宁可漏判（漏掉的由 AI 补充并标为拓展词），也不要错判。
 */

const MULTI_WORD = /\s/;

/** 只保留字母与内部撇号，转小写 */
function normalizeWord(text) {
  return String(text == null ? '' : text)
    .toLowerCase()
    .replace(/[^a-z']/g, '')
    .replace(/^'+|'+$/g, '');
}

function isSingleWord(text) {
  const raw = String(text == null ? '' : text).trim();
  return Boolean(raw) && !MULTI_WORD.test(raw);
}

function longestCommonPrefix(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  const max = Math.min(a.length, b.length);
  let index = 0;
  while (index < max && a[index] === b[index]) index += 1;
  return index;
}

function longestCommonSuffix(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  const max = Math.min(a.length, b.length);
  let index = 0;
  while (index < max && a[a.length - 1 - index] === b[b.length - 1 - index]) index += 1;
  return index;
}

function editDistance(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (!a.length || !b.length) return Math.max(a.length, b.length);
  const prev = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return prev[b.length];
}

/**
 * 最长公共子序列长度（LCS）——对齐参考项目 ai-aug-edu 的「拼写相似」算法。
 * 与编辑距离不同，LCS 只奖励「保序的相同字符」，对换位/漏字母的形近词召回更稳。
 * 早停：当剩余可匹配长度已不可能超过当前最优时提前退出。
 */
function lcsLength(left, right) {
  const a = String(left == null ? '' : left).toLowerCase();
  const b = String(right == null ? '' : right).toLowerCase();
  const n = a.length;
  const m = b.length;
  if (!n || !m) return 0;
  // 单行 DP，dp[j] 表示 a 前 i 个字符与 b 前 j 个字符的 LCS 长度
  let prev = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i += 1) {
    const cur = new Array(m + 1).fill(0);
    const ca = a[i - 1];
    for (let j = 1; j <= m; j += 1) {
      cur[j] = ca === b[j - 1]
        ? prev[j - 1] + 1
        : Math.max(prev[j], cur[j - 1]);
    }
    prev = cur;
  }
  return prev[m];
}

/** 拼写相似度 = 2*LCS / (lenA+lenB)，取值 0~1。 */
function spellingScore(left, right) {
  const a = String(left == null ? '' : left).toLowerCase();
  const b = String(right == null ? '' : right).toLowerCase();
  if (!a || !b) return 0;
  const lcs = lcsLength(a, b);
  return (2 * lcs) / (a.length + b.length);
}

/**
 * 拼写相似判定（对齐参考项目）：阈值 ≥ 3/4，用整数比较避免浮点误差：
 * 2*LCS/(lenA+lenB) ≥ 3/4  ⇔  8*LCS ≥ 3*(lenA+lenB)。
 * 额外要求两词长度接近（差 ≤ 较长词的 1/3），避免短词被长词的高 LCS 误判。
 */
function isSpellingSimilar(left, right) {
  const a = String(left == null ? '' : left).toLowerCase();
  const b = String(right == null ? '' : right).toLowerCase();
  if (!a || !b || a === b) return false;
  if (a.length < 3 || b.length < 3) return false;
  const total = a.length + b.length;
  if (Math.abs(a.length - b.length) * 3 > Math.max(a.length, b.length)) return false;
  const lcs = lcsLength(a, b);
  if (8 * lcs < 3 * total) return false;
  // 词形边界锚点：真正的形近词多在词首或词尾共享 ≥3 个连续字母（合计）。
  // 用于剔除「只在中间巧合撞上同一片段」的假形近，例如 abandon / bandwagon：
  // 二者词首不同、词尾仅共享 2 个字母，却因中间都有 band 使 LCS 恰好压到 3/4 阈值。
  // 代价：极少数纯换位词（如 form / from）会被漏召回，属于可接受取舍。
  if (longestCommonPrefix(a, b) + longestCommonSuffix(a, b) < 3) return false;
  return true;
}

// 同族判定：共享词基至少 4 个字母，且占短词 70% 以上
const KIN_PREFIX_MIN = 4;
const KIN_PREFIX_RATIO = 0.7;
// 派生尾巴最长 5 个字母（sustain → sustainable 是 +4，un- 类前缀不在此列）
const KIN_TAIL_MAX = 5;
// 形近易混：编辑距离不超过词长的 30%
const CONFUSABLE_RATIO = 0.3;

/**
 * 判定两个词的关系。
 * @returns {'kin'|'confusable'|null}
 */
function relateWords(left, right) {
  if (!isSingleWord(left) || !isSingleWord(right)) return null;
  const a = normalizeWord(left);
  const b = normalizeWord(right);
  if (!a || !b || a === b) return null;
  if (a.length < 3 || b.length < 3) return null;

  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  const tail = long.length - short.length;

  // 1) 派生：短词就是长词的前缀（sustain / sustainable、nation / national）
  if (long.startsWith(short) && tail > 0 && tail <= KIN_TAIL_MAX) return 'kin';

  const prefix = longestCommonPrefix(a, b);

  // 2) 拼写双胞胎：等长、只在末尾 1~2 个字母不同（principle / principal、advice / advise）
  //    这类词同源但用法最容易混，归「易混」比归「同根」有用
  if (a.length === b.length && a.length >= 5 && a.length - prefix <= 2) return 'confusable';

  // 3) 同族：共享词基够长且占比够高（economy / economic / economist）
  if (prefix >= KIN_PREFIX_MIN && prefix / short.length >= KIN_PREFIX_RATIO) return 'kin';

  // 4) 形近易混：拼写接近但词基不同（adopt / adapt、affect / effect、desert / dessert）
  const distance = editDistance(a, b);
  const tolerance = Math.max(1, Math.floor(Math.max(a.length, b.length) * CONFUSABLE_RATIO));
  if (distance <= tolerance && (a[0] === b[0] || distance <= 2)) return 'confusable';

  return null;
}

function isSameFamily(left, right) {
  return relateWords(left, right) === 'kin';
}

function isConfusable(left, right) {
  return relateWords(left, right) === 'confusable';
}

/**
 * 同族权重：用于给同根词排序（前缀重合越多越靠前）。
 * 不同族返回 0。
 */
function familyScore(left, right) {
  if (relateWords(left, right) !== 'kin') return 0;
  const a = normalizeWord(left);
  const b = normalizeWord(right);
  const prefix = longestCommonPrefix(a, b);
  const short = Math.min(a.length, b.length) || 1;
  return Number((prefix / short).toFixed(4));
}

/**
 * 粗词性猜测：只按后缀分动词/名词/形容词/副词，够用来给同根词分组。
 */
function guessPos(word) {
  const target = normalizeWord(word);
  if (!target) return '';
  if (/ly$/.test(target) && target.length > 4) return 'adv.';
  if (/(tion|sion|ment|ness|ity|ance|ence|ism|ship|hood|ure)$/.test(target)) return 'n.';
  if (/(able|ible|ive|ous|ful|less|ical|ic|al|ary|ory|ant|ent|ish|like)$/.test(target)) return 'adj.';
  if (/(ize|ise|ify|ate|en)$/.test(target)) return 'v.';
  if (/(er|or|ist|ian)$/.test(target)) return 'n.';
  if (/(ing|ed)$/.test(target)) return 'v.';
  return '';
}

/**
 * 判断 word 是否是 base 的「规则词形变化」（复数 / 三单 / 过去式 / 过去分词 / 现在分词）。
 * 命中返回中文标签，否则返回空串。只认规则变形，避免把派生词（abstract→abstraction）误判。
 */
function inflectionOf(base, word) {
  const b = normalizeWord(base);
  const w = normalizeWord(word);
  if (!b || !w || b === w) return '';
  if (b.length < 3 || w.length <= b.length || w.length - b.length > 3) return '';
  const verbLike = guessPos(b) === 'v.';
  // 现在分词：base+ing；仅当中心词像动词时，才认「去 e 加 ing」（make→making）
  if (w === `${b}ing`) return '现在分词';
  if (verbLike && b.endsWith('e') && w === `${b.slice(0, -1)}ing`) return '现在分词';
  // 过去式 / 过去分词：base+ed；辅音+y → ied；仅当中心词像动词时才认「+d」（use→used）
  if (w === `${b}ed`) return '过去式/过去分词';
  if (b.endsWith('y') && w === `${b.slice(0, -1)}ied`) return '过去式/过去分词';
  if (verbLike && b.endsWith('e') && w === `${b}d`) return '过去式/过去分词';
  // 复数 / 第三人称单数：base+s / +es；辅音+y → ies
  if (w === `${b}s`) return '复数/三单';
  if (w === `${b}es`) return '复数/三单';
  if (b.endsWith('y') && w === `${b.slice(0, -1)}ies`) return '复数/三单';
  // 不规则复数：wife→wives / leaf→leaves
  if (b.endsWith('fe') && w === `${b.slice(0, -2)}ves`) return '复数/三单';
  if (b.endsWith('f') && w === `${b.slice(0, -1)}ves`) return '复数/三单';
  return '';
}

module.exports = {
  normalizeWord,
  isSingleWord,
  longestCommonPrefix,
  editDistance,
  lcsLength,
  spellingScore,
  isSpellingSimilar,
  relateWords,
  isSameFamily,
  isConfusable,
  familyScore,
  guessPos,
  inflectionOf,
};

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

module.exports = {
  normalizeWord,
  isSingleWord,
  longestCommonPrefix,
  editDistance,
  relateWords,
  isSameFamily,
  isConfusable,
  familyScore,
  guessPos,
};

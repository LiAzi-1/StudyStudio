'use strict';
/**
 * 本地词根词缀表（记忆树的“树干”）：不引入外部词典，离线可用。
 * 只取常见 CET 词缀，识别不到时由前端回退成“词块拆分”。
 */

const PREFIXES = [
  ['re', '再次、向后'], ['pre', '在前'], ['pro', '向前'], ['sub', '在下'], ['super', '在上'],
  ['inter', '在…之间'], ['trans', '穿过'], ['un', '否定'], ['dis', '否定、分开'], ['in', '否定、向内'],
  ['im', '否定、向内'], ['non', '非'], ['mis', '错误'], ['over', '过度'], ['under', '不足'],
  ['co', '共同'], ['con', '共同'], ['com', '共同'], ['ex', '向外'], ['en', '使…'], ['em', '使…'],
  ['anti', '反对'], ['auto', '自己'], ['bi', '二'], ['multi', '多'], ['mono', '单一'],
  ['de', '向下、去除'], ['post', '在后'], ['semi', '半'], ['uni', '单一'], ['tele', '远'],
];

const ROOTS = [
  ['dict', '说'], ['spect', '看'], ['port', '携带'], ['form', '形状'], ['sign', '标记'],
  ['duct', '引导'], ['duc', '引导'], ['struct', '建造'], ['tract', '拉'], ['ject', '投掷'],
  ['miss', '送'], ['mit', '送'], ['pos', '放置'], ['graph', '写'], ['scrib', '写'],
  ['cred', '相信'], ['fer', '带来'], ['fact', '做'], ['fac', '做'], ['manu', '手'],
  ['ped', '脚'], ['cept', '拿'], ['tain', '握住'], ['ten', '握住'], ['vid', '看'],
  ['vis', '看'], ['aud', '听'], ['phon', '声音'], ['mem', '记忆'], ['cogn', '知道'],
  ['sci', '知道'], ['log', '说、学科'], ['voc', '声音'], ['verb', '词、话'], ['temp', '时间'],
  ['chron', '时间'], ['ann', '年'], ['gress', '走'], ['grad', '步'], ['mot', '动'],
  ['mob', '动'], ['nat', '出生'], ['gen', '产生'], ['bio', '生命'], ['geo', '土地'],
  ['therm', '热'], ['hydro', '水'], ['mar', '海'], ['terr', '土地'], ['urb', '城市'],
  ['popul', '人民'], ['civ', '公民'], ['jud', '判断'], ['leg', '法律'], ['psych', '心理'],
  ['corp', '身体'], ['brev', '短'], ['magn', '大'], ['min', '小'], ['nov', '新'],
  ['viv', '活'], ['vit', '生命'], ['mort', '死'], ['fin', '结束'], ['val', '价值'],
  ['ver', '真实'], ['norm', '标准'], ['ordin', '顺序'], ['sequ', '跟随'], ['cur', '跑'],
  ['flu', '流'], ['spir', '呼吸'], ['vent', '来'], ['cis', '切'], ['rupt', '破'],
  ['press', '压'], ['tend', '伸展'], ['vert', '转'], ['vers', '转'], ['cap', '拿、头'],
];

const SUFFIXES = [
  ['tion', '名词：行为/状态'], ['sion', '名词：行为/状态'], ['ment', '名词：结果'], ['ness', '名词：性质'],
  ['ity', '名词：性质'], ['ance', '名词：状态'], ['ence', '名词：状态'], ['able', '形容词：可…的'],
  ['ible', '形容词：可…的'], ['ive', '形容词：有…性质'], ['ous', '形容词：充满…的'], ['ful', '形容词：充满…的'],
  ['less', '形容词：无…的'], ['ical', '形容词：…的'], ['al', '形容词：…的'], ['ic', '形容词：…的'],
  ['ly', '副词'], ['ize', '动词：使…化'], ['ise', '动词：使…化'], ['ify', '动词：使…'],
  ['ist', '名词：人'], ['ism', '名词：主义'], ['ant', '名词/形容词'], ['ent', '名词/形容词'],
  ['ary', '形容词/名词'], ['ory', '形容词/名词'], ['ate', '动词/形容词'], ['er', '名词：人或物'],
  ['or', '名词：人或物'], ['ty', '名词：性质'],
];

const STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'at', 'for', 'with', 'without', 'by', 'from', 'to', 'of',
  'and', 'or', 'but', 'as', 'that', 'this', 'these', 'those', 'it', 'its', 'is', 'are',
  'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did', 'will',
  'would', 'can', 'could', 'may', 'might', 'must', 'should', 'more', 'most', 'very', 'not',
  'no', 'so', 'such', 'than', 'then', 'there', 'their', 'they', 'we', 'you', 'i', 'he',
  'she', 'them', 'his', 'her', 'our', 'your', 'my', 'into', 'over', 'under', 'about',
]);

// 长词缀优先（inter 先于 in），只排一次
const SORTED_PREFIXES = [...PREFIXES].sort((left, right) => right[0].length - left[0].length);
const SORTED_ROOTS = [...ROOTS].sort((left, right) => right[0].length - left[0].length);
const SORTED_SUFFIXES = [...SUFFIXES].sort((left, right) => right[0].length - left[0].length);

function tokenize(text) {  return String(text || '')
    .toLowerCase()
    .split(/[^a-z']+/)
    .map((word) => word.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}

function pickHeadword(text) {
  const tokens = tokenize(text);
  const picked = tokens.find((word) => word.length >= 4 && !STOPWORDS.has(word))
    || tokens.find((word) => word.length >= 3 && !STOPWORDS.has(word))
    || tokens[0]
    || '';
  return picked;
}

/**
 * 分析单个词：优先找词根，其次前后缀。
 * @returns {{word:string, prefix?:{text:string,meaning:string}, root?:{text:string,meaning:string}, suffix?:{text:string,meaning:string}}|null}
 */
function analyzeWord(word) {
  const target = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (target.length < 4) return null;

  const suffix = SORTED_SUFFIXES
    .find(([text]) => target.endsWith(text) && target.length - text.length >= 4);
  const prefix = SORTED_PREFIXES
    .find(([text]) => target.startsWith(text) && target.length - text.length >= 4);

  const start = prefix ? prefix[0].length : 0;
  const end = suffix ? target.length - suffix[0].length : target.length;
  const middle = target.slice(start, end);
  // 词根必须落在词干首尾，或者占词干大半，否则只是巧合撞上（dopamine 里的 min ≠ 「小」）
  const root = middle.length >= 3
    ? SORTED_ROOTS.find(([text]) => {
      const at = middle.indexOf(text);
      if (at < 0) return false;
      return at === 0 || at + text.length === middle.length || text.length / middle.length >= 0.6;
    })
    : null;

  if (!root && !(prefix && suffix)) return null;
  return {
    word: target,
    prefix: prefix ? { text: prefix[0], meaning: prefix[1] } : undefined,
    root: root ? { text: root[0], meaning: root[1] } : undefined,
    suffix: suffix ? { text: suffix[0], meaning: suffix[1] } : undefined,
  };
}

/**
 * 从整条词组里挑一个最适合讲词根的词，并返回分析结果。
 * 优先深词根（root 命中），其次带前后缀的词。
 */
function analyzePhrase(text) {
  const tokens = tokenize(text).filter((word) => word.length >= 4 && !STOPWORDS.has(word));
  let best = null;
  for (const word of tokens) {
    const result = analyzeWord(word);
    if (!result) continue;
    if (result.root) return result;
    if (!best) best = result;
  }
  return best;
}

module.exports = { analyzeWord, analyzePhrase, pickHeadword, STOPWORDS };

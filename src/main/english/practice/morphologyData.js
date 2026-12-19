'use strict';
/**
 * 权威词根词缀数据源（唯一来源，供 morphemes.js / dict.morphology / 记忆树词根共用）。
 *
 * 口径说明：采用与牛津/剑桥构词法一致的标准拉丁/希腊词根词缀（常见 CET 范围）。
 * 规则「宁缺勿错」：单词在 WORDS 里→用词典式标准切分；否则只做高置信度的词缀+词根匹配；
 * 匹配不到就返回 null，不再把「公共前缀」或「中心词本身」臆造成词根。
 */

// 前缀（标准含义）
const PREFIXES = [
  ['under', '不足/在下'], ['inter', '之间'], ['super', '超过'], ['trans', '跨越/转移'], ['anti', '反对'],
  ['auto', '自己'], ['circum', '环绕'], ['contra', '相反'], ['counter', '反对'], ['mono', '单一'],
  ['multi', '多'], ['semi', '半'], ['hemi', '半'], ['fore', '前'], ['post', '后'], ['pre', '之前'],
  ['pro', '向前'], ['re', '再/回'], ['sub', '在下'], ['super', '在上'], ['sur', '在上/超过'],
  ['over', '过度'], ['mis', '错误'], ['dis', '否定/分离'], ['de', '向下/去除'], ['di', '分开'],
  ['ex', '向外/出'], ['e', '向外'], ['en', '使/进入'], ['em', '使/进入'], ['in', '不/进入'],
  ['im', '不/进入'], ['il', '不'], ['ir', '不'], ['non', '非'], ['un', '不/否定'], ['co', '共同'],
  ['con', '共同'], ['com', '共同'], ['col', '共同'], ['cor', '共同'], ['bi', '二'], ['tri', '三'],
  ['uni', '单一'], ['bio', '生命'], ['geo', '地球'], ['tele', '远'], ['micro', '微小'], ['macro', '宏大'],
  ['para', '旁边/辅助'], ['peri', '周围'], ['dia', '穿过'], ['syn', '共同'], ['sym', '共同'], ['se', '分开'],
  // 同化前缀（前面字母被后面的辅音"同化"，含义仍是原前缀）——这是之前漏掉 accord 里 ac(向) 的原因
  ['ad', '向'], ['ac', '向'], ['af', '向'], ['ag', '向'],
  ['al', '向'], ['an', '向'], ['ap', '向'], ['ar', '向'],
  ['as', '向'], ['at', '向'],
  ['ob', '反对/在前'], ['oc', '反对'], ['of', '反对'], ['op', '反对'],
  ['sus', '在下'], ['suc', '在下'], ['suf', '在下'], ['sup', '在下'], ['sug', '在下'],
  ['col', '共同'], ['cor', '共同'],
  ['ab', '离开'], ['ef', '向外'], ['dif', '分开'],
];

// 后缀（标准含义）
const SUFFIXES = [
  ['ation', '名词：行为/状态'], ['ition', '名词：行为/状态'], ['sion', '名词：行为/状态'], ['tion', '名词：行为/状态'],
  ['ment', '名词：结果/状态'], ['ness', '名词：性质'], ['ance', '名词：状态'], ['ence', '名词：状态'],
  ['ship', '名词：关系/状态'], ['hood', '名词：身份/时期'], ['ism', '名词：主义'], ['ist', '名词：人'],
  ['able', '形容词：能…的'], ['ible', '形容词：能…的'], ['less', '形容词：没有…'], ['ous', '形容词：充满…'],
  ['ful', '形容词：充满…'], ['ive', '形容词：有…性质'], ['ity', '名词：性质'], ['ize', '动词：使…化'],
  ['ise', '动词：使…化'], ['ify', '动词：使…'], ['age', '名词：行为/集合'], ['ary', '形容词/名词'],
  ['ory', '形容词/名词'], ['al', '形容词：…的'], ['ic', '形容词：…的'], ['ical', '形容词：…的'],
  ['er', '名词：人/物'], ['or', '名词：人/物'], ['ant', '名词/形容词'], ['ent', '名词/形容词'],
  ['ly', '副词'], ['ate', '动词/形容词'],
];

// 词根（标准拉丁/希腊词根）
const ROOTS = [
  ['spect', '看'], ['spic', '看'], ['vid', '看'], ['vis', '看'], ['dict', '说'], ['loqu', '说'],
  ['voc', '声音/喊'], ['phon', '声音'], ['aud', '听'], ['son', '声音'], ['scrib', '写'], ['script', '写'],
  ['graph', '写/画'], ['gram', '写/记录'], ['struct', '建造'], ['form', '形状'], ['duc', '引导'], ['duct', '引导'],
  ['port', '携带/运'], ['fer', '带来/拿'], ['lat', '带'], ['tract', '拉'], ['ject', '投掷'], ['mit', '送'],
  ['miss', '送'], ['pos', '放'], ['pon', '放'], ['the', '放置'], ['tain', '握住'], ['ten', '握住'],
  ['man', '手'], ['manu', '手'], ['ped', '脚/足'], ['pod', '脚'], ['gress', '走'], ['grad', '步'],
  ['ced', '走/让'], ['cess', '走/让'], ['cur', '跑'], ['curr', '跑'], ['curs', '跑'], ['ven', '来'],
  ['vent', '来'], ['it', '走'], ['flu', '流'], ['flux', '流'], ['spir', '呼吸'], ['cis', '切'],
  ['cid', '切/杀'], ['sect', '切'], ['rupt', '破'], ['fract', '打碎'], ['frag', '打碎'], ['press', '压'],
  ['tend', '伸展'], ['tens', '伸展'], ['vert', '转'], ['vers', '转'], ['volv', '卷/转'], ['cap', '拿/头'],
  ['cept', '拿'], ['cip', '拿'], ['ceiv', '拿'], ['ten', '持'], ['serv', '服务/保存'], ['cred', '相信'],
  ['fid', '信任'], ['sci', '知道'], ['cogn', '知道'], ['gno', '知道'], ['mem', '记忆'], ['log', '说/学科'],
  ['leg', '读/法律'], ['lect', '选/读'], ['lig', '选/读'], ['jud', '判断'], ['jur', '法/誓言'], ['psych', '心理'],
  ['bio', '生命'], ['viv', '活'], ['vit', '生命'], ['mort', '死'], ['nat', '出生'], ['gen', '产生/出生'],
  ['geo', '土地'], ['terr', '土地'], ['urb', '城市'], ['popul', '人民'], ['civ', '公民'], ['corp', '身体'],
  ['ped', '脚'], ['therm', '热'], ['hydr', '水'], ['mar', '海'], ['aqua', '水'], ['chron', '时间'],
  ['temp', '时间'], ['ann', '年'], ['fin', '结束/界限'], ['val', '价值'], ['ver', '真实'], ['norm', '标准'],
  ['ordin', '顺序'], ['sequ', '跟随'], ['mot', '动'], ['mob', '动'], ['mov', '动'], ['magn', '大'],
  ['max', '大'], ['min', '小'], ['nov', '新'], ['brev', '短'], ['long', '长'], ['cap', '头'],
  ['corp', '身体'], ['anim', '生命/精神'], ['cord', '心'], ['card', '心'], ['ocul', '眼'], ['opt', '看/视'],
  ['mand', '命令'], ['mend', '命令/修补'], ['fund', '基础'], ['found', '基础'], ['reg', '统治/规则'], ['rect', '正/直'],
  ['turb', '扰乱'], ['vac', '空'], ['van', '空'], ['ampl', '大'], ['equ', '相等'], ['simil', '相似'], ['sem', '相似'],
  ['ident', '相同'], ['liber', '自由'], ['soci', '社会'], ['theo', '神'], ['astro', '星'], ['naut', '航行'],
  ['path', '感情/疗法'], ['phil', '爱'], ['phob', '恐惧'], ['morph', '形状'], ['claim', '喊'], ['clam', '喊'],
  ['spond', '承诺/回应'], ['spons', '承诺/回应'], ['prehend', '抓住'], ['prehens', '抓住'], ['sum', '拿/取'], ['sumpt', '拿/取'],
  ['cour', '关心/心'], ['fid', '信任'], ['sol', '太阳/独'], ['lumin', '光'], ['luc', '光'], ['clar', '清楚'],
];

// 常用词的标准切分（词典式，authoritative）。字段：p 前缀 / r 词根 / m 词根义 / s 后缀。
// 命中这些词时直接按此展示，不再靠规则猜，保证与词根词典一致。
const WORDS = {
  inspect: { p: 'in', r: 'spect', m: '看' },
  respect: { p: 're', r: 'spect', m: '看' },
  suspect: { p: 'sus', r: 'spect', m: '看' },
  spectator: { r: 'spect', m: '看', s: 'ator' },
  visible: { r: 'vis', m: '看', s: 'ible' },
  vision: { r: 'vis', m: '看', s: 'ion' },
  video: { r: 'vid', m: '看' },
  evident: { p: 'e', r: 'vid', m: '看', s: 'ent' },
  provide: { p: 'pro', r: 'vid', m: '看' },
  dictionary: { r: 'dict', m: '说', s: 'ionary' },
  predict: { p: 'pre', r: 'dict', m: '说' },
  contradict: { p: 'contra', r: 'dict', m: '说' },
  transport: { p: 'trans', r: 'port', m: '携带/运' },
  portable: { r: 'port', m: '携带/运', s: 'able' },
  import: { p: 'im', r: 'port', m: '携带/运' },
  export: { p: 'ex', r: 'port', m: '携带/运' },
  support: { p: 'sup', r: 'port', m: '携带/运' },
  sustain: { p: 'sus', r: 'tain', m: '握住' },
  contain: { p: 'con', r: 'tain', m: '握住' },
  maintain: { p: 'main', r: 'tain', m: '握住' },
  retain: { p: 're', r: 'tain', m: '握住' },
  obtain: { p: 'ob', r: 'tain', m: '握住' },
  construct: { p: 'con', r: 'struct', m: '建造' },
  structure: { r: 'struct', m: '建造', s: 'ure' },
  instruct: { p: 'in', r: 'struct', m: '建造' },
  destruction: { p: 'de', r: 'struct', m: '建造', s: 'ion' },
  conduct: { p: 'con', r: 'duct', m: '引导' },
  produce: { p: 'pro', r: 'duc', m: '引导' },
  reduce: { p: 're', r: 'duc', m: '引导' },
  introduce: { p: 'intro', r: 'duc', m: '引导' },
  education: { p: 'e', r: 'duc', m: '引导', s: 'ation' },
  attract: { p: 'at', r: 'tract', m: '拉' },
  contract: { p: 'con', r: 'tract', m: '拉' },
  extract: { p: 'ex', r: 'tract', m: '拉' },
  distract: { p: 'dis', r: 'tract', m: '拉' },
  reject: { p: 're', r: 'ject', m: '投掷' },
  inject: { p: 'in', r: 'ject', m: '投掷' },
  project: { p: 'pro', r: 'ject', m: '投掷' },
  subject: { p: 'sub', r: 'ject', m: '投掷' },
  object: { p: 'ob', r: 'ject', m: '投掷' },
  transmit: { p: 'trans', r: 'mit', m: '送' },
  submit: { p: 'sub', r: 'mit', m: '送' },
  permit: { p: 'per', r: 'mit', m: '送' },
  admit: { p: 'ad', r: 'mit', m: '送' },
  commit: { p: 'com', r: 'mit', m: '送' },
  dismiss: { p: 'dis', r: 'miss', m: '送' },
  mission: { r: 'miss', m: '送', s: 'ion' },
  propose: { p: 'pro', r: 'pos', m: '放' },
  compose: { p: 'com', r: 'pos', m: '放' },
  expose: { p: 'ex', r: 'pos', m: '放' },
  impose: { p: 'im', r: 'pos', m: '放' },
  deposit: { p: 'de', r: 'pos', m: '放', s: 'it' },
  component: { p: 'com', r: 'pon', m: '放', s: 'ent' },
  describe: { p: 'de', r: 'scrib', m: '写' },
  prescribe: { p: 'pre', r: 'scrib', m: '写' },
  subscribe: { p: 'sub', r: 'scrib', m: '写' },
  manuscript: { r: 'script', m: '写', p: 'manu' },
  photograph: { r: 'graph', m: '写/画', p: 'photo' },
  biography: { r: 'bio', m: '生命' },
  geography: { r: 'geo', m: '土地' },
  psychology: { r: 'psych', m: '心理' },
  biology: { r: 'bio', m: '生命' },
  chronology: { r: 'chron', m: '时间' },
  thermal: { r: 'therm', m: '热', s: 'al' },
  gradual: { r: 'grad', m: '步', s: 'ual' },
  progress: { p: 'pro', r: 'gress', m: '走' },
  congress: { p: 'con', r: 'gress', m: '走' },
  reduce2: { p: 're', r: 'duc', m: '引导' },
  convention: { p: 'con', r: 'vent', m: '来', s: 'ion' },
  prevent: { p: 'pre', r: 'vent', m: '来' },
  invent: { p: 'in', r: 'vent', m: '来' },
  event: { p: 'e', r: 'vent', m: '来' },
  fluent: { r: 'flu', m: '流', s: 'ent' },
  influence: { p: 'in', r: 'flu', m: '流', s: 'ence' },
  inspire: { p: 'in', r: 'spir', m: '呼吸' },
  respiration: { p: 're', r: 'spir', m: '呼吸', s: 'ation' },
  decide: { p: 'de', r: 'cid', m: '切/杀' },
  precise: { p: 'pre', r: 'cis', m: '切' },
  interrupt: { p: 'inter', r: 'rupt', m: '破' },
  corrupt: { p: 'cor', r: 'rupt', m: '破' },
  fragment: { r: 'frag', m: '打碎', s: 'ment' },
  express: { p: 'ex', r: 'press', m: '压' },
  depress: { p: 'de', r: 'press', m: '压' },
  extend: { p: 'ex', r: 'tend', m: '伸展' },
  convert: { p: 'con', r: 'vert', m: '转' },
  reverse: { p: 're', r: 'vers', m: '转' },
  universe: { p: 'uni', r: 'vers', m: '转' },
  accept: { p: 'ac', r: 'cept', m: '拿' },
  receive: { p: 're', r: 'ceiv', m: '拿' },
  perceive: { p: 'per', r: 'ceiv', m: '拿' },
  capture: { r: 'cap', m: '拿/头', s: 'ure' },
  believe: { p: 'be', r: 'liev', m: '相信' },
  credit: { r: 'cred', m: '相信', s: 'it' },
  science: { r: 'sci', m: '知道', s: 'ence' },
  conscious: { r: 'sci', m: '知道', s: 'ous' },
  recognize: { p: 're', r: 'cogn', m: '知道', s: 'ize' },
  memory: { r: 'mem', m: '记忆', s: 'ory' },
  judgment: { r: 'jud', m: '判断', s: 'ment' },
  legislation: { r: 'leg', m: '法律', s: 'ation' },
  survive: { p: 'sur', r: 'viv', m: '活' },
  vital: { r: 'vit', m: '生命', s: 'al' },
  mortal: { r: 'mort', m: '死', s: 'al' },
  native: { r: 'nat', m: '出生', s: 'ive' },
  generate: { r: 'gen', m: '产生/出生', s: 'ate' },
  territory: { r: 'terr', m: '土地', s: 'ory' },
  urban: { r: 'urb', m: '城市', s: 'an' },
  population: { r: 'popul', m: '人民', s: 'ation' },
  corporation: { r: 'corp', m: '身体', s: 'ation' },
  finance: { r: 'fin', m: '结束/界限', s: 'ance' },
  valuable: { r: 'val', m: '价值', s: 'able' },
  verify: { r: 'ver', m: '真实', s: 'ify' },
  sequence: { r: 'sequ', m: '跟随', s: 'ence' },
  promote: { p: 'pro', r: 'mot', m: '动' },
  mobile: { r: 'mob', m: '动', s: 'ile' },
  magnificent: { r: 'magn', m: '大', s: 'ificent' },
  minor: { r: 'min', m: '小', s: 'or' },
  innovate: { p: 'in', r: 'nov', m: '新', s: 'ate' },
  abbreviate: { p: 'ab', r: 'brev', m: '短', s: 'iate' },
  // 常见词的标准切分（含同化前缀），确保与词根词缀词典一致
  accord: { p: 'ac', r: 'cord', m: '心' },
  accept: { p: 'ac', r: 'cept', m: '拿' },
  access: { p: 'ac', r: 'cess', m: '走/让' },
  affect: { p: 'af', r: 'fect', m: '做' },
  attend: { p: 'at', r: 'tend', m: '伸展' },
  admit: { p: 'ad', r: 'mit', m: '送' },
  advance: { p: 'ad', r: 'vanc', m: '前/先' },
  appoint: { p: 'ap', r: 'point', m: '指/点' },
  assume: { p: 'as', r: 'sum', m: '拿/取' },
  connect: { p: 'con', r: 'nect', m: '绑/结' },
  collect: { p: 'col', r: 'lect', m: '选/读' },
  correct: { p: 'cor', r: 'rect', m: '正/直' },
  suggest: { p: 'sug', r: 'gest', m: '带/搬' },
  supply: { p: 'sup', r: 'ply', m: '填满' },
  occur: { p: 'oc', r: 'cur', m: '跑' },
  offer: { p: 'of', r: 'fer', m: '带来' },
  oppose: { p: 'op', r: 'pos', m: '放' },
  differ: { p: 'dif', r: 'fer', m: '带来' },
  elect: { p: 'e', r: 'lect', m: '选/读' },
  eject: { p: 'e', r: 'ject', m: '投掷' },
  exclude: { p: 'ex', r: 'clud', m: '关闭' },
  include: { p: 'in', r: 'clud', m: '关闭' },
  impossible: { p: 'im', r: 'poss', m: '能', s: 'ible' },
  illegal: { p: 'il', r: 'leg', m: '法律', s: 'al' },
  irregular: { p: 'ir', r: 'reg', m: '规则', s: 'ular' },
  announce: { p: 'an', r: 'nounc', m: '报告/说' },
};

const SORTED_PREFIXES = [...PREFIXES].sort((a, b) => b[0].length - a[0].length);
const SORTED_SUFFIXES = [...SUFFIXES].sort((a, b) => b[0].length - a[0].length);
const SORTED_ROOTS = [...ROOTS].sort((a, b) => b[0].length - a[0].length);
const PREFIX_SET = new Set(PREFIXES.map((p) => p[0]));

// 功能词/虚词：本身没有构词意义，一律不拆词根（避免 the/and/for 等被误判）
const FUNCTION_WORDS = new Set([
  'the', 'and', 'for', 'but', 'not', 'you', 'all', 'any', 'can', 'her', 'was', 'one', 'our',
  'out', 'day', 'get', 'has', 'him', 'his', 'how', 'man', 'new', 'now', 'old', 'see', 'two',
  'way', 'who', 'boy', 'did', 'its', 'let', 'put', 'say', 'she', 'too', 'use', 'that', 'with',
  'have', 'this', 'will', 'your', 'from', 'they', 'know', 'want', 'been', 'good', 'much',
  'some', 'time', 'very', 'when', 'come', 'here', 'just', 'like', 'long', 'make', 'many',
  'more', 'only', 'over', 'such', 'take', 'than', 'them', 'well', 'were', 'what', 'into',
]);

function pick(list, text, mode) {
  return list.find(([t]) => (mode === 'start' ? text.startsWith(t) : text.endsWith(t)));
}

/**
 * 分析一个单词：优先用词典式标准切分；否则只做高置信度词缀+词根匹配；匹配不到返回 null。
 * @returns {{word:string,prefix?:{text,meaning},root?:{text,meaning},suffix?:{text,meaning}}|null}
 */
function analyze(raw) {
  const word = String(raw || '').toLowerCase().replace(/[^a-z]/g, '');
  if (word.length < 3) return null;
  if (FUNCTION_WORDS.has(word)) return null;

  const entry = WORDS[word];
  if (entry) {
    const out = { word };
    if (entry.p) out.prefix = { text: entry.p, meaning: (PREFIX_SET.has(entry.p) && (PREFIXES.find((x) => x[0] === entry.p) || [])[1]) || '' };
    if (entry.r) out.root = { text: entry.r, meaning: entry.m || '' };
    if (entry.s) out.suffix = { text: entry.s, meaning: '' };
    // 至少要有词根或前后缀，否则视为无切分
    if (!out.root && !(out.prefix && out.suffix)) return null;
    return out;
  }

  const prefix = pick(SORTED_PREFIXES, word, 'start');
  const afterPrefix = prefix ? word.slice(prefix[0].length) : word;
  const suffix = afterPrefix.length > 3 ? pick(SORTED_SUFFIXES, afterPrefix, 'end') : null;
  const core = suffix ? afterPrefix.slice(0, -suffix[0].length) : afterPrefix;

  // 词根必须：在词干首/尾、长度≥3、且占词干≥50%（避免 dopamine 里的 min 之类巧合）
  let rootHit = null;
  if (core.length >= 3) {
    rootHit = SORTED_ROOTS.find(([t]) => {
      const at = core.indexOf(t);
      if (at < 0 || t.length < 3) return false;
      const anchored = at === 0 || at + t.length === core.length;
      return anchored && t.length / core.length >= 0.5;
    });
  }
  // 词根恰好等于整词（如独立成词的 man/the 等）时不当词根展示，避免「自己是自己的词根」
  if (rootHit && rootHit[0] === word) rootHit = null;
  // 没有可信词根，就必须「前缀+后缀」都在，否则不出拆解
  if (!rootHit) return (prefix && suffix) ? { word, prefix: { text: prefix[0], meaning: prefix[1] }, suffix: { text: suffix[0], meaning: suffix[1] } } : null;

  const out = { word };
  if (prefix) out.prefix = { text: prefix[0], meaning: prefix[1] };
  out.root = { text: rootHit[0], meaning: rootHit[1] };
  if (suffix) out.suffix = { text: suffix[0], meaning: suffix[1] };
  return out;
}

/** 转成「按词序排列的 parts 数组」，供拆解公式/词典 roots 展示。 */
function toParts(analysis) {
  if (!analysis) return [];
  const parts = [];
  if (analysis.prefix) parts.push({ type: 'prefix', text: analysis.prefix.text, meaning: analysis.prefix.meaning });
  if (analysis.root) parts.push({ type: 'root', text: analysis.root.text, meaning: analysis.root.meaning });
  if (analysis.suffix) parts.push({ type: 'suffix', text: analysis.suffix.text, meaning: analysis.suffix.meaning });
  return parts;
}

/** 取单词的词根（供记忆树「词根」展示）；没有可信词根返回 null。 */
function rootOf(raw) {
  const analysis = analyze(raw);
  return analysis && analysis.root ? analysis.root : null;
}

module.exports = { PREFIXES, SUFFIXES, ROOTS, WORDS, analyze, toParts, rootOf };

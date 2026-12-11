'use strict';

/**
 * 词形还原的「够用版」。
 *
 * 例句里出现目标词时，形态经常不是原形（thief → thieves、study → studies）。
 * 之前只做后缀剥离，遇到不规则变化就判成「这句没提到目标词」，把 AI 给的
 * 好例句直接丢掉，反而退回没有中文的在线词典例句。这里把两个方向都补齐：
 * 原形 → 变形（含不规则表），以及变形 → 原形（后缀剥离）。
 */

// 规则拼不出来的常见不规则变化（名词复数、动词过去式/过去分词、比较级）
const IRREGULAR = {
  thief: 'thieves',
  leaf: 'leaves',
  wolf: 'wolves',
  knife: 'knives',
  wife: 'wives',
  life: 'lives',
  half: 'halves',
  shelf: 'shelves',
  self: 'selves',
  calf: 'calves',
  loaf: 'loaves',
  scarf: 'scarves',
  hoof: 'hooves',
  man: 'men',
  woman: 'women',
  child: 'children',
  foot: 'feet',
  tooth: 'teeth',
  goose: 'geese',
  mouse: 'mice',
  person: 'people',
  ox: 'oxen',
  criterion: 'criteria',
  phenomenon: 'phenomena',
  analysis: 'analyses',
  crisis: 'crises',
  thesis: 'theses',
  hypothesis: 'hypotheses',
  datum: 'data',
  medium: 'media',
  curriculum: 'curricula',
  bacterium: 'bacteria',
  buy: 'bought',
  bring: 'brought',
  think: 'thought',
  catch: 'caught',
  teach: 'taught',
  seek: 'sought',
  fight: 'fought',
  stand: 'stood',
  understand: 'understood',
  find: 'found',
  hold: 'held',
  lead: 'led',
  feed: 'fed',
  meet: 'met',
  keep: 'kept',
  sleep: 'slept',
  feel: 'felt',
  leave: 'left',
  lose: 'lost',
  build: 'built',
  send: 'sent',
  spend: 'spent',
  take: 'took',
  give: 'gave',
  come: 'came',
  go: 'went',
  see: 'saw',
  eat: 'ate',
  write: 'wrote',
  speak: 'spoke',
  break: 'broke',
  choose: 'chose',
  drive: 'drove',
  rise: 'rose',
  grow: 'grew',
  know: 'knew',
  begin: 'began',
  drink: 'drank',
  swim: 'swam',
  run: 'ran',
  sit: 'sat',
  pay: 'paid',
  say: 'said',
  make: 'made',
  have: 'had',
  do: 'did',
  bear: 'bore',
  beat: 'beaten',
  bind: 'bound',
  bite: 'bit',
  blow: 'blew',
  deal: 'dealt',
  dig: 'dug',
  draw: 'drew',
  fall: 'fell',
  fly: 'flew',
  forget: 'forgot',
  freeze: 'froze',
  hide: 'hid',
  lend: 'lent',
  mean: 'meant',
  ride: 'rode',
  ring: 'rang',
  sell: 'sold',
  shake: 'shook',
  shine: 'shone',
  shoot: 'shot',
  sing: 'sang',
  sink: 'sank',
  slide: 'slid',
  steal: 'stole',
  stick: 'stuck',
  strike: 'struck',
  sweep: 'swept',
  swing: 'swung',
  tear: 'tore',
  throw: 'threw',
  wake: 'woke',
  wear: 'wore',
  win: 'won',
  good: 'better',
  bad: 'worse',
  far: 'further',
};

/** 常见变形：名词复数、第三人称单数、过去式、进行时、比较级 */
function inflections(word) {
  const out = new Set();
  const w = word;
  if (!w) return out;

  const irregular = IRREGULAR[w];
  if (irregular) out.add(irregular);

  const consonantY = /[^aeiou]y$/.test(w);
  const endsE = /e$/.test(w);
  const sibilant = /(s|x|z|ch|sh)$/.test(w);
  const doubled = /[^aeiou][aeiou][bdgklmnprt]$/.test(w);
  const last = w.slice(-1);

  // 复数 / 三单
  if (consonantY) out.add(`${w.slice(0, -1)}ies`);
  else if (sibilant) out.add(`${w}es`);
  else out.add(`${w}s`);

  // f / fe → ves
  if (/fe$/.test(w)) out.add(`${w.slice(0, -2)}ves`);
  else if (/f$/.test(w)) out.add(`${w.slice(0, -1)}ves`);

  // 过去式 / 进行时
  if (endsE) {
    out.add(`${w}d`);
    out.add(`${w.slice(0, -1)}ing`);
  } else {
    out.add(`${w}ed`);
    out.add(`${w}ing`);
    if (consonantY) {
      out.add(`${w.slice(0, -1)}ied`);
      out.add(`${w.slice(0, -1)}ier`);
      out.add(`${w.slice(0, -1)}iest`);
    }
    if (doubled && last) {
      out.add(`${w}${last}ed`);
      out.add(`${w}${last}ing`);
      out.add(`${w}${last}er`);
    }
  }

  // 复合词里的不规则词尾：fisherman → fishermen、grandchild → grandchildren
  for (const [base, form] of Object.entries(IRREGULAR)) {
    if (base.length >= 3 && w.length > base.length && w.endsWith(base)) {
      out.add(`${w.slice(0, -base.length)}${form}`);
    }
  }
  return out;
}

/** 变形 → 原形：把词尾可能的屈折去掉，作为「文本里的词是变形」时的兜底 */
function baseForms(word) {
  const out = new Set();
  const w = word;
  if (!w) return out;
  if (/ies$/.test(w) && w.length > 4) out.add(`${w.slice(0, -3)}y`);
  if (/ves$/.test(w) && w.length > 4) {
    out.add(`${w.slice(0, -3)}f`);
    out.add(`${w.slice(0, -3)}fe`);
  }
  if (/es$/.test(w) && w.length > 4) out.add(w.slice(0, -2));
  if (/s$/.test(w) && w.length > 3) out.add(w.slice(0, -1));
  if (/ied$/.test(w) && w.length > 4) out.add(`${w.slice(0, -3)}y`);
  if (/ed$/.test(w) && w.length > 4) {
    out.add(w.slice(0, -2));
    out.add(w.slice(0, -1));
  }
  if (/ing$/.test(w) && w.length > 5) {
    out.add(w.slice(0, -3));
    out.add(`${w.slice(0, -3)}e`);
  }
  if (/er$/.test(w) && w.length > 4) out.add(w.slice(0, -2));
  if (/est$/.test(w) && w.length > 5) out.add(w.slice(0, -3));
  // 不规则表反查：thieves → thief
  for (const [base, form] of Object.entries(IRREGULAR)) {
    if (form === w) out.add(base);
  }
  return out;
}

/** 目标词在文本里可能出现的所有形态（含原形本身） */
function wordForms(word) {
  const w = String(word || '').trim().toLowerCase();
  const forms = new Set();
  if (!w) return forms;
  forms.add(w);
  for (const item of inflections(w)) forms.add(item);
  for (const item of baseForms(w)) forms.add(item);
  // 词组只按整体匹配，拆词会误伤（turn down → turn）
  return new Set([...forms].filter((item) => item && item.length >= 2 && (w.includes(' ') ? item.includes(' ') : true)));
}

/** 文本里是否出现了目标词（任一词形）；纯函数，无外部依赖 */
function mentionsWord(text, word) {
  const source = String(text || '').toLowerCase();
  if (!source) return false;
  const w = String(word || '').trim().toLowerCase();
  if (!w) return false;
  if (source.includes(w)) return true;
  for (const form of wordForms(w)) {
    if (form !== w && form.length >= 3 && source.includes(form)) return true;
  }
  return false;
}

module.exports = { wordForms, mentionsWord, inflections, baseForms, IRREGULAR };

'use strict';
/**
 * 例句短语匹配（缺陷修复）：词形还原 + 并列候选 + 允许间隔。
 * 只读：不写库、不参与判分，只产出 anchors 供例句标注与校对使用。
 */

const { segmentPattern } = require('../phrase/segment.js');

const IRREGULAR = {
  be: 'be', is: 'be', are: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
  become: 'become', became: 'become', becoming: 'become',
  take: 'take', took: 'take', taken: 'take', taking: 'take',
  make: 'make', made: 'make', making: 'make',
  have: 'have', has: 'have', had: 'have', having: 'have',
  do: 'do', does: 'do', did: 'do', done: 'do', doing: 'do',
  introduce: 'introduce', introduced: 'introduce', introducing: 'introduce', introduction: 'introduce',
  promote: 'promote', promoted: 'promote', promoting: 'promote', promotion: 'promote',
  develop: 'develop', developed: 'develop', developing: 'develop', development: 'develop',
  apply: 'apply', applied: 'apply', applying: 'apply', application: 'apply',
  adopt: 'adopt', adopted: 'adopt', adopting: 'adopt', adoption: 'adopt',
  improve: 'improve', improved: 'improve', improving: 'improve', improvement: 'improve',
  contribute: 'contribute', contributed: 'contribute', contributing: 'contribute', contribution: 'contribute',
  place: 'place', placed: 'place', placing: 'place',
  issue: 'issue', issued: 'issue', issuing: 'issue',
  roll: 'roll', rolled: 'roll', rolling: 'roll',
  policy: 'policy', policies: 'policy',
  measure: 'measure', measures: 'measure',
  effort: 'effort', efforts: 'effort',
  resident: 'resident', residents: 'resident',
  priority: 'priority', priorities: 'priority',
  symbolize: 'symbolize', symbolizes: 'symbolize', symbolized: 'symbolize',
  reflect: 'reflect', reflects: 'reflect', reflected: 'reflect', reflection: 'reflect',
  provide: 'provide', provides: 'provide', provided: 'provide', provision: 'provide',
  enable: 'enable', enables: 'enable', enabled: 'enable',
  turn: 'turn', turns: 'turn', turned: 'turn', turning: 'turn',
  build: 'build', builds: 'build', built: 'build', building: 'build',
  work: 'work', works: 'work', working: 'work', worked: 'work',
  strengthen: 'strengthen', strengthens: 'strengthen', strengthened: 'strengthen',
  intensify: 'intensify', intensifies: 'intensify', intensified: 'intensify',
  reduce: 'reduce', reduces: 'reduce', reduced: 'reduce', reduction: 'reduce',
  protect: 'protect', protects: 'protect', protected: 'protect', protection: 'protect',
  support: 'support', supports: 'support', supported: 'support',
  // 不规则动词：brought/kept/held 这类硬剥后缀会毁词（bring→br），只能查表
  bring: 'bring', brings: 'bring', brought: 'bring', bringing: 'bring',
  buy: 'buy', buys: 'buy', bought: 'buy', buying: 'buy',
  catch: 'catch', catches: 'catch', caught: 'catch', catching: 'catch',
  teach: 'teach', teaches: 'teach', taught: 'teach', teaching: 'teach',
  think: 'think', thinks: 'think', thought: 'think', thinking: 'think',
  seek: 'seek', seeks: 'seek', sought: 'seek', seeking: 'seek',
  fight: 'fight', fights: 'fight', fought: 'fight', fighting: 'fight',
  hold: 'hold', holds: 'hold', held: 'hold', holding: 'hold',
  keep: 'keep', keeps: 'keep', kept: 'keep', keeping: 'keep',
  leave: 'leave', leaves: 'leave', left: 'leave', leaving: 'leave',
  lose: 'lose', loses: 'lose', lost: 'lose', losing: 'lose',
  meet: 'meet', meets: 'meet', met: 'meet', meeting: 'meet',
  pay: 'pay', pays: 'pay', paid: 'pay', paying: 'pay',
  say: 'say', says: 'say', said: 'say', saying: 'say',
  sell: 'sell', sells: 'sell', sold: 'sell', selling: 'sell',
  send: 'send', sends: 'send', sent: 'send', sending: 'send',
  spend: 'spend', spends: 'spend', spent: 'spend', spending: 'spend',
  stand: 'stand', stands: 'stand', stood: 'stand', standing: 'stand',
  tell: 'tell', tells: 'tell', told: 'tell', telling: 'tell',
  understand: 'understand', understands: 'understand', understood: 'understand', understanding: 'understand',
  win: 'win', wins: 'win', won: 'win', winning: 'win',
  write: 'write', writes: 'write', wrote: 'write', written: 'write', writing: 'write',
  speak: 'speak', speaks: 'speak', spoke: 'speak', spoken: 'speak', speaking: 'speak',
  break: 'break', breaks: 'break', broke: 'break', broken: 'break', breaking: 'break',
  choose: 'choose', chooses: 'choose', chose: 'choose', chosen: 'choose', choosing: 'choose',
  drive: 'drive', drives: 'drive', drove: 'drive', driven: 'drive', driving: 'drive',
  rise: 'rise', rises: 'rise', rose: 'rise', risen: 'rise', rising: 'rise',
  grow: 'grow', grows: 'grow', grew: 'grow', grown: 'grow', growing: 'grow',
  know: 'know', knows: 'know', knew: 'know', known: 'know', knowing: 'know',
  throw: 'throw', throws: 'throw', threw: 'throw', thrown: 'throw', throwing: 'throw',
  see: 'see', sees: 'see', saw: 'see', seen: 'see', seeing: 'see',
  go: 'go', goes: 'go', went: 'go', gone: 'go', going: 'go',
  come: 'come', comes: 'come', came: 'come', coming: 'come',
  get: 'get', gets: 'get', got: 'get', gotten: 'get', getting: 'get',
  give: 'give', gives: 'give', gave: 'give', given: 'give', giving: 'give',
  find: 'find', finds: 'find', found: 'find', finding: 'find',
  begin: 'begin', begins: 'begin', began: 'begin', begun: 'begin', beginning: 'begin',
  run: 'run', runs: 'run', ran: 'run', running: 'run',
  sit: 'sit', sits: 'sit', sat: 'sit', sitting: 'sit',
  set: 'set', sets: 'set', setting: 'set',
  put: 'put', puts: 'put', putting: 'put',
  cut: 'cut', cuts: 'cut', cutting: 'cut',
  hit: 'hit', hits: 'hit', hitting: 'hit',
  let: 'let', lets: 'let', letting: 'let',
  lead: 'lead', leads: 'lead', led: 'lead', leading: 'lead',
  fall: 'fall', falls: 'fall', fell: 'fall', fallen: 'fall', falling: 'fall',
  feel: 'feel', feels: 'feel', felt: 'feel', feeling: 'feel',
  hear: 'hear', hears: 'hear', heard: 'hear', hearing: 'hear',
  mean: 'mean', means: 'mean', meant: 'mean', meaning: 'mean',
  sleep: 'sleep', sleeps: 'sleep', slept: 'sleep', sleeping: 'sleep',
  wear: 'wear', wears: 'wear', wore: 'wear', worn: 'wear', wearing: 'wear',
  draw: 'draw', draws: 'draw', drew: 'draw', drawn: 'draw', drawing: 'draw',
  fly: 'fly', flies: 'fly', flew: 'fly', flown: 'fly', flying: 'fly',
  beat: 'beat', beats: 'beat', beaten: 'beat', beating: 'beat',
  hide: 'hide', hides: 'hide', hid: 'hide', hidden: 'hide', hiding: 'hide',
  ride: 'ride', rides: 'ride', rode: 'ride', ridden: 'ride', riding: 'ride',
  shake: 'shake', shakes: 'shake', shook: 'shake', shaken: 'shake', shaking: 'shake',
  show: 'show', shows: 'show', showed: 'show', shown: 'show', showing: 'show',
  sing: 'sing', sings: 'sing', sang: 'sing', sung: 'sing', singing: 'sing',
  sink: 'sink', sinks: 'sink', sank: 'sink', sunk: 'sink', sinking: 'sink',
  steal: 'steal', steals: 'steal', stole: 'steal', stolen: 'steal', stealing: 'steal',
  strike: 'strike', strikes: 'strike', struck: 'strike', striking: 'strike',
  swim: 'swim', swims: 'swim', swam: 'swim', swum: 'swim', swimming: 'swim',
  drink: 'drink', drinks: 'drink', drank: 'drink', drunk: 'drink', drinking: 'drink',
  eat: 'eat', eats: 'eat', ate: 'eat', eaten: 'eat', eating: 'eat',
  forget: 'forget', forgets: 'forget', forgot: 'forget', forgotten: 'forget', forgetting: 'forget',
  freeze: 'freeze', freezes: 'freeze', froze: 'freeze', frozen: 'freeze', freezing: 'freeze',
};

const STOP = new Set([
  'a', 'an', 'the', 'of', 'to', 'on', 'in', 'and', 'with', 'for', 'at', 'by', 'from',
  'that', 'which', 'as', 'be', 'is', 'are', 'was', 'were', 'am', 'been', 'being',
  'it', 'its', 'they', 'their', 'this', 'these', 'those', 'we', 'you', 'he', 'she',
  'sb', 'sth', 'somebody', 'something', 'do', 'does', 'did', 'done', 'doing', 'x', 'y',
]);

const GROUPS = {
  reduce: 'reduce', lower: 'reduce', lowered: 'reduce', lowering: 'reduce',
  popular: 'popular', popularity: 'popular', favored: 'popular', favorite: 'popular',
  recognize: 'recognize', recognition: 'recognize', recognized: 'recognize',
  contribute: 'contribute', contribution: 'contribute', contributions: 'contribute',
  improve: 'improve', improvement: 'improve', improvements: 'improve',
  expand: 'expand', expansion: 'expand', expanded: 'expand',
  demonstrate: 'demonstrate', demonstration: 'demonstrate', demonstrates: 'demonstrate',
  create: 'create', creation: 'create', created: 'create',
  generate: 'generate', generation: 'generate', generated: 'generate',
  exceed: 'exceed', exceeded: 'exceed', exceeding: 'exceed',
  lay: 'lay', laid: 'lay', laying: 'lay',
  rich: 'rich', richness: 'rich',
  become: 'become', emerges: 'become', emerge: 'become', emerging: 'become',
  // 以 e 收尾的动词：加 d 时只补一个字母，硬剥「ed」会变成 us / produc
  use: 'use', uses: 'use', used: 'use', using: 'use',
  produce: 'produce', produces: 'produce', produced: 'produce', producing: 'produce',
  include: 'include', includes: 'include', included: 'include', including: 'include',
  achieve: 'achieve', achieves: 'achieve', achieved: 'achieve', achieving: 'achieve',
  receive: 'receive', receives: 'receive', received: 'receive', receiving: 'receive',
  believe: 'believe', believes: 'believe', believed: 'believe', believing: 'believe',
  increase: 'increase', increases: 'increase', increased: 'increase', increasing: 'increase',
  decrease: 'decrease', decreases: 'decrease', decreased: 'decrease', decreasing: 'decrease',
  cause: 'cause', causes: 'cause', caused: 'cause', causing: 'cause',
  raise: 'raise', raises: 'raise', raised: 'raise', raising: 'raise',
  involve: 'involve', involves: 'involve', involved: 'involve', involving: 'involve',
  require: 'require', requires: 'require', required: 'require', requiring: 'require',
  compare: 'compare', compares: 'compare', compared: 'compare', comparing: 'compare',
  share: 'share', shares: 'share', shared: 'share', sharing: 'share',
  manage: 'manage', manages: 'manage', managed: 'manage', managing: 'manage',
  encourage: 'encourage', encourages: 'encourage', encouraged: 'encourage', encouraging: 'encourage',
  note: 'note', notes: 'note', noted: 'note', noting: 'note',
  state: 'state', states: 'state', stated: 'state', stating: 'state',
  base: 'base', bases: 'base', based: 'base', basing: 'base',
  face: 'face', faces: 'face', faced: 'face', facing: 'face',
  determine: 'determine', determines: 'determine', determined: 'determine', determining: 'determine',
  value: 'value', values: 'value', valued: 'value', valuing: 'value',
  employ: 'employ', employs: 'employ', employed: 'employ', employing: 'employ',
  enjoy: 'enjoy', enjoys: 'enjoy', enjoyed: 'enjoy', enjoying: 'enjoy',
  identify: 'identify', identifies: 'identify', identified: 'identify', identifying: 'identify',
  benefit: 'benefit', benefits: 'benefit', benefited: 'benefit', benefiting: 'benefit',
  remain: 'remain', remains: 'remain', remained: 'remain', remaining: 'remain',
  play: 'play', plays: 'play', played: 'play', playing: 'play',
  form: 'form', forms: 'form', formed: 'form', forming: 'form',
  represent: 'represent', represents: 'represent', represented: 'represent', representing: 'represent',
  express: 'express', expresses: 'express', expressed: 'express', expressing: 'express',
  convey: 'convey', conveys: 'convey', conveyed: 'convey', conveying: 'convey',
  embody: 'embody', embodies: 'embody', embodied: 'embody', embodying: 'embody',
  admire: 'admire', admires: 'admire', admired: 'admire', admiring: 'admire',
  welcome: 'welcome', welcomes: 'welcome', welcomed: 'welcome', welcoming: 'welcome',
  recognize: 'recognize', recognizes: 'recognize', recognized: 'recognize', recognizing: 'recognize',
};

// 本身就以 ed 收尾的原形：exceed / proceed / need …，不能再去「ed」变成 exce / ne
const ED_BASE = new Set([
  'exceed', 'proceed', 'succeed', 'speed', 'need', 'feed', 'seed', 'shed', 'bed', 'red',
  'wed', 'shred', 'breed', 'bleed', 'weed', 'deed', 'creed', 'greed', 'indeed', 'reed',
  'steed', 'embed', 'hundred', 'sacred', 'wicked', 'naked', 'aged', 'beloved', 'rugged',
  'hatred', 'kindred', 'wretched', 'learned', 'ashamed', 'sacred',
]);

const VOWEL_RE = /[aeiou]/;
// 只有 b/d/g/m/n/p/r/t 双写才是「加后缀时重复」；ss/ll/ff/zz 是词本身就有（pass、call、buzz）
const UNDOUBLE_TAIL = new Set(['b', 'd', 'g', 'm', 'n', 'p', 'r', 't']);

/** 双写辅音还原：stopped → stopp → stop；running → runn → run（passed/called 保持不动） */
function undouble(stem) {
  if (stem.length < 4) return stem;
  const last = stem.slice(-1);
  if (last !== stem.slice(-2, -1)) return stem;
  if (!UNDOUBLE_TAIL.has(last)) return stem;
  return stem.slice(0, -1);
}

/**
 * 同一个词的两种还原结果也算命中。
 * 「advancing → advanc」「produced → produc」这类以 e 收尾的动词，剥后缀必然少一个 e，
 * 与原形只差词尾一个 e，直接放行（长度 ≥4 才比较，避免 plan/plane 这类短词误判）。
 */
function sameToken(left, right) {
  if (left === right) return true;
  if (!left || !right) return false;
  if (left.length < 4 || right.length < 4) return false;
  return left === `${right}e` || right === `${left}e`;
}

function lemma(word) {
  const lower = String(word || '').toLowerCase().replace(/[^a-z']/g, '');
  if (!lower) return '';
  // 显式词形表优先：improvements→improve、generated→generate、exceeded→exceed
  // （旧实现先剥后缀，导致 improvements→improvement、exceeded→exceed 之外的原形全被切坏）
  if (IRREGULAR[lower]) return IRREGULAR[lower];
  if (GROUPS[lower]) return GROUPS[lower];
  if (ED_BASE.has(lower)) return lower;
  if (lower.endsWith('ies') && lower.length > 4) return `${lower.slice(0, -3)}y`;
  if (/(ches|shes|xes|ses|zes)$/.test(lower) && lower.length > 4) return lower.slice(0, -2);
  if (lower.endsWith('ing') && lower.length > 4) {
    const stem = lower.slice(0, -3);
    // bring / sing / king 这类「词干里没有元音」的不是现在分词，别剥
    if (!VOWEL_RE.test(stem)) return lower;
    if (stem.endsWith('i')) return `${stem.slice(0, -1)}y`;
    return undouble(stem);
  }
  if (lower.endsWith('ed') && lower.length > 3) {
    const stem = lower.slice(0, -2);
    if (!VOWEL_RE.test(stem)) return lower;
    if (stem.endsWith('i')) return `${stem.slice(0, -1)}y`;
    return undouble(stem);
  }
  if (lower.endsWith('s') && !lower.endsWith('ss') && lower.length > 2) return lower.slice(0, -1);
  return lower;
}

function tokenize(text) {
  const source = String(text || '');
  const tokens = [];
  const pattern = /[A-Za-z0-9']+/g;
  let match = pattern.exec(source);
  while (match) {
    tokens.push({ raw: match[0], lower: lemma(match[0]), start: match.index, end: match.index + match[0].length });
    match = pattern.exec(source);
  }
  return tokens;
}

function contentTokens(text) {
  return tokenize(text).filter((token) => token.lower
    && !STOP.has(token.lower)
    && token.raw.length > 1);
}

function slashCandidates(focus) {
  const parts = String(focus || '').split('/').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return [String(focus || '')];
  const lastWords = parts[parts.length - 1].split(/\s+/).filter(Boolean);
  const tails = [];
  if (lastWords.length > 1) tails.push(lastWords.slice(1).join(' '));
  if (lastWords.length > 2) tails.push(lastWords[lastWords.length - 1]);
  if (!tails.length) return parts;

  const output = [];
  for (const tail of tails) {
    for (let index = 0; index < parts.length; index += 1) {
      output.push(index === parts.length - 1 ? parts[index] : `${parts[index]} ${tail}`.trim());
    }
    output.push(parts[parts.length - 1]);
  }
  return [...new Set(output)];
}

function matchOne(candidate, blocks, exampleTokens, example) {
  let total = 0;
  let covered = 0;
  const anchors = [];
  const missing = [];
  for (const block of blocks) {
    const blockTokens = contentTokens(block);
    total += blockTokens.length;
    let cursor = 0;
    const hits = [];
    for (const token of blockTokens) {
      const index = exampleTokens.findIndex((exampleToken, position) => position >= cursor && sameToken(exampleToken.lower, token.lower));
      if (index >= 0) {
        hits.push(exampleTokens[index]);
        cursor = index + 1;
      }
    }
    covered += hits.length;
    if (hits.length) {
      const rawTokens = tokenize(block);
      const allTokens = tokenize(example);
      let start = hits[0].start;
      let end = hits[hits.length - 1].end;

      // 句首冠词/介词（the/of 等）被过滤后，把锚点扩展到块的真实首词
      const firstRaw = rawTokens[0];
      if (firstRaw && firstRaw.lower !== blockTokens[0].lower) {
        const found = allTokens.find((token) => token.lower === firstRaw.lower && token.end <= start && start - token.end <= 12);
        if (found) start = found.start;
      }

      // 句末停用词（of 等）未被比对，但应纳入高亮/挖空范围
      const lastRaw = rawTokens[rawTokens.length - 1];
      if (lastRaw && lastRaw.lower !== blockTokens[blockTokens.length - 1].lower) {
        const found = allTokens.find((token) => token.lower === lastRaw.lower && token.start >= end - 2);
        if (found) end = found.end;
      }

      // 记录「实际命中的词」的精确区间，供高亮只框住真正的词，而不把词与词之间
      // 无关的部分也框进来（如 issue policies → "issued a series of policies" 里的 a series of）。
      const tokens = [];
      for (const hit of hits) {
        const prev = tokens[tokens.length - 1];
        if (prev && /^[^A-Za-z0-9']*$/.test(example.slice(prev.end, hit.start))) {
          prev.end = hit.end; // 相邻（仅隔空格/标点）合并为一段
        } else {
          tokens.push({ start: hit.start, end: hit.end });
        }
      }

      anchors.push({
        block,
        text: example.slice(start, end),
        start,
        end,
        tokens,
        complete: hits.length === blockTokens.length,
      });
    }
    if (hits.length < blockTokens.length) missing.push(block);
  }
  return { total, covered, anchors, missing };
}

function matchExample({ focusEn = '', focusBlocks = [], exampleEn = '' } = {}) {
  const example = String(exampleEn || '');
  const exampleTokens = contentTokens(example);
  if (!exampleTokens.length) return { ok: false, ratio: 0, resolved: false, anchors: [], missing: [], candidates: [] };

  const candidates = [];
  for (const candidate of slashCandidates(focusEn)) {
    const blocks = candidate === focusEn && Array.isArray(focusBlocks) && focusBlocks.length
      ? focusBlocks
      : segmentPattern(candidate).blocks;
    if (!blocks.length) continue;
    const result = matchOne(candidate, blocks, exampleTokens, example);
    if (!result.total) continue;
    candidates.push({
      candidate,
      best: result,
      ratio: Number((result.covered / result.total).toFixed(4)),
    });
  }

  if (!candidates.length) return { ok: false, ratio: 0, resolved: false, anchors: [], missing: [], candidates: [] };
  candidates.sort((left, right) => right.ratio - left.ratio);
  const winner = candidates[0];
  return {
    ok: true,
    ratio: winner.ratio,
    resolved: winner.ratio === 1,
    anchors: winner.best.anchors,
    missing: winner.best.missing,
    matchedCandidate: winner.candidate,
    candidates: candidates.map((item) => ({ candidate: item.candidate, ratio: item.ratio })),
  };
}

module.exports = { matchExample, lemma, contentTokens, slashCandidates, IRREGULAR, STOP };
'use strict';
/**
 * 词组卡判分（P-02/P-03）。
 *
 * 只读 focus_blocks / accepted_answers / focus_en；
 * 绝不读取 example_en（例句隔离由测试反向验证）。
 */

const { PASS_SCORE, PARTIAL_SCORE } = require('./constants.js');

function safeJson(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function normalize(text) {
  return String(text == null ? '' : text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z0-9'\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokens(text) {
  return normalize(text).split(' ').filter(Boolean);
}

function levenshtein(left, right) {
  const a = String(left || '');
  const b = String(right || '');
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1] + 1, previous[j] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

function similarity(left, right) {
  const a = normalize(left);
  const b = normalize(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const max = Math.max(a.length, b.length);
  return max ? Math.max(0, 1 - levenshtein(a, b) / max) : 0;
}

/** block 的 token 是否按顺序连续出现在用户答案中 */
function containsInOrder(haystack, needle) {
  if (!needle.length) return false;
  let cursor = 0;
  for (const token of haystack) {
    if (token === needle[cursor]) {
      cursor += 1;
      if (cursor === needle.length) return true;
    }
  }
  return false;
}

function verdictOf(score) {
  if (score >= PASS_SCORE) return 'correct';
  if (score >= PARTIAL_SCORE) return 'partial';
  return 'wrong';
}

/**
 * @param {string} userAnswer
 * @param {object} card 需含 focus_en / focus_blocks / accepted_answers
 */
function gradeFocusAnswer(userAnswer, card = {}) {
  const blocks = safeJson(card.focus_blocks, []).map(normalize).filter(Boolean);
  const accepted = safeJson(card.accepted_answers, []).map(normalize).filter(Boolean);
  const focus = normalize(card.focus_en || '');
  const user = normalize(userAnswer);

  if (!user) {
    return { score: 0, verdict: 'wrong', missingBlocks: blocks, matchedCandidate: '', focusScore: 0 };
  }

  const exactAccepted = accepted.find((item) => item === user);
  if (exactAccepted) {
    return { score: 1, verdict: 'correct', missingBlocks: [], matchedCandidate: exactAccepted, focusScore: 1 };
  }
  if (focus && focus === user) {
    return { score: 1, verdict: 'correct', missingBlocks: [], matchedCandidate: focus, focusScore: 1 };
  }

  const userTokens = tokens(user);
  const missing = [];
  let hit = 0;
  for (const block of blocks) {
    if (containsInOrder(userTokens, block.split(' ').filter(Boolean))) hit += 1;
    else missing.push(block);
  }
  const coverage = blocks.length ? hit / blocks.length : 0;

  const acceptedScore = accepted.reduce((best, item) => Math.max(best, similarity(item, user)), 0);
  const focusScore = focus ? similarity(focus, user) : 0;
  const score = Math.max(coverage, focusScore, acceptedScore);

  return {
    score: Number(score.toFixed(4)),
    verdict: verdictOf(score),
    missingBlocks: missing,
    matchedCandidate: acceptedScore >= coverage ? '' : focus,
    focusScore: Number(focusScore.toFixed(4)),
  };
}

const IRREGULAR_FORMS = {
  am: 'be', is: 'be', are: 'be', was: 'be', were: 'be', been: 'be', being: 'be',
  has: 'have', had: 'have', having: 'have',
  does: 'do', did: 'do', done: 'do', doing: 'do',
  went: 'go', gone: 'go', going: 'go',
  wrote: 'write', written: 'write', writing: 'write',
  took: 'take', taken: 'take', taking: 'take',
  made: 'make', making: 'make',
  saw: 'see', seen: 'see', seeing: 'see',
  gave: 'give', given: 'give', giving: 'give',
  came: 'come', coming: 'come',
  became: 'become', becoming: 'become',
  began: 'begin', begun: 'begin', beginning: 'begin',
  broke: 'break', broken: 'break', breaking: 'break',
  chose: 'choose', chosen: 'choose', choosing: 'choose',
  rose: 'rise', risen: 'rise', rising: 'rise',
  fell: 'fall', fallen: 'fall', felt: 'feel', kept: 'keep', left: 'leave',
  lost: 'lose', met: 'meet', paid: 'pay', ran: 'run', running: 'run',
  said: 'say', sold: 'sell', sent: 'send', sat: 'sit',
  spoke: 'speak', spoken: 'speak', spent: 'spend', stood: 'stand',
  thought: 'think', understood: 'understand', won: 'win',
  wore: 'wear', worn: 'wear', built: 'build', building: 'build',
  brought: 'bring', caught: 'catch', taught: 'teach', fought: 'fight',
  bought: 'buy', found: 'find', held: 'hold', heard: 'hear', led: 'lead',
  meant: 'mean', rode: 'ride', ridden: 'ride', sang: 'sing', sung: 'sing',
  sank: 'sink', sunk: 'sink', slept: 'sleep', threw: 'throw', thrown: 'throw',
  woke: 'wake', woken: 'wake',
};

function stemSet(word) {
  const base = normalize(word);
  const set = new Set([base]);
  if (IRREGULAR_FORMS[base]) {
    set.add(IRREGULAR_FORMS[base]);
    return set;
  }
  const add = (value) => { if (value && value.length > 1) set.add(value); };
  if (base.length > 3 && base.endsWith('ies')) add(`${base.slice(0, -3)}y`);
  if (base.length > 3 && base.endsWith('es')) add(base.slice(0, -2));
  if (base.length > 3 && base.endsWith('s')) add(base.slice(0, -1));
  if (base.length > 4 && base.endsWith('ied')) add(`${base.slice(0, -3)}y`);
  if (base.length > 3 && base.endsWith('ed')) {
    const stem = base.slice(0, -2);
    add(stem);
    add(`${stem}e`);
    if (stem.length > 2 && stem[stem.length - 1] === stem[stem.length - 2]) add(stem.slice(0, -1));
  }
  if (base.length > 4 && base.endsWith('ing')) {
    const stem = base.slice(0, -3);
    add(stem);
    add(`${stem}e`);
    if (stem.length > 2 && stem[stem.length - 1] === stem[stem.length - 2]) add(stem.slice(0, -1));
  }
  if (base.length > 3 && base.endsWith('er')) {
    const stem = base.slice(0, -2);
    add(stem);
    add(`${stem}e`);
  }
  if (base.length > 4 && base.endsWith('est')) {
    const stem = base.slice(0, -3);
    add(stem);
    add(`${stem}e`);
  }
  if (base.length > 3 && base.endsWith('ly')) add(base.slice(0, -2));
  return set;
}

function sameLemma(left, right) {
  const first = stemSet(left);
  const second = stemSet(right);
  for (const value of first) {
    if (second.has(value)) return true;
  }
  return false;
}

function alignWords(expectedWords, userWords) {
  const rows = expectedWords.length + 1;
  const cols = userWords.length + 1;
  const dp = Array.from({ length: rows }, () => new Array(cols).fill(0));
  const ops = Array.from({ length: rows }, () => new Array(cols).fill(''));
  for (let i = 1; i < rows; i += 1) { dp[i][0] = i; ops[i][0] = 'del'; }
  for (let j = 1; j < cols; j += 1) { dp[0][j] = j; ops[0][j] = 'ins'; }
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const matchCost = expectedWords[i - 1] === userWords[j - 1]
        ? 0
        : sameLemma(expectedWords[i - 1], userWords[j - 1]) ? 0.5 : 1;
      let best = dp[i - 1][j - 1] + matchCost;
      let op = 'match';
      if (dp[i - 1][j] + 1 < best) { best = dp[i - 1][j] + 1; op = 'del'; }
      if (dp[i][j - 1] + 1 < best) { best = dp[i][j - 1] + 1; op = 'ins'; }
      dp[i][j] = best;
      ops[i][j] = op;
    }
  }

  const words = [];
  const extra = [];
  let i = expectedWords.length;
  let j = userWords.length;
  while (i > 0 || j > 0) {
    const op = ops[i]?.[j];
    if (i > 0 && j > 0 && op === 'match') {
      const expected = expectedWords[i - 1];
      const actual = userWords[j - 1];
      const status = expected === actual ? 'correct' : sameLemma(expected, actual) ? 'form' : 'wrong';
      words.unshift({ expected, actual, status, score: status === 'correct' ? 1 : status === 'form' ? 0.5 : 0 });
      i -= 1;
      j -= 1;
    } else if (i > 0 && (j === 0 || op === 'del')) {
      words.unshift({ expected: expectedWords[i - 1], actual: '', status: 'missing', score: 0 });
      i -= 1;
    } else {
      extra.unshift(userWords[j - 1]);
      j -= 1;
    }
  }
  return { words, extra };
}

/** 词组小测按单词判分：拼错 0、变形 0.5、正确 1；准确率=得分/词数。 */
function gradePhraseWords(userAnswer, expectedAnswer) {
  const expectedWords = tokens(expectedAnswer);
  const userWords = tokens(userAnswer);
  if (!expectedWords.length) {
    return {
      score: 0, verdict: 'wrong', words: [], extra: [], missingBlocks: [],
      normalizedAnswer: '', normalizedUser: '',
    };
  }
  const { words, extra } = alignWords(expectedWords, userWords);
  const score = Number((words.reduce((sum, word) => sum + word.score, 0) / expectedWords.length).toFixed(4));
  const verdict = score >= 0.9999 ? 'correct' : score >= 0.5 ? 'partial' : 'wrong';
  return {
    score,
    verdict,
    words,
    extra,
    missingBlocks: words.filter((word) => word.status !== 'correct').map((word) => word.expected),
    matchedCandidate: String(expectedAnswer || ''),
    focusScore: score,
    normalizedAnswer: normalize(expectedAnswer),
    normalizedUser: normalize(userAnswer),
  };
}

module.exports = {
  normalize,
  tokens,
  similarity,
  containsInOrder,
  gradeFocusAnswer,
  gradePhraseWords,
  verdictOf,
};
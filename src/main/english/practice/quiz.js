'use strict';
/**
 * 自测题型引擎（T-M1-05 / T-M1-06）。
 * 纯函数；不 require AI、关系树或拆解模块；不下发答案键。
 */

const { normalizeVariant, jaccard, isExampleLeak } = require('../phrase/variants.js');
const { QUIZ_DISTRACTOR_EXCLUDE, QUIZ_OPTION_DEDUPE } = require('../phrase/constants.js');
const { mulberry32, shuffle } = require('./prng.js');

function normalizeRoot(card = {}) {
  return {
    cardId: card.cardId || card.id || '',
    focusEn: String(card.focusEn || card.focus_en || '').trim(),
    hintZh: String(card.hintZh || card.hint_zh || card.trigger_zh || '').trim(),
    acceptedAnswers: Array.isArray(card.acceptedAnswers)
      ? card.acceptedAnswers
      : Array.isArray(card.accepted_answers) ? card.accepted_answers : [],
    exampleEn: String(card.exampleEn || card.example_en || '').trim(),
  };
}

function buildPool({ root = {}, candidates = [] } = {}) {
  const normalized = normalizeRoot(root);
  const accepted = normalized.acceptedAnswers.map(normalizeVariant);
  const pool = [];
  const rejected = [];

  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const focus = String(candidate.focusEn || candidate.focus_en || '').trim();
    if (!focus) { rejected.push({ focus: '', reason: 'not_ready' }); continue; }
    if (candidate.cardId && candidate.cardId === normalized.cardId) continue;
    const value = normalizeVariant(focus);
    if (jaccard(value, normalized.focusEn) >= QUIZ_DISTRACTOR_EXCLUDE) {
      rejected.push({ focus, reason: 'too_similar' });
      continue;
    }
    if (accepted.some((item) => item === value || jaccard(item, value) >= QUIZ_DISTRACTOR_EXCLUDE)) {
      rejected.push({ focus, reason: 'is_variant' });
      continue;
    }
    if (isExampleLeak(focus, normalized.exampleEn)) {
      rejected.push({ focus, reason: 'example_leak' });
      continue;
    }
    if (value.split(' ').filter(Boolean).length > 12) {
      rejected.push({ focus, reason: 'sentence_like' });
      continue;
    }
    pool.push({ text: focus, cardId: candidate.cardId || '', tag: candidate.tag || '', deckId: candidate.deckId || '' });
  }
  return { pool, rejected };
}

function buildChoiceQuestion({ root = {}, pool = [], seed = 1 } = {}) {
  const normalized = normalizeRoot(root);
  const correct = normalized.focusEn;
  if (!correct) return { kind: 'quiz_tf', degrade: 'E-PRAC-005' };

  const rand = mulberry32(seed);
  const used = [normalizeVariant(correct)];
  const picked = [];
  const candidates = shuffle((Array.isArray(pool) ? pool : []).filter((item) => item && item.text), rand);

  for (let round = 0; round < 5 && picked.length < 3; round += 1) {
    for (const item of candidates) {
      const value = normalizeVariant(item.text);
      if (!value || used.includes(value)) continue;
      if (used.some((seen) => jaccard(seen, value) >= QUIZ_OPTION_DEDUPE)) continue;
      used.push(value);
      picked.push(item.text);
      if (picked.length >= 3) break;
    }
  }
  if (picked.length < 3) return { kind: 'quiz_tf', degrade: 'choice_insufficient' };

  const options = shuffle([correct, ...picked], rand).map((text, index) => ({
    key: String.fromCharCode(65 + index),
    text,
  }));
  let answerKey = options.find((option) => option.text === correct).key;
  if (answerKey === 'A' && options.length > 1) {
    [options[0], options[1]] = [options[1], options[0]];
    answerKey = options.find((option) => option.text === correct).key;
  }
  return {
    kind: 'quiz_choice',
    stem: normalized.hintZh || '选择正确的考点词组',
    options,
    answerKey,
    fingerprint: `${normalized.cardId}|choice|${answerKey}|${options.map((option) => option.text).join('~')}`,
  };
}

function buildTampered(focus, seed) {
  const words = String(focus || '').split(/\s+/).filter(Boolean);
  const fixedIndexes = words
    .map((word, index) => ({ word, index }))
    .filter((item) => /^[a-z]/i.test(item.word))
    .map((item) => item.index);
  if (!fixedIndexes.length) return null;

  const rand = mulberry32(seed);
  const mode = Math.floor(rand() * 3);
  const copy = [...words];
  let note = '';

  if (mode === 0 && fixedIndexes.length >= 3) {
    const middle = fixedIndexes[Math.floor(fixedIndexes.length / 2)];
    note = `删去 ${copy[middle]}`;
    copy.splice(middle, 1);
  } else if (mode === 1 && fixedIndexes.length >= 2) {
    const first = fixedIndexes[0];
    const second = fixedIndexes[1];
    note = `调整 ${copy[first]} 与 ${copy[second]} 的顺序`;
    [copy[first], copy[second]] = [copy[second], copy[first]];
  } else {
    const last = fixedIndexes[fixedIndexes.length - 1];
    const word = copy[last];
    const changed = /(s|ed|ing)$/.test(word) ? `${word}ly` : `${word}s`;
    note = `${word} → ${changed}`;
    copy[last] = changed;
  }

  const text = copy.join(' ').trim();
  if (!text) return null;
  if (jaccard(text, focus) >= 0.9) return null;
  return { text, note: note.slice(0, 80) };
}

function buildTrueFalse({ root = {}, seed = 1 } = {}) {
  const normalized = normalizeRoot(root);
  // 判断「对/错」只依据目标本身：同义/近义答案（acceptedAnswers）不再作为「正确陈述」，
  // 免得把近义表达当成原词的对错题（已并入语音听写，近义不算对）。故 positives 只放 focusEn。
  const positives = [normalized.focusEn].filter(Boolean);
  if (!normalized.focusEn) return { kind: 'quiz_tf', degrade: 'E-PRAC-005' };

  const tampered = buildTampered(normalized.focusEn, seed);
  if (!tampered) return { kind: 'quiz_tf', degrade: 'E-PRAC-005' };

  const rand = mulberry32(seed ^ 0x9e3779b9);
  const sayTrue = positives.length > 0 && rand() < 0.5;
  const statement = sayTrue ? positives[Math.floor(rand() * positives.length)] : tampered.text;
  const answerKey = sayTrue ? 'T' : 'F';

  return {
    kind: 'quiz_tf',
    statement,
    answerKey,
    tfIsTrue: sayTrue ? 1 : 0,
    tamperNote: sayTrue ? '' : tampered.note,
    fingerprint: `${normalized.cardId}|tf|${answerKey}|${statement}`,
  };
}

function buildQuizQuestion({ card = {}, pool = [], seed = 1, kind = 'quiz_choice' } = {}) {
  if (kind === 'quiz_tf') return buildTrueFalse({ root: card, seed });
  const choice = buildChoiceQuestion({ root: card, pool, seed });
  if (choice.kind === 'quiz_choice') return choice;
  return buildTrueFalse({ root: card, seed });
}

function toClientQuestion(question) {
  if (!question) return null;
  if (question.kind === 'quiz_choice') {
    return {
      kind: 'quiz_choice',
      stem: question.stem,
      options: (question.options || []).map((option) => ({ key: option.key, text: option.text })),
      fingerprint: question.fingerprint,
      degrade: question.degrade || '',
    };
  }
  return {
    kind: 'quiz_tf',
    statement: question.statement,
    fingerprint: question.fingerprint,
    degrade: question.degrade || '',
  };
}

function gradeQuiz(question, chosenKey) {
  if (!question) return { correct: 0, chosenKey: '', answerKey: '', optionSnapshot: [] };
  return {
    correct: String(chosenKey || '') === String(question.answerKey || '') ? 1 : 0,
    chosenKey: String(chosenKey || ''),
    answerKey: String(question.answerKey || ''),
    optionSnapshot: question.options || [],
  };
}

module.exports = {
  normalizeRoot,
  buildPool,
  buildChoiceQuestion,
  buildTrueFalse,
  buildQuizQuestion,
  toClientQuestion,
  gradeQuiz,
};
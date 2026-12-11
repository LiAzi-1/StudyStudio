'use strict';
/**
 * 题型枚举单一来源。
 *
 * 约束：纯枚举/纯函数，禁止 require 数据库、AI 或 electron。
 * 业务层（main / renderer / 测试）只允许引用这里，不得散落硬编码字符串。
 */

const QUESTION_TYPES = Object.freeze(['write', 'spell', 'shadow', 'quiz_choice', 'quiz_tf']);
const REVIEW_TYPES = Object.freeze(['write', 'spell']);
const PRACTICE_TYPES = Object.freeze(['shadow', 'quiz_choice', 'quiz_tf']);

const QUESTION_LABELS = Object.freeze({
  write: '默写',
  spell: '拼写',
  shadow: '跟打',
  quiz_choice: '自测 · 四选一',
  quiz_tf: '自测 · 判断',
});

const MODE_LABELS = Object.freeze({
  review: '复习',
  shadow: '练习 · 跟打',
  quiz: '练习 · 自测',
});

const PRACTICE_MODES = Object.freeze(['shadow', 'quiz']);

function isQuestionType(value) {
  return QUESTION_TYPES.includes(String(value || ''));
}

function isPracticeType(value) {
  return PRACTICE_TYPES.includes(String(value || ''));
}

function isReviewType(value) {
  return REVIEW_TYPES.includes(String(value || ''));
}

function assertPracticeType(value) {
  if (!isPracticeType(value)) {
    const error = new Error(`不是练习题型：${value}`);
    error.code = 'E-PRAC-002';
    throw error;
  }
  return value;
}

function assertQuestionType(value) {
  if (!isQuestionType(value)) {
    const error = new Error(`未知题型：${value}`);
    error.code = 'E-PRAC-002';
    throw error;
  }
  return value;
}

module.exports = Object.freeze({
  QUESTION_TYPES,
  REVIEW_TYPES,
  PRACTICE_TYPES,
  PRACTICE_MODES,
  QUESTION_LABELS,
  MODE_LABELS,
  isQuestionType,
  isPracticeType,
  isReviewType,
  assertPracticeType,
  assertQuestionType,
});
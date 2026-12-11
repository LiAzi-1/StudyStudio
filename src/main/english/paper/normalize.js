'use strict';
/**
 * paper 域归一、哈希、出处 label 与文件夹名净化（T-PR-P0-03）。
 * 纯函数：不读写库、不读文件；sourceHash 接收 buffer。
 */

const crypto = require('crypto');
const path = require('path');
const { normalizeVariant } = require('../phrase/variants.js');

function normalizeText(text) {
  return String(text == null ? '' : text)
    .normalize('NFKC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
}

function normalizeTitle(text) {
  return String(text == null ? '' : text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '')
    .trim();
}

function normalizeAnswer(text) {
  return normalizeText(text).toLowerCase();
}

function textHash(text) {
  return crypto.createHash('sha256').update(normalizeText(text)).digest('hex').slice(0, 32);
}

function focusKey(focus) {
  return normalizeVariant(focus).slice(0, 120);
}

function sourceHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 32);
}

function stripAbsolutePath(value) {
  const text = String(value == null ? '' : value);
  const absolute = /[A-Za-z]:[\\/]|^\/|^\\\\/.test(text);
  if (!absolute) return { value: text, stripped: false };
  return { value: path.basename(text.replace(/\\/g, '/')), stripped: true };
}

function buildSourceLabel({ title = '', blockLabel = '', paragraphOrdinal = 0, questionNo = 0 } = {}) {
  const parts = [];
  const safeTitle = String(title || '').trim();
  if (safeTitle) parts.push(safeTitle);
  if (blockLabel) parts.push(String(blockLabel).trim());
  if (paragraphOrdinal > 0) parts.push(`第 ${paragraphOrdinal} 段`);
  if (questionNo > 0) parts.push(`第 ${questionNo} 题`);
  const label = parts.join(' · ') || '出处未知';
  return label.slice(0, 200);
}

function sanitizeDeckName(name) {
  const cleaned = String(name == null ? '' : name)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '未命名试卷';
  if (cleaned.length <= 60) return cleaned;

  const separator = cleaned.lastIndexOf(' · ');
  if (separator > 0) {
    const prefix = cleaned.slice(0, separator);
    const suffix = cleaned.slice(separator);
    const room = Math.max(1, 60 - suffix.length);
    return `${prefix.slice(0, room).trim()}${suffix}`;
  }
  return cleaned.slice(0, 60).trim();
}

module.exports = {
  normalizeText,
  normalizeTitle,
  normalizeAnswer,
  textHash,
  focusKey,
  sourceHash,
  stripAbsolutePath,
  buildSourceLabel,
  sanitizeDeckName,
};
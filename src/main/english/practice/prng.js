'use strict';
/**
 * 确定性伪随机（T-M1-04）。
 * 禁止 Math.random / crypto / 新增依赖；结果只由 seed 决定。
 */

function seedFrom(...parts) {
  const text = parts.map((part) => String(part == null ? '' : part)).join('|');
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = Number(seed) >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(items, rand) {
  const list = Array.isArray(items) ? [...items] : [];
  for (let index = list.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(rand() * (index + 1));
    [list[index], list[swap]] = [list[swap], list[index]];
  }
  return list;
}

function pickIndex(length, rand) {
  if (!Number.isFinite(length) || length <= 0) return -1;
  return Math.min(length - 1, Math.floor(rand() * length));
}

module.exports = { seedFrom, mulberry32, shuffle, pickIndex };
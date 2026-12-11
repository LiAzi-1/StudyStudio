'use strict';
/**
 * 小测抽题与正确率加权（纯函数）。
 * 权重：作答次数 < 3 视为冷启动，权重 1；否则 w = clamp(1 + 2*(1-正确率), 1, 3)。
 */

const MIN_ATTEMPTS = 3;
const MIN_WEIGHT = 1;
const MAX_WEIGHT = 3;

function clamp(value, low, high) {
  return Math.min(high, Math.max(low, value));
}

function correctRate(correct, attempts) {
  const total = Math.max(0, Number(attempts) || 0);
  if (!total) return 0;
  return clamp((Number(correct) || 0) / total, 0, 1);
}

function cardWeight(attempts, correct) {
  const total = Math.max(0, Number(attempts) || 0);
  if (total < MIN_ATTEMPTS) return MIN_WEIGHT;
  return clamp(1 + 2 * (1 - correctRate(correct, total)), MIN_WEIGHT, MAX_WEIGHT);
}

/**
 * 加权无放回抽样。
 * @param {Array} items
 * @param {number} count
 * @param {(item:any)=>number} weightOf
 * @param {()=>number} rng 返回 [0,1)
 */
function weightedSampleWithoutReplacement(items, count, weightOf, rng = Math.random) {
  const list = Array.isArray(items) ? items.slice() : [];
  const target = Math.min(Math.max(0, Math.floor(Number(count) || 0)), list.length);
  const pool = list.map((item) => ({ item, weight: Math.max(0, Number(weightOf(item)) || 0) }));
  const picked = [];
  while (picked.length < target && pool.length) {
    let total = 0;
    for (const entry of pool) total += entry.weight;
    let index = 0;
    if (total <= 0) {
      index = Math.floor(rng() * pool.length);
      if (index >= pool.length) index = pool.length - 1;
    } else {
      let roll = rng() * total;
      index = 0;
      for (; index < pool.length; index += 1) {
        roll -= pool[index].weight;
        if (roll < 0) break;
      }
      if (index >= pool.length) index = pool.length - 1;
    }
    picked.push(pool[index].item);
    pool.splice(index, 1);
  }
  return picked;
}

module.exports = {
  MIN_ATTEMPTS,
  MIN_WEIGHT,
  MAX_WEIGHT,
  clamp,
  correctRate,
  cardWeight,
  weightedSampleWithoutReplacement,
};
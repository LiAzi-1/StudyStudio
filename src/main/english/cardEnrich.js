'use strict';
/**
 * 词条内容补全：把「没有例句 / 例句不是句子 / 缺音标」的卡片用内置能力补齐。
 *
 * 词库录入历史遗留问题：1965 张卡的 answer_en 直接就是 focus_en（没有例句），
 * 3 张完全为空，4398 张 pron 全空。小测因此退化成「看中文默写」，
 * 没法在句子语境里挖空。
 *
 * 补全链路复用 paper/enrich.js（本地 ECDICT → 在线词典 → AI 汇总），
 * 不另造一套。补完 answer_en 后，小测的 matchExample 会在新句子里
 * 重新定位目标词（含词形变化），挖空自动生效，不需要额外写锚点。
 */

const enrich = require('./paper/enrich.js');
const { mentionsWord } = require('./wordForms.js');
const { looksLikeSentence, looksLikeWrittenSentence } = require('./practice/quizFilters.js');

const DEFAULT_BATCH = 20;
const DEFAULT_CONCURRENCY = 3;

function needsExample(card) {
  // 与抽题同一口径：短语当例句也算「缺例句」，否则小测里挖的是搭配
  return !looksLikeWrittenSentence(card.answer_en, card.focus_en);
}

function needsHint(card) {
  const hint = String(card.hint_zh || '').trim();
  if (!hint) return true;
  return hint.toLowerCase() === String(card.focus_en || '').trim().toLowerCase();
}

function needsPron(card) {
  return !String(card.pron || '').trim();
}

/**
 * 例句下面挂的中文是不是「词条释义」而不是「例句翻译」。
 *
 * 历史导入把 hint_zh 同时写进了 prompt_zh（真实库 1876 张），于是小测例句下面
 * 显示的是 `n. 声迹, 声槽, 声带` 这种词义，和英文句子对不上。
 */
function needsSentenceZh(card) {
  const answer = String(card.answer_en || '').trim();
  if (!looksLikeSentence(answer, card.focus_en)) return false;
  const prompt = String(card.prompt_zh || '').trim();
  if (!prompt) return true;
  const hint = String(card.hint_zh || '').trim();
  return Boolean(hint) && prompt === hint;
}

/** 这张卡还缺什么，供自检与前端 AI 小图标共用 */
function issuesOf(card) {
  const issues = {
    noExample: needsExample(card),
    noHint: needsHint(card),
    sentenceZhMismatch: needsSentenceZh(card),
    noPron: needsPron(card),
  };
  const list = [];
  if (issues.noExample) list.push('缺例句');
  if (issues.noHint) list.push('缺中文释义');
  if (issues.sentenceZhMismatch) list.push('例句中文对不上');
  if (issues.noPron) list.push('缺音标');
  return { ...issues, list, count: list.length };
}

/**
 * 找出需要补全的卡片；dryRun 时也用它统计。
 * @param {object} db 插件库
 * @param {number} limit 取多少张
 * @param {object} options.deep=true 时把「例句中文对不上」的卡也纳入队列
 */
function findPending(db, limit = DEFAULT_BATCH, options = {}) {
  const deep = options.deep === true;
  const rows = db.prepare(`
    SELECT id, focus_en, answer_en, prompt_zh, hint_zh, pron
    FROM translation_cards
    WHERE COALESCE(deleted_at, '') = '' AND COALESCE(legacy, 0) = 0
      AND COALESCE(is_extension, 0) = 0
    ORDER BY
      CASE WHEN COALESCE(answer_en, '') = '' THEN 0
           WHEN LOWER(TRIM(answer_en)) = LOWER(TRIM(focus_en)) THEN 1
           ELSE 2 END,
      created_at
  `).all();

  const breakdown = { noExample: 0, noHint: 0, zhMismatch: 0, noPron: 0 };
  for (const card of rows) {
    if (needsExample(card)) breakdown.noExample += 1;
    if (needsHint(card)) breakdown.noHint += 1;
    if (needsSentenceZh(card)) breakdown.zhMismatch += 1;
    if (needsPron(card)) breakdown.noPron += 1;
  }

  // 常规队列只收「缺例句 / 缺释义」；deep 模式额外收「例句中文对不上」。
  // 音标不单独入队：历史上 pron 从没写过，全量入队会把队列撑爆，补例句时顺带补即可。
  const pending = rows.filter(
    (card) => needsExample(card) || needsHint(card) || (deep && needsSentenceZh(card)),
  );
  return { pending, total: pending.length, breakdown, batch: pending.slice(0, Math.max(1, limit)) };
}

/** 新例句里必须真的含有目标词，否则宁可不用（避免 AI 跑题） */
function mentions(text, word) {
  return mentionsWord(text, word);
}

/**
 * 从候选例句里挑一条能用的：优先「完整句子」，其次任何含目标词的句子。
 * AI 对冷僻词常常只给 `purple plums`、`economic theory` 这种搭配，
 * 只按「含目标词」挑就会把短语当成例句写进去。
 */
function pickUsableExample(examples, word) {
  const list = (Array.isArray(examples) ? examples : [])
    .filter((item) => item && item.en && mentions(item.en, word));
  if (!list.length) return null;
  return list.find((item) => looksLikeWrittenSentence(item.en, word))
    || list.find((item) => looksLikeSentence(item.en, word))
    || list[0];
}

/** 去掉大小写/标点/空白后比较两句英文是不是同一句 */
function sameSentence(left, right) {
  const norm = (value) => String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return Boolean(norm(left)) && norm(left) === norm(right);
}

/**
 * 把 enrichWord 的降级原因翻成一句人话。
 * 额度用完（402）和限流（429）长得完全一样，但用户能做的事完全不同，
 * 所以这里明确区分，别只回一句「补不出来」。
 */
function describeFailure(diagnostic = {}) {
  const warnings = Array.isArray(diagnostic.warnings) ? diagnostic.warnings : [];
  const text = warnings.join(' ');
  const brief = text.replace(/\s+/g, ' ').trim().slice(0, 60);
  if (/402|insufficient balance|quota|余额|欠费/i.test(text)) return 'AI 额度不足（402），这句中文暂时翻不了，充值后再点一次';
  if (/429|rate limit|too many requests/i.test(text)) return 'AI 调用被限流（429），稍后再点一次';
  if (/未配置|no[_\s-]?key|not configured/i.test(text) || diagnostic.degraded === 'no_ai') {
    return '未配置 AI：能补英文例句，但翻不了例句的中文';
  }
  if (diagnostic.degraded === 'offline') return '当前离线，在线词典也没取到例句';
  if (diagnostic.degraded === 'no_example') return '在线词典和 AI 都没给出可用例句，可稍后再点一次';
  if (diagnostic.degraded === 'no_sentence') return '取到的都是短语、不是完整句子，换个时间再点一次';
  if (diagnostic.degraded === 'translate_failed') {
    return brief ? `例句有了，但中文没翻出来（${brief}）` : '例句有了，但中文没翻出来';
  }
  if (diagnostic.degraded === 'ai_failed') return 'AI 调用失败，在线词典也没取到可用例句';
  if (brief) return `AI 没给出可用结果（${brief}）`;
  return 'AI 没能补出可用内容，可稍后重试';
}

/** 单卡补全：只产出「需要改的字段」，不改动复习调度 */
async function buildPatch(card) {
  const word = String(card.focus_en || '').trim();
  if (!word) return { patch: null, degraded: '', warnings: ['缺少词条'] };
  let result = null;
  try {
    result = await enrich.enrichWord({ word, context: String(card.answer_en || '') });
  } catch (error) {
    return { patch: null, degraded: 'threw', warnings: [error?.message || String(error)] };
  }
  if (!result || result.ok === false) {
    return { patch: null, degraded: 'failed', warnings: [(result && result.message) || '补全接口无返回'] };
  }

  const patch = {};
  const usable = pickUsableExample(result.examples, word);

  if (needsExample(card) && usable) {
    // 短语不算例句：the biology of the whale 这种写进去，小测挖空会变成填搭配
    if (!looksLikeWrittenSentence(usable.en, word)) {
      return { patch: null, degraded: 'no_sentence', warnings: [String(usable.en).slice(0, 60)] };
    }
    const sentence = String(usable.en).trim().slice(0, 400);
    // 换例句必须连中文一起换：只写英文、留着原来的词条释义，等于亲手造一张「对不上」。
    // 没有现成译文就单翻这一句；翻不出来就整条不写，宁可还缺例句，也不留错配的中文。
    let zh = String(usable.zh || '').trim();
    if (!zh) {
      const translated = await enrich.translateSentence({ text: sentence, word });
      if (translated && translated.ok && translated.zh) {
        zh = String(translated.zh).trim();
      } else {
        return {
          patch: null,
          degraded: 'translate_failed',
          warnings: [translated?.message || '例句没有中文译文', ...(result.warnings || [])],
        };
      }
    }
    patch.answer_en = sentence;
    patch.prompt_zh = zh.slice(0, 200);
  } else if (needsSentenceZh(card)) {
    // 例句本身没问题，缺的是「这句话的译文」。
    // AI 恰好给了同一句就省一次调用，否则单独翻这一句——不能拿别的句子的译文顶上。
    const answer = String(card.answer_en || '').trim();
    if (usable && usable.zh && sameSentence(usable.en, answer)) {
      patch.prompt_zh = String(usable.zh).trim().slice(0, 200);
    } else {
      const translated = await enrich.translateSentence({ text: answer, word });
      if (translated && translated.ok && translated.zh) {
        patch.prompt_zh = String(translated.zh).trim().slice(0, 200);
      } else if (translated && translated.message) {
        return { patch: null, degraded: result.degraded || 'translate_failed', warnings: [translated.message, ...(result.warnings || [])] };
      }
    }
  }

  if (needsHint(card) && result.translation) {
    patch.hint_zh = String(result.translation).trim().slice(0, 120);
  }

  if (needsPron(card) && result.phoneticDisplay) {
    patch.pron = String(result.phoneticDisplay).trim().slice(0, 80);
  }

  // 例句还是空的：明确说「没取到例句」，别回一句含糊的「补不出来」
  if (!Object.keys(patch).length && needsExample(card) && !usable) {
    return {
      patch: null,
      degraded: 'no_example',
      warnings: ['没取到可用例句', ...(result.warnings || [])],
    };
  }

  return {
    patch: Object.keys(patch).length ? patch : null,
    degraded: result.degraded || '',
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
  };
}

/** 小并发池：网络 + AI 调用不宜打满 */
async function runPool(items, worker, concurrency = DEFAULT_CONCURRENCY) {
  const results = new Array(items.length).fill(null);
  let cursor = 0;
  const size = Math.max(1, Math.min(concurrency, items.length));
  const runners = Array.from({ length: size }, async () => {
    while (cursor < items.length) {
      const at = cursor;
      cursor += 1;
      results[at] = await worker(items[at], at);
    }
  });
  await Promise.all(runners);
  return results;
}

/** 把一批已经选好的卡片跑完并写库（单批 / 全量共用） */
async function applyBatch(database, cards, concurrency = DEFAULT_CONCURRENCY) {
  if (!Array.isArray(cards) || !cards.length) return { repaired: 0, items: [] };

  const patches = await runPool(cards, (card) => buildPatch(card), concurrency);

  const now = new Date().toISOString();
  const update = database.prepare(`
    UPDATE translation_cards
    SET answer_en = ?, prompt_zh = ?, hint_zh = ?, pron = ?, updated_at = ?
    WHERE id = ?
  `);

  const items = [];
  let repaired = 0;
  database.transaction(() => {
    cards.forEach((card, index) => {
      const built = patches[index];
      const patch = built && built.patch;
      if (!patch) return;
      update.run(
        patch.answer_en ?? card.answer_en,
        patch.prompt_zh ?? card.prompt_zh,
        patch.hint_zh ?? card.hint_zh,
        patch.pron ?? card.pron,
        now,
        card.id,
      );
      repaired += 1;
      items.push({
        cardId: card.id,
        focus: card.focus_en,
        fields: Object.keys(patch),
        example: patch.answer_en ? String(patch.answer_en).slice(0, 90) : '',
      });
    });
  })();

  return { repaired, items };
}

/**
 * 批量补全。
 * @param {object} options
 * @param {object} options.database 已打开的插件库句柄
 * @param {number} options.limit 本次最多处理多少张（默认 20，配合前端「再补一批」）
 * @param {boolean} options.dryRun 只统计不写库
 * @param {number} options.concurrency 并发数
 */
async function enrichCards({ database, limit = DEFAULT_BATCH, dryRun = false, concurrency = DEFAULT_CONCURRENCY } = {}) {
  if (!database) return { ok: false, code: 'E-SCHEMA-003', message: '缺少数据库句柄' };

  let found;
  try {
    found = findPending(database, limit);
  } catch (error) {
    return { ok: false, code: 'E-SCHEMA-003', message: `读取词条失败：${error.message || error}` };
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      total: found.total,
      breakdown: found.breakdown,
      batch: found.batch.length,
      repaired: 0,
      remaining: found.total,
    };
  }
  if (!found.batch.length) {
    return { ok: true, total: 0, repaired: 0, remaining: 0, items: [] };
  }

  const { repaired, items } = await applyBatch(database, found.batch, concurrency);

  const after = findPending(database, 1);
  return {
    ok: true,
    total: found.total,
    repaired,
    remaining: after.total,
    items,
  };
}

/**
 * 单卡补全：词库列表里点一下 AI 小图标就走这里。
 * 与批量补全同一套 buildPatch，只是不进队列、不拍快照。
 */
async function enrichOne({ database, cardId } = {}) {
  if (!database) return { ok: false, code: 'E-SCHEMA-003', message: '缺少数据库句柄' };
  const id = String(cardId || '').trim();
  if (!id) return { ok: false, code: 'E-CARD-004', message: '缺少词条 id' };

  const read = database.prepare(`
    SELECT id, focus_en, answer_en, prompt_zh, hint_zh, pron
    FROM translation_cards WHERE id = ?
  `);
  const card = read.get(id);
  if (!card) return { ok: false, code: 'E-CARD-404', message: '词条不存在' };

  const before = issuesOf(card);
  const built = await buildPatch(card);
  const patch = built && built.patch;
  if (!patch) {
    return {
      ok: true,
      repaired: 0,
      patch: null,
      card,
      before,
      after: before,
      degraded: built.degraded || '',
      warnings: built.warnings || [],
      message: before.count ? describeFailure(built) : '这张卡不需要补全',
    };
  }

  database.prepare(`
    UPDATE translation_cards
    SET answer_en = ?, prompt_zh = ?, hint_zh = ?, pron = ?, updated_at = ?
    WHERE id = ?
  `).run(
    patch.answer_en ?? card.answer_en,
    patch.prompt_zh ?? card.prompt_zh,
    patch.hint_zh ?? card.hint_zh,
    patch.pron ?? card.pron,
    new Date().toISOString(),
    id,
  );

  const after = read.get(id);
  return { ok: true, repaired: 1, patch, card: after, before, after: issuesOf(after) };
}

/**
 * 一次性补全：先把待补卡片拍成快照，再按批跑完。
 *
 * 为什么不是「循环调用 enrichCards」：那样每批都要把全库 4000 多行读一遍、
 * 再重新排序，1900 张要跑近百轮；而且中途失败的卡片会被反复重新入队，
 * 永远跑不完。这里拍一次快照、每张只尝试一次，跑完再看还剩多少。
 *
 * @param {object} options
 * @param {object} options.database 插件库句柄
 * @param {number} options.batch 每批张数
 * @param {number} options.concurrency 并发数
 * @param {number} options.maxCards 最多补多少张（0 = 不限）
 * @param {function} options.onProgress 每批回调 ({ total, done, repaired, failed, remaining })
 * @param {function} options.shouldStop 返回 true 时在下一批之前退出
 */
async function enrichAll({
  database,
  batch = DEFAULT_BATCH,
  concurrency = DEFAULT_CONCURRENCY,
  maxCards = 0,
  deep = false,
  onProgress = null,
  shouldStop = null,
} = {}) {
  if (!database) return { ok: false, code: 'E-SCHEMA-003', message: '缺少数据库句柄' };

  let found;
  try {
    found = findPending(database, Number.MAX_SAFE_INTEGER, { deep });
  } catch (error) {
    return { ok: false, code: 'E-SCHEMA-003', message: `读取词条失败：${error.message || error}` };
  }

  const snapshot = maxCards > 0 ? found.pending.slice(0, maxCards) : found.pending;
  const total = snapshot.length;
  const startedAt = Date.now();
  if (!total) {
    return { ok: true, total: 0, done: 0, repaired: 0, failed: 0, remaining: 0, stopped: false, elapsedMs: 0, items: [] };
  }

  const step = Math.max(1, Math.min(Number(batch) || DEFAULT_BATCH, total));
  let done = 0;
  let repaired = 0;
  let failed = 0;
  let stopped = false;
  const items = [];

  for (let at = 0; at < snapshot.length; at += step) {
    if (typeof shouldStop === 'function' && shouldStop()) { stopped = true; break; }
    const chunk = snapshot.slice(at, at + step);
    const out = await applyBatch(database, chunk, concurrency);
    repaired += out.repaired;
    failed += chunk.length - out.repaired;
    items.push(...out.items);
    done += chunk.length;
    if (typeof onProgress === 'function') {
      // 进度回调是 UI 层的，抛错不能把整轮补全带崩
      try {
        onProgress({ total, done, repaired, failed, remaining: Math.max(0, total - done) });
      } catch { /* 忽略 */ }
    }
  }

  const after = findPending(database, 1);
  return {
    ok: true,
    total,
    done,
    repaired,
    failed,
    remaining: after.total,
    stopped,
    elapsedMs: Date.now() - startedAt,
    items,
  };
}

module.exports = {
  looksLikeSentence,
  needsExample,
  needsHint,
  needsPron,
  needsSentenceZh,
  issuesOf,
  sameSentence,
  pickUsableExample,
  describeFailure,
  mentions,
  findPending,
  applyBatch,
  enrichCards,
  enrichOne,
  enrichAll,
  DEFAULT_BATCH,
};

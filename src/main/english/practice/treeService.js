'use strict';
/**
 * 关系树服务（T-M3-03/08）：进程内 5 分钟缓存；候选按词族/标签/同词库收敛，不再因词库大就退化。
 * 不参与判分。
 *
 * 0.7.9 修复的空白问题：
 * 1) 旧实现在词库 > 1000 卡时降级为「同 tag 候选」，而 `tag = ''` 几乎匹配不到任何卡，
 *    于是绝大多数卡片点开记忆树都是空的 —— 现在改成按「同词库 + 同标签 + 词族前缀」三路取候选，
 *    与词库大小无关。
 * 2) 根卡片查询要求 `extraction_status = 'ready'`，而历史导入的卡大量是 review / 空值，
 *    直接被判成「卡片不存在」。现在只按 deleted_at 判。
 * 3) 三枝全空时给 AI 补充入口（enrich），补充结果落成「拓展词」卡片，标记后进同一词库。
 */

const crypto = require('crypto');
const { buildRelations } = require('./relation.js');
const entryStore = require('./entryStore.js');
const { cleanText, stripGloss } = require('../phrase/clean.js');
const { normalizeVariant, jaccard } = require('../phrase/variants.js');
const { pickHeadword } = require('./morphemes.js');
const lexicon = require('./lexicon.js');
const { relateWords, longestCommonPrefix, spellingScore, isSpellingSimilar, isSingleWord, familyScore, inflectionOf } = require('./wordFamily.js');
const { TREE_CACHE_TTL_MS } = require('../phrase/constants.js');

const ctx = { getDb: null, aiStatus: null, aiComplete: null };
const cache = new Map();
// 统一「全库卡片快照」：一次全表扫描同时产出①词→卡索引 ②单词拼写表 ③多词短语表，
// 避免为每一类索引各做一次 19000 行全表扫描（每次约 50–130ms）。快照按较长 TTL 缓存，
// 只有卡片数据真正变动（导入 / 拓展入库 / 转正）时才失效重建。
let snapshotCache = null;
const SNAPSHOT_TTL_MS = 30 * 60 * 1000;
// 形态派生同根词缓存（headKey -> { at, list }），避免每次建树都全词表扫描
let morphKinCache = new Map();
// 内置词典「未建卡单词语」静态缓存：词典文件在进程内不变，解析/清洗一次即可复用
let dictVocabCache = null;
// 拼写相似召回 per-head 缓存（headKey -> { at, list }）
let spellingNeighborCache = new Map();

const CANDIDATE_COLUMNS = `id, deck_id, focus_en, tag, answer_en, accepted_answers, recommendations_json,
  hint_zh, hint_note, state, focus_blocks, is_extension, ext_kind, ext_parent_key, ext_source`;

const DECK_LIMIT = 300;
const TAG_LIMIT = 200;
const FAMILY_LIMIT = 200;
const EXT_LIMIT = 40;

// 同根词最多补 4 个、易混词最多补 3 个：同根词如果参考「所有英文」会无限膨胀，
// 收词上限是刻意的（详见 CHANGELOG 说明）
const ENRICH_KIN_MAX = 4;
const ENRICH_CONFUSABLE_MAX = 3;
const AI_TIMEOUT_MS = 20000;

const ENRICH_PROMPT = `你是英语词汇拓展助手。给定一个词条（单词或词组）与中文释义，补两类内容。
1. sameRoot：与原词同一个词族的单词（词根相同、词性或派生不同），例如 sustain → sustainable / sustained / sustainability。
2. confusable：学习者真的容易用混的词，每条必须属于下面三种关系之一，并在 why 里注明：
   - 形近：拼写或发音接近，容易看错写错（adopt / adapt、principle / principal）
   - 近义：意思相近但用法有差别，属于常考辨析（affect / effect、raise / rise）
   - 用法：搭配或语法上最容易搞混（economic / economical、historic / historical）
   不要凑数：与原词没有真实混淆关系的词一律不给；与原词完全可以互换的同义替换也不给（那属于「可替换表达」）。
只输出 JSON，不要解释、不要代码块：{"sameRoot":[{"en":"单词","zh":"中文"}],"confusable":[{"en":"单词或固定搭配","zh":"中文","why":"形近|近义|用法","tip":"一句话说清两者区别或怎么区分"}]}
要求：en 必须是单个单词或固定搭配，不是例句；zh 不超过 20 字；tip 不超过 40 字且必须具体到这对词的差别；不得输出原词本身；不确定就少给。`;

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function db() {
  if (!ctx.getDb) throw new Error('关系树服务尚未初始化');
  return ctx.getDb();
}

/**
 * 构建全库卡片快照：单次全表扫描同时生成
 *  - cardsIndex: normalizeVariant -> { id, state, isExtension }（词/短语都收，供节点绑定真实卡片）
 *  - spelling:   单词卡 + 内置词表未建卡词，供拼写相似 / 形态派生召回
 *  - phrases:    多词卡，供短语相似召回
 * 只读、进程内缓存；把原来「三次全表扫描」压成「一次」。
 */
function buildSnapshot() {
  const cardsIndex = new Map();
  const spelling = [];
  const phrases = [];
  let rows = [];
  try {
    rows = db().prepare(`
      SELECT id, focus_en, hint_zh, state, is_extension FROM translation_cards
      WHERE deleted_at IS NULL AND COALESCE(focus_en, '') <> ''
    `).all();
  } catch { rows = []; }
  for (const row of rows) {
    const text = String(row.focus_en || '').trim();
    const norm = normalizeVariant(text);
    if (!norm) continue;
    if (!cardsIndex.has(norm)) {
      cardsIndex.set(norm, { id: row.id, state: Number(row.state) || 0, isExtension: Number(row.is_extension) || 0 });
    }
    const entry = { text, gloss: stripGloss(row.hint_zh), cardId: row.id, state: Number(row.state) || 0, norm };
    if (isSingleWord(text)) spelling.push(entry);
    else phrases.push(entry);
  }
  // 併入离线词表：内置词典里尚未建卡的单词语也能参与「拼写相似」召回（以 derived 展示）。
  const vocab = getDictVocabEntries();
  if (vocab.length) {
    const seen = new Set(spelling.map((item) => item.norm));
    for (const entry of vocab) {
      if (seen.has(entry.norm)) continue;
      seen.add(entry.norm);
      spelling.push({ text: entry.text, gloss: entry.gloss, cardId: '', state: 0, norm: entry.norm });
    }
  }
  // 按「首二字 / 尾二字」分桶：拼写相似与同族判定都要求两词共享足够的前缀或后缀
  // （isSpellingSimilar 需 prefix+suffix≥3；relateWords 的 kin/confusable 前缀≥3），
  // 故「首二字相同或尾二字相同」是它们命中集合的超集。分桶后每次只需比较几百个候选，
  // 而不是全表 47000 个，从根本上消除每次建树的全量相似度扫描。
  const byPrefix2 = new Map();
  const bySuffix2 = new Map();
  for (const item of spelling) {
    const n = item.norm;
    if (n.length < 2) continue;
    const p = n.slice(0, 2);
    const s = n.slice(-2);
    let arrP = byPrefix2.get(p);
    if (!arrP) { arrP = []; byPrefix2.set(p, arrP); }
    arrP.push(item);
    let arrS = bySuffix2.get(s);
    if (!arrS) { arrS = []; bySuffix2.set(s, arrS); }
    arrS.push(item);
  }
  return { cardsIndex, spelling, phrases, byPrefix2, bySuffix2, at: Date.now() };
}

/** 内置词典未建卡单词语（静态、进程内只构建一次）。 */
function getDictVocabEntries() {
  if (dictVocabCache) return dictVocabCache;
  const out = [];
  try {
    const dict = require('../paper/dict.js');
    if (dict.load()) {
      for (const [word, item] of Object.entries(dict.rawWords())) {
        const text = String(word || '').trim();
        if (!isSingleWord(text)) continue;
        const norm = normalizeVariant(text);
        if (!norm) continue;
        out.push({ text, gloss: stripGloss(item?.t || '').slice(0, 60), norm });
      }
    }
  } catch { /* 词表缺失时只用卡片 */ }
  dictVocabCache = out;
  return out;
}

function getSnapshot() {
  if (snapshotCache && Date.now() - snapshotCache.at < SNAPSHOT_TTL_MS) return snapshotCache;
  snapshotCache = buildSnapshot();
  return snapshotCache;
}

/** 全库词 -> { id, state, isExtension } 索引（来自统一快照）。 */
function getCardsIndex() { return getSnapshot().cardsIndex; }

/** 全库单词拼写索引（真实卡片 + 内置词表），供拼写相似 / 形态派生召回。 */
function getSpellingIndex() { return getSnapshot().spelling; }

/** 与某词「可能形近/同族」的候选（首二字或尾二字相同的超集），避免全表比对。 */
function spellingCandidatesOf(headKey) {
  const snap = getSnapshot();
  const out = [];
  const seen = new Set();
  const collect = (arr) => {
    if (!arr) return;
    for (const it of arr) { if (seen.has(it)) continue; seen.add(it); out.push(it); }
  };
  collect(snap.byPrefix2.get(headKey.slice(0, 2)));
  collect(snap.bySuffix2.get(headKey.slice(-2)));
  return out;
}

/** 给定中心词，从全库索引按 LCS 拼写相似度召回候选（已排序、去同词、去同族）。 */
function getSpellingNeighbors(text, limit = 120) {
  const headword = pickHeadword(String(text || ''));
  if (!isSingleWord(headword) || headword.length < 3) return [];
  const headKey = normalizeVariant(headword);
  const cached = spellingNeighborCache.get(headKey);
  if (cached && Date.now() - cached.at < TREE_CACHE_TTL_MS) return cached.list;
  const hits = [];
  for (const item of spellingCandidatesOf(headKey)) {
    if (!item.norm || item.norm === headKey) continue;
    if (!isSpellingSimilar(headword, item.text)) continue;
    if (relateWords(headword, item.text) === 'kin') continue;
    hits.push({ text: item.text, gloss: item.gloss, cardId: item.cardId, state: item.state, score: spellingScore(headword, item.text) });
  }
  hits.sort((a, b) => (b.score - a.score) || a.text.localeCompare(b.text));
  const list = hits.slice(0, limit);
  spellingNeighborCache.set(headKey, { at: Date.now(), list });
  return list;
}

/**
 * 运行时「形态派生同根词」召回：用全库词表（卡片 + 内置词典）按 relateWords 判同族，
 * 补上离线词网 kin 表遗漏的派生词（如 abolish → abolition / abolitionist）。
 * 变形词（-s/-ed/-ing 等）不算同根词，交给「词形变化」。结果按 head 缓存。
 */
function getMorphKinNeighbors(text, limit = 16) {
  const headword = pickHeadword(String(text || ''));
  if (!isSingleWord(headword) || headword.length < 3) return [];
  const headKey = normalizeVariant(headword);
  const cached = morphKinCache.get(headKey);
  if (cached && Date.now() - cached.at < TREE_CACHE_TTL_MS) return cached.list;
  const hits = [];
  for (const item of (getSnapshot().byPrefix2.get(headKey.slice(0, 2)) || [])) {
    if (!item.norm || item.norm === headKey) continue;
    if (relateWords(headword, item.text) !== 'kin') continue;
    if (inflectionOf(headword, item.text)) continue; // 变形交给「词形变化」，不进同根词
    hits.push({
      text: item.text,
      gloss: item.gloss || '',
      familyScore: familyScore(headword, item.text),
      cardId: item.cardId || '',
      state: Number(item.state) || 0,
    });
  }
  hits.sort((a, b) => (b.familyScore - a.familyScore) || a.text.localeCompare(b.text));
  const list = hits.slice(0, limit);
  morphKinCache.set(headKey, { at: Date.now(), list });
  return list;
}

/** 词组 -> token 集合（小写、切非字母数字）。 */
function phraseTokens(text) {
  return normalizeVariant(text).split(/[^a-z0-9']+/).filter(Boolean);
}

/** 全库多词卡索引（短语相似召回用，来自统一快照）。 */
function getPhraseIndex() { return getSnapshot().phrases; }

/**
 * 给定中心词组，从全库多词卡里召回「结构相近」的短语，补「易混」分支。
 * 判据：token 的 jaccard ≥ 0.5；或短语较长(≥3 词)且只差一个词（框架相同）。
 * 两词短搭配只共用一个介词（depend on / insist on）不算，避免噪声。
 */
function getSimilarPhrases(text, limit = 40) {
  const centerTokens = phraseTokens(text);
  if (centerTokens.length < 2) return [];
  const a = new Set(centerTokens);
  const centerNorm = normalizeVariant(text);
  const hits = [];
  for (const item of getPhraseIndex()) {
    if (!item.norm || item.norm === centerNorm) continue;
    const b = new Set(phraseTokens(item.text));
    let inter = 0;
    a.forEach((word) => { if (b.has(word)) inter += 1; });
    const sim = jaccard(text, item.text);
    const frame = a.size >= 3 && a.size === b.size && inter >= a.size - 1;
    if (sim < 0.5 && !frame) continue;
    hits.push({ text: item.text, gloss: item.gloss, cardId: item.cardId, state: item.state, score: Math.max(sim, frame ? 0.66 : sim) });
  }
  hits.sort((left, right) => (right.score - left.score) || left.text.localeCompare(right.text));
  return hits.slice(0, limit);
}

function focusKeyOf(text) {
  return normalizeVariant(text).slice(0, 120);
}

function mapCard(row) {
  return {
    cardId: row.id,
    deckId: row.deck_id,
    focusEn: row.focus_en || '',
    tag: row.tag || '',
    acceptedAnswers: (() => {
      try {
        const parsed = JSON.parse(row.accepted_answers || '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    })(),
    recommendations: (() => {
      try {
        const parsed = JSON.parse(row.recommendations_json || '[]');
        return Array.isArray(parsed) ? parsed : [];
      } catch { return []; }
    })(),
    exampleEn: cleanText(row.answer_en),
    hintZh: stripGloss(row.hint_zh),
    hintNote: cleanText(row.hint_note),
    state: Number(row.state) || 0,
    blocks: row.focus_blocks || '[]',
    isExtension: Number(row.is_extension) || 0,
    extKind: row.ext_kind || '',
    extParentKey: row.ext_parent_key || '',
    extSource: row.ext_source || '',
  };
}

function cardRow(cardId) {
  return db().prepare(`
    SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
    WHERE id = ? AND deleted_at IS NULL
  `).get(String(cardId || ''));
}

/**
 * 候选卡片：同词库 / 同标签 / 词族前缀 / 该卡的拓展词。
 * 每一路都有上限，总候选固定在一个数量级，词库再大也不会把整库拉进来。
 */
function loadCandidates(root) {
  const headword = pickHeadword(root.focusEn || '');
  const prefix = headword.slice(0, 4);
  const seen = new Map();
  let truncated = false;

  const push = (rows, limit) => {
    if (Array.isArray(rows) && rows.length >= limit) truncated = true;
    for (const row of rows || []) {
      if (!row || !row.id || seen.has(row.id)) continue;
      seen.set(row.id, mapCard(row));
    }
  };

  const base = "id <> ? AND deleted_at IS NULL AND COALESCE(focus_en, '') <> ''";

  if (root.deckId) {
    push(db().prepare(`
      SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
      WHERE ${base} AND deck_id = ?
      ORDER BY state DESC, id LIMIT ?
    `).all(root.cardId, root.deckId, DECK_LIMIT), DECK_LIMIT);
  }

  if (root.tag) {
    push(db().prepare(`
      SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
      WHERE ${base} AND tag = ?
      ORDER BY state DESC, id LIMIT ?
    `).all(root.cardId, root.tag, TAG_LIMIT), TAG_LIMIT);
  }

  if (prefix.length >= 3) {
    // 以前用 lower(focus_en) LIKE 'prefix%' 会触发 19000 行全表扫描（约 70–80ms）；
    // 改为在已建好的统一快照里按前缀过滤出 id，再按 id 精确取行，避免重复全表扫描。
    const snap = getSnapshot();
    const pre = prefix.toLowerCase();
    const seenIds = new Set();
    const cand = [];
    const collect = (list) => {
      for (const item of list) {
        if (!item.cardId || item.cardId === root.cardId || seenIds.has(item.cardId)) continue;
        if (!item.text.toLowerCase().startsWith(pre)) continue;
        seenIds.add(item.cardId);
        cand.push({ id: item.cardId, state: item.state });
      }
    };
    collect(snap.spelling);
    collect(snap.phrases);
    cand.sort((a, b) => (b.state - a.state) || String(a.id).localeCompare(String(b.id)));
    const ids = cand.slice(0, FAMILY_LIMIT).map((entry) => entry.id);
    if (ids.length) {
      const placeholders = ids.map(() => '?').join(',');
      push(db().prepare(`
        SELECT ${CANDIDATE_COLUMNS} FROM translation_cards WHERE id IN (${placeholders})
      `).all(...ids), FAMILY_LIMIT);
    }
  }

  const parentKey = focusKeyOf(root.focusEn);
  if (parentKey) {
    push(db().prepare(`
      SELECT ${CANDIDATE_COLUMNS} FROM translation_cards
      WHERE id <> ? AND deleted_at IS NULL AND COALESCE(is_extension, 0) = 1 AND ext_parent_key = ?
      ORDER BY id LIMIT ?
    `).all(root.cardId, parentKey, EXT_LIMIT), EXT_LIMIT);
  }

  return { cards: [...seen.values()], truncated };
}

/** 一次「直接入库」最多落多少张拓展词卡，避免首次打开某个词就把词库灌爆 */
const DERIVED_INSERT_CAP = 48;

/**
 * 直接入库：把记忆树里「待核验（无卡片、非拓展）」的派生关联词落成拓展词卡。
 * - 只取树上已展示的单词项；已存在同词卡片（全库索引命中）或已插入过的跳过；
 * - 按分类写入 ext_kind（kin / variant / confusable / phrase），ext_source = 'lexicon'；
 * - 默认 is_extension=1 不进复习队列，仍算「已入库」，可在记忆树里手动「加入学习」。
 * @returns {number} 新插入条数（>0 时调用方需 clearCache 后重建记忆树）
 */
function persistDerivedExtensions(root, tree) {
  if (!tree || !tree.ok) return [];
  const index = getCardsIndex();
  const rootKey = focusKeyOf(root.focusEn);
  const picked = [];
  const seen = new Set();
  const VALID_KINDS = { kin: 'kin', variant: 'variant', confusable: 'confusable', phrase: 'phrase' };
  for (const branch of tree.branches || []) {
    const kind = VALID_KINDS[branch.type];
    if (!kind) continue;
    for (const item of branch.items || []) {
      if (item?.cardId || item?.isExtension) continue; // 已有卡片 / 已是拓展：无需重复入库
      const text = String(item?.text || '').trim();
      if (!text || !isSingleWord(text)) continue; // 派生项一律按单词入库
      const key = normalizeVariant(text);
      if (!key || key === rootKey || seen.has(key) || index.has(key)) continue;
      seen.add(key);
      // 释义兜底：扩展项若树上没带中文，用本地词典补一个真实释义；补不到就不入库，
      // 避免产生「空释义 / 待补充」的脏卡（这类卡点开记忆树也看不到中文）。
      let gloss = stripGloss(item.gloss || '');
      if (!gloss) {
        try {
          const g = require('../paper/dict.js').translate(text);
          gloss = stripGloss(g?.translation || '');
        } catch { gloss = ''; }
      }
      if (!gloss) continue;
      picked.push({ en: text, zh: gloss, tip: item.note || '', kind });
      if (picked.length >= DERIVED_INSERT_CAP) break;
    }
    if (picked.length >= DERIVED_INSERT_CAP) break;
  }
  if (!picked.length) return [];
  const collected = [];
  for (const kind of ['kin', 'variant', 'confusable', 'phrase']) {
    const group = picked.filter((entry) => entry.kind === kind);
    if (group.length) insertExtensions(root, group, kind, 'lexicon', collected);
  }
  return collected;
}

/**
 * 把刚「直接入库」的拓展词回填到当前记忆树：绑定真实 cardId / 标记为拓展词，
 * 状态随之从「待核验」变为「已入库」，无需整棵树重建。
 */
function bindInsertedToTree(tree, entries) {
  if (!entries.length) return;
  const byKey = new Map(entries.map((entry) => [normalizeVariant(entry.en), entry.id]));
  for (const branch of tree.branches || []) {
    for (const item of branch.items || []) {
      if (item.cardId) continue;
      const id = byKey.get(normalizeVariant(item.text));
      if (!id) continue;
      item.cardId = id;
      item.isExtension = true;
      item.verifyStatus = 'pending';
    }
  }
}

/** 把刚入库的拓展词并入统一快照，避免下次建树时再整库重扫才发现它们。 */
function patchSnapshot(entries) {
  if (!entries.length || !snapshotCache) return;
  const snap = snapshotCache;
  const existing = new Set(snap.spelling.map((item) => item.norm));
  for (const entry of entries) {
    const text = String(entry.en || '').trim();
    const norm = normalizeVariant(text);
    if (!norm) continue;
    if (!snap.cardsIndex.has(norm)) snap.cardsIndex.set(norm, { id: entry.id, state: 0, isExtension: 1 });
    if (isSingleWord(text) && !existing.has(norm)) {
      existing.add(norm);
      snap.spelling.push({ text, gloss: '', cardId: entry.id, state: 0, norm });
    }
  }
}

/** 建一次记忆树（候选 + 拼写召回 + 离线词网），供 getRelations 复用（含直接入库后的重建）。 */
function buildTreeFor(root) {
  const { cards, truncated } = loadCandidates(root);
  const spellingCandidates = getSpellingNeighbors(root.focusEn);
  const head = pickHeadword(root.focusEn || '');
  const lex = lexicon.neighborsOf(head);
  // 合并「离线词网 kin」与「运行时形态派生 kin」，去重后交给 buildRelations
  const morphKin = getMorphKinNeighbors(root.focusEn);
  const kinKeys = new Set((lex?.kin || []).map((item) => normalizeVariant(item.text)));
  const mergedKin = [...(lex?.kin || [])];
  for (const item of morphKin) {
    const key = normalizeVariant(item.text);
    if (kinKeys.has(key)) continue;
    kinKeys.add(key);
    mergedKin.push({ text: item.text, gloss: item.gloss });
  }
  const hasVariant = Boolean(lex && Array.isArray(lex.variant) && lex.variant.length);
  const lexiconCandidates = (mergedKin.length || hasVariant)
    ? { kin: mergedKin, variant: (lex && lex.variant) || [] }
    : null;
  const tree = buildRelations({ root, cards, cardIndex: getCardsIndex(), spellingCandidates, lexiconCandidates });
  return { tree, degraded: truncated };
}

function getRelations({ cardId, preview = false } = {}) {
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-TREE-001' };

  // 预览模式：给「观看单词卡片」轻量取同根词/易混词用。
  // 只建树、不落拓展词、不同步义项、不写主缓存——避免用户在卡片间翻阅时
  // 悄悄往词库里灌一堆拓展词；主缓存也保持干净（首次真正打开记忆树时才落库）。
  if (preview) {
    const prow = cardRow(id);
    if (!prow || !prow.focus_en) return { ok: false, code: 'E-TREE-001' };
    const proot = mapCard(prow);
    const { tree, degraded } = buildTreeFor(proot);
    return { ok: true, preview: true, tree, degraded };
  }

  const cached = cache.get(id);
  if (cached && Date.now() - cached.at < TREE_CACHE_TTL_MS) {
    return { ok: true, cached: true, tree: cached.tree, degraded: cached.degraded };
  }

  const row = cardRow(id);
  if (!row || !row.focus_en) return { ok: false, code: 'E-TREE-001' };

  const root = mapCard(row);
  let { tree, degraded } = buildTreeFor(root);

  // 直接入库：把「待核验」的派生关联词落成拓展词卡；有新插入则清缓存重建一次，
  // 让这些词绑定到真实 cardId、状态由「待核验」变为「已入库」。
  // 直接入库：把「待核验」的派生关联词落成拓展词卡。有新插入时，直接把新卡片 id 回填到当前树
  // 并并入快照，不再「clearCache + 整棵重建」——省掉一次全库扫描与一次建树。
  let insertedEntries = [];
  try { insertedEntries = persistDerivedExtensions(root, tree); } catch { insertedEntries = []; }
  if (insertedEntries.length) {
    bindInsertedToTree(tree, insertedEntries);
    patchSnapshot(insertedEntries);
  }

  // C 阶段：把义项与关联项逐项溯源落库；失败不影响建树（记忆树永远可看）。
  if (tree && tree.ok) {
    try {
      entryStore.ensureEntrySchema(db());
      const { senses } = entryStore.syncTree(db(), { rootCardId: root.cardId, branches: tree.branches });
      tree.root.senses = senses;
    } catch { /* 落库失败不阻断建树 */ }
  }
  cache.set(id, { at: Date.now(), tree, degraded });
  return { ok: true, tree, degraded };
}

function clearCache() {
  cache.clear();
  // 卡片数据可能已变动（导入 / 拓展入库 / 转正）：统一快照与形态缓存一并失效，下次按需重建。
  snapshotCache = null;
  morphKinCache.clear();
  spellingNeighborCache.clear();
}

function extractJson(text) {
  const raw = String(text || '').replace(/```json/gi, '```').replace(/```/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  }
  return null;
}

function safeWord(value, max = 60) {
  return String(value == null ? '' : value)
    .replace(/<[^>]*>/g, '')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/**
 * 校验 AI 给的拓展词：用本地词族判定当裁判，AI 自相矛盾就丢掉。
 * 同根词被判成形近易混、易混词被判成同族，都说明这条不靠谱。
 */
function validateEnrich(raw, root) {
  const headword = pickHeadword(root.focusEn || '');
  const focusKey = focusKeyOf(root.focusEn);
  const existing = new Set();
  try {
    const rows = db().prepare('SELECT focus_en FROM translation_cards WHERE deleted_at IS NULL').all();
    for (const row of rows) existing.add(focusKeyOf(row.focus_en));
  } catch { /* 查不到就不去重 */ }

  const build = (list, kind, max) => {
    const out = [];
    const seen = new Set();
    for (const item of Array.isArray(list) ? list : []) {
      const en = safeWord(typeof item === 'string' ? item : item?.en);
      const zh = safeWord(typeof item === 'string' ? '' : item?.zh, 40);
      // 易混词必须给出「怎么区分」的一句话：没有区分提示又拼写不相似的，就是凑数，直接丢
      const tip = safeWord(typeof item === 'string' ? '' : (item?.tip || item?.note || ''), 60);
      if (!en || !/[A-Za-z]/.test(en)) continue;
      if (en.split(/\s+/).length > 4) continue;
      const key = focusKeyOf(en);
      if (!key || key === focusKey || seen.has(key) || existing.has(key)) continue;
      const relation = relateWords(headword, en);
      if (kind === 'kin') {
        // 同根词是「拼写/构词」关系，AI 说同族但本地判不出来时，至少要共享 3 个字母的词头；
        // 否则 maintain 这种近义词会被当成 sustain 的同根词，正是「同根词乱写」的老问题
        if (relation === 'confusable') continue;
        if (relation !== 'kin' && longestCommonPrefix(headword, en) < 3) continue;
      }
      if (kind === 'confusable') {
        if (relation === 'kin') continue;
        // 本地判不出形近（近义/用法类）时，必须有具体的区分提示才算真易混
        if (relation !== 'confusable' && !tip) continue;
      }
      seen.add(key);
      out.push({ en, zh, tip });
      if (out.length >= max) break;
    }
    return out;
  };

  return {
    sameRoot: build(raw?.sameRoot || raw?.kin || raw?.same_root, 'kin', ENRICH_KIN_MAX),
    confusable: build(raw?.confusable || raw?.confusables, 'confusable', ENRICH_CONFUSABLE_MAX),
  };
}

function makeId() {
  return `ext_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * 把拓展词写进同一词库。
 * - is_extension = 1：默认不进复习队列，只在词库/记忆树里出现
 * - ext_parent_key：挂在哪个词条下，记忆树据此归位
 * - origin = 'ai_ext'：便于在词库里筛出来批量清理
 */
function insertExtensions(root, items, kind, extSource = 'ai', collect = null) {
  if (!items.length) return 0;
  const target = db();
  const now = new Date().toISOString();
  const focusKey = focusKeyOf(root.focusEn);
  const stmt = target.prepare(`
    INSERT OR IGNORE INTO translation_cards
      (id, deck_id, subject, source_no, prompt_zh, answer_en, tag, state, due_at,
       created_at, updated_at, primary_category, categories, origin,
       focus_en, focus_key, hint_zh, hint_note, focus_type, card_kind, lemma, sense_key,
       extraction_status, legacy, is_extension, ext_kind, ext_parent_key, ext_source)
    VALUES
      (?, ?, ?, NULL, ?, ?, ?, 0, ?,
       ?, ?, ?, ?, 'ai_ext',
       ?, ?, ?, ?, 'word', 'word', ?, 'default',
       'ready', 0, 1, ?, ?, ?)
  `);
  let inserted = 0;
  target.transaction(() => {
    for (const item of items) {
      const zh = item.zh || '';
      const id = makeId();
      const result = stmt.run(
        id, root.deckId || '', '英语', zh || item.en, item.en, root.tag || '', now,
        now, now, 'new', JSON.stringify(['new']),
        item.en, focusKey, zh, item.tip || (zh ? '' : '待补充释义'),
        item.en.toLowerCase(), kind, focusKey, extSource,
      );
      if (result && result.changes) {
        inserted += 1;
        if (Array.isArray(collect)) collect.push({ en: item.en, id });
      }
    }
  })();
  return inserted;
}

/**
 * AI 补充同根词 / 易混词。
 * @returns {{ok:boolean, inserted?:number, kin?:number, confusable?:number, reason?:string, tree?:object}}
 */
async function enrich({ cardId, force = false } = {}) {
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-TREE-001' };

  const row = cardRow(id);
  if (!row || !row.focus_en) return { ok: false, code: 'E-TREE-001' };
  const root = mapCard(row);

  const status = (() => {
    try { return ctx.aiStatus?.() || { available: false }; } catch { return { available: false }; }
  })();
  if (!status.available) return { ok: true, inserted: 0, reason: 'no_key' };

  if (!force) {
    // 已经有拓展词的卡不重复生成，避免同一次点击把词库灌满
    const count = Number(db().prepare(`
      SELECT COUNT(*) AS n FROM translation_cards
      WHERE COALESCE(is_extension, 0) = 1 AND ext_parent_key = ? AND deleted_at IS NULL
    `).get(focusKeyOf(root.focusEn))?.n) || 0;
    if (count > 0) {
      clearCache();
      const fresh = getRelations({ cardId: id });
      return { ok: true, inserted: 0, reused: true, tree: fresh.tree };
    }
  }

  let content = '';
  try {
    const controller = typeof AbortSignal !== 'undefined' && AbortSignal.timeout
      ? AbortSignal.timeout(AI_TIMEOUT_MS)
      : null;
    content = String(await ctx.aiComplete?.({
      system: ENRICH_PROMPT,
      messages: [{ role: 'user', content: JSON.stringify({ focus: root.focusEn, hintZh: root.hintZh, tag: root.tag }) }],
      maxTokens: 700,
      signal: controller || undefined,
    }) || '');
  } catch (error) {
    return { ok: true, inserted: 0, reason: error?.name === 'TimeoutError' ? 'timeout' : 'ai_failed' };
  }

  const parsed = extractJson(content);
  if (!parsed) return { ok: true, inserted: 0, reason: 'invalid' };

  const items = validateEnrich(parsed, root);
  if (!items.sameRoot.length && !items.confusable.length) {
    return { ok: true, inserted: 0, reason: 'empty' };
  }

  const kin = insertExtensions(root, items.sameRoot, 'kin');
  const confusable = insertExtensions(root, items.confusable, 'confusable');
  clearCache();
  const fresh = getRelations({ cardId: id });
  return { ok: true, inserted: kin + confusable, kin, confusable, tree: fresh.tree };
}

/** 把拓展词转成正式卡片（进入复习队列） */
function promoteExtension({ cardId } = {}) {
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-CARD-NOT-FOUND' };
  const row = db().prepare('SELECT id FROM translation_cards WHERE id = ? AND deleted_at IS NULL').get(id);
  if (!row) return { ok: false, code: 'E-CARD-NOT-FOUND' };
  db().prepare('UPDATE translation_cards SET is_extension = 0, origin = ?, updated_at = ? WHERE id = ?')
    .run('user', new Date().toISOString(), id);
  clearCache();
  return { ok: true, cardId: id };
}

module.exports = { attach, getRelations, clearCache, enrich, promoteExtension, focusKeyOf, insertExtensions };

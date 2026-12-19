'use strict';
/**
 * 记忆树（T-M3-01/02/03）：根 = 考点词组；树干 = 词根词缀公式；
 * 四枝 = 同根词 / 可替换表达 / 短语搭配 / 易混词。
 *
 * 数据全部来自 translation_cards，纯函数；不落表，由服务层做 5 分钟进程内缓存。
 *
 * 判定口径（0.7.9 重构）：
 * - 同根词：同一词族（sustain / sustainable / sustainability），用 wordFamily.relateWords
 * - 可替换表达：词库里同义的其它说法（acceptedAnswers、推荐表达），与同根词分开成枝，
 *   否则「同根词」里混着近义表达、近义表达里混着同根词，两边都不准
 * - 短语搭配：含同一中心词的多词表达
 * - 易混词：拼写几乎一样但不是同族（principle / principal、adopt / adapt），
 *   或者 AI 补充时明确标为易混的拓展词
 */

const { jaccard, normalizeVariant } = require('../phrase/variants.js');
const { analyzePhrase, pickHeadword } = require('./morphemes.js');
const { rootOf } = require('./morphologyData.js');
const { relateWords, familyScore, guessPos, isSingleWord, longestCommonPrefix, spellingScore, isSpellingSimilar, inflectionOf } = require('./wordFamily.js');

const WORD_SPLIT = /[^a-z0-9']+/;
// 每枝上限：接入离线词网后，同族/近义/易混的可用候选明显变多，
// 上限从 8 提到 16，让记忆树真正「连得更多」，同时避免星图节点无限膨胀。
const BRANCH_LIMIT = 16;

function wordsOf(text) {
  return normalizeVariant(text).split(WORD_SPLIT).filter(Boolean);
}

/** 词性排序权重：形容词/副词/名次/动词/其它，供同根词按词性分组排序 */
function posRank(pos) {
  const s = String(pos || '').toLowerCase();
  if (s === 'a.' || s === 'adj.') return 0;
  if (s === 'ad.' || s === 'adv.') return 1;
  if (s === 'n.') return 2;
  if (s === 'v.' || s === 'vt.' || s === 'vi.') return 3;
  return 4;
}

function parseBlocks(value) {
  if (Array.isArray(value)) return value.map((item) => String(item)).filter(Boolean);
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map((item) => String(item)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** 推荐表达是 {en, zh} 列表（老数据可能是纯字符串） */
function parseRecommendations(value) {
  let list = [];
  if (Array.isArray(value)) list = value;
  else {
    try {
      const parsed = JSON.parse(value || '[]');
      list = Array.isArray(parsed) ? parsed : [];
    } catch {
      list = [];
    }
  }
  return list
    .map((item) => (typeof item === 'string'
      ? { en: String(item).trim(), zh: '' }
      : { en: String(item?.en || '').trim(), zh: String(item?.zh || '').trim() }))
    .filter((item) => item.en);
}

function normalizeCard(card = {}) {
  return {
    cardId: card.cardId || card.id || '',
    focusEn: String(card.focusEn || card.focus_en || '').trim(),
    tag: String(card.tag || '').trim(),
    deckId: card.deckId || card.deck_id || '',
    acceptedAnswers: Array.isArray(card.acceptedAnswers)
      ? card.acceptedAnswers
      : Array.isArray(card.accepted_answers) ? card.accepted_answers : [],
    recommendations: Array.isArray(card.recommendations)
      ? card.recommendations
      : parseRecommendations(card.recommendations_json),
    exampleEn: String(card.exampleEn || card.example_en || card.answer_en || '').trim(),
    hintZh: String(card.hintZh || card.hint_zh || '').trim(),
    hintNote: String(card.hintNote || card.hint_note || '').trim(),
    state: Number(card.state) || 0,
    blocks: parseBlocks(card.blocks || card.focus_blocks),
    isExtension: Boolean(Number(card.isExtension ?? card.is_extension ?? 0)),
    extKind: String(card.extKind || card.ext_kind || '').trim(),
    extParentKey: String(card.extParentKey || card.ext_parent_key || '').trim(),
    extSource: String(card.extSource || card.ext_source || '').trim(),
  };
}

/** 判断某卡片表达里是否出现某个整词 */
function containsWord(text, word) {
  const target = String(word || '').toLowerCase();
  if (!target) return false;
  return wordsOf(text).includes(target);
}

function buildFormula(subject) {
  const analysis = analyzePhrase(subject.focusEn);
  if (!analysis) return null;
  const parts = [];
  if (analysis.prefix) parts.push({ role: 'prefix', text: analysis.prefix.text, meaning: analysis.prefix.meaning });
  if (analysis.root) parts.push({ role: 'root', text: analysis.root.text, meaning: analysis.root.meaning });
  if (analysis.suffix) parts.push({ role: 'suffix', text: analysis.suffix.text, meaning: analysis.suffix.meaning });
  if (!parts.some((part) => part.role === 'root') && parts.length < 2) return null;
  return { parts, result: analysis.word };
}

/**
 * 同义替换 / 搭配（acceptedAnswers / 推荐表达）按形态与词族归位：
 * - 单词且与原词同族 → 「同根词」
 * - 单词的近义说法        → 「可替换表达」（= 同义词）
 * - 多词表达（固定搭配 / 词组）→ 「短语搭配」
 * 历史数据里 AI 把「release dopamine / dopamine levels」这类多词搭配塞进了推荐表达，
 * 这里读时纠正，不再让它们冒充「可替换表达」，也不改库。
 */
function splitVariants(subject, headword) {
  const kin = [];
  const variant = [];
  const collocations = [];
  const seen = new Set();

  const push = (text, gloss, source) => {
    const raw = String(text || '').trim();
    if (!raw) return;
    const key = normalizeVariant(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);

    // 多词表达一律归「短语搭配」，不参与词族判定，也不再混进「可替换表达」
    if (!isSingleWord(raw)) {
      collocations.push({
        text: raw,
        // 短语自身没有释义时，不要回退成「中心词」的释义（否则 become polarized / polar opposites
        // 会挂上 polar 的形容词释义，既不对又很长，列表看着像出错）
        gloss: gloss && gloss !== subject.hintZh ? gloss : '',
        cardId: subject.cardId,
        state: subject.state,
        source,
        kind: 'phrase',
        pos: guessPos(raw),
      });
      return;
    }

    const relation = relateWords(headword, raw);
    const item = {
      text: raw,
      gloss: gloss || subject.hintZh,
      cardId: subject.cardId,
      state: subject.state,
      source,
      pos: guessPos(raw),
    };
    if (relation === 'kin') kin.push({ ...item, kind: 'word', relation: 'kin' });
    else variant.push({ ...item, kind: 'variant', relation: 'synonym' });
  };

  for (const text of subject.acceptedAnswers) push(text, subject.hintZh, 'accepted');
  for (const item of subject.recommendations) push(item.en, item.zh, 'recommend');
  return { kin, variant, collocations };
}

/**
 * 词根：优先用标准词根（与牛津/剑桥构词法一致，见 morphologyData）；
 * 若该词没有收录标准词根、但它确实有同根词家族，则退回「这一族共享的词干」兜底，
 * 保证 polar / polarity / polarize 这类有明确词族的词也能展示词根；没有家族、也查不到词根就不显示。
 */
function deriveRootWord(headword, kinItems = []) {
  const dictRoot = rootOf(headword);
  if (dictRoot && dictRoot.text) return { text: dictRoot.text, gloss: dictRoot.meaning || '词根' };
  const words = [headword, ...kinItems.map((item) => item.text)]
    .filter(isSingleWord)
    .map((word) => String(word).toLowerCase().replace(/[^a-z]/g, ''))
    .filter(Boolean);
  if (words.length < 2) return null;
  const stem = words.slice(1).reduce((acc, word) => acc.slice(0, longestCommonPrefix(acc, word)), words[0]);
  if (stem.length < 4) return null;
  return { text: stem, gloss: '同根词共同词干' };
}

function buildRelations({ root, cards = [], cardIndex = null, spellingCandidates = null, lexiconCandidates = null, phraseCandidates = null } = {}) {
  const subject = normalizeCard(root);
  if (!subject.focusEn) return { ok: false, code: 'E-TREE-001', root: null, branches: [] };

  const subjectWords = wordsOf(subject.focusEn);
  const headword = pickHeadword(subject.focusEn);
  const subjectSingle = subjectWords.length <= 1;
  const phraseCenter = !subjectSingle; // 中心是词组：只连同义词(可替换表达) / 词组(短语搭配)
  const subjectKey = normalizeVariant(subject.focusEn);
  const others = (Array.isArray(cards) ? cards : [])
    .map(normalizeCard)
    .filter((card) => card.focusEn && card.cardId !== subject.cardId);

  // 真实卡片索引：acceptedAnswers / 推荐表达等「表达式」若恰好是词库里已存在的卡片
  // （如 polar 的可替换表达里写了 polarized，而 polarized 本身也是一张拓展卡），
  // 必须绑定到那张真实卡片的 id；否则会沿用「根卡自己的 id」，点上去等于当前词而无法跳转
  // ——这正是「polar 点 polarized 跳不过去、polarized 点 polar 却能回去」的根因。
  const cardByKey = new Map();
  for (const card of others) {
    const k = normalizeVariant(card.focusEn);
    if (k && !cardByKey.has(k)) cardByKey.set(k, card);
  }
  const bindRealCard = (item) => {
    const real = cardByKey.get(normalizeVariant(item.text));
    if (!real || !real.cardId || real.cardId === subject.cardId) return item;
    return {
      ...item,
      cardId: real.cardId,
      state: real.state,
      exampleEn: real.exampleEn || item.exampleEn,
      isExtension: item.isExtension || real.isExtension,
    };
  };

  const { kin: kinVariants, variant: synonyms, collocations } = splitVariants(subject, headword);
  const kinVariantsB = kinVariants.map(bindRealCard);
  const synonymsB = synonyms.map(bindRealCard);
  const collocationsB = collocations.map(bindRealCard);

  const kinCards = [];
  const phrases = [...collocationsB];
  const confusables = [];
  const claimed = new Set([...kinVariantsB, ...synonymsB, ...collocationsB].map((item) => normalizeVariant(item.text)));

  for (const card of others) {
    const key = normalizeVariant(card.focusEn);
    if (!key || key === subjectKey || claimed.has(key)) continue;
    const cardWords = wordsOf(card.focusEn);
    const cardSingle = cardWords.length <= 1;
    const cardHead = cardSingle ? card.focusEn : pickHeadword(card.focusEn);

    // AI / 直接入库补充的拓展词直接按它声明的类型归位（语义易混不一定拼写相近）
    if (card.isExtension && card.extParentKey && card.extParentKey === subjectKey && card.extKind) {
      // 来源标签：离线词网直接入库的词不要冒充「AI 补充」
      const src = card.extSource === 'lexicon'
        ? 'lexicon'
        : (card.extKind === 'confusable' ? 'ai_confusable' : 'ai_kin');
      const item = {
        text: card.focusEn, gloss: card.hintZh, note: card.hintNote,
        cardId: card.cardId, state: card.state,
        exampleEn: card.exampleEn, isExtension: true, pos: guessPos(card.focusEn), source: src,
      };
      if (card.extKind === 'confusable') confusables.push({ ...item, kind: 'confusable', score: 0.99 });
      else if (card.extKind === 'phrase') phrases.push({ ...item, kind: 'phrase' });
      else if (card.extKind === 'variant') synonymsB.push({ ...item, kind: 'variant', relation: 'synonym' });
      else kinCards.push({ ...item, kind: 'word', relation: 'kin', familyScore: 0.9 });
      claimed.add(key);
      continue;
    }

    if (cardSingle) {
      const relation = relateWords(headword, cardHead);
      // 词组为中心时不自动连「同根词」（如 turn down → turnip/turntable 这类噪声）
      if (!phraseCenter && relation === 'kin') {
        kinCards.push({
          text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
          exampleEn: card.exampleEn, kind: 'word', relation: 'kin', pos: guessPos(card.focusEn),
          familyScore: familyScore(headword, cardHead),
        });
        claimed.add(key);
      } else if (subjectSingle && (relation === 'confusable' || isSpellingSimilar(headword, cardHead))) {
        confusables.push({
          text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
          exampleEn: card.exampleEn, kind: 'confusable',
          score: Number(spellingScore(headword, cardHead).toFixed(4)),
        });
        claimed.add(key);
      }
      continue;
    }

    // 多词表达：含中心词或中心词的同族词 → 短语搭配
    const related = cardWords.some((word) => word === headword || relateWords(headword, word) === 'kin');
    if (related) {
      phrases.push({
        text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
        exampleEn: card.exampleEn, kind: 'phrase',
      });
      claimed.add(key);
      continue;
    }

    // 词组级易混：字面重合高但不是同义（the number of / the amount of 之外的近形结构）
    // 词组为中心时不再自动连「易混」，只保留同义词 / 词组。
    if (!phraseCenter && jaccard(card.focusEn, subject.focusEn) >= 0.5) {
      confusables.push({
        text: card.focusEn, gloss: card.hintZh, cardId: card.cardId, state: card.state,
        exampleEn: card.exampleEn, kind: 'confusable', score: 0.6,
      });
      claimed.add(key);
    }
  }

  // 全库拼写相似召回（对齐参考项目 spelling_similar 边）：候选集按 deck/tag/前缀各有限额，
  // 会漏掉词库里拼写接近的其它词；这里用全库索引按 LCS≥3/4 补召回「易混词」。
  if (subjectSingle && Array.isArray(spellingCandidates)) {
    for (const candidate of spellingCandidates) {
      const text = String(candidate?.text || candidate?.word || '').trim();
      const key = normalizeVariant(text);
      if (!key || key === subjectKey || claimed.has(key) || !isSingleWord(text)) continue;
      if (relateWords(headword, text) === 'kin') continue; // 同族交给「同根词」分支，不进易混
      if (!isSpellingSimilar(headword, text)) continue;
      confusables.push({
        text, gloss: candidate.gloss || '', cardId: candidate.cardId || '', state: Number(candidate.state) || 0,
        kind: 'confusable', score: Number(spellingScore(headword, text).toFixed(4)),
      });
      claimed.add(key);
    }
  }

  // 离线词网补稠（lexicon-index.json）：同族词 / 近义单词不再受「词库里恰好有这张卡」限制。
  // 词库里没有对应卡片的词以 derived 状态展示；若恰好是真实卡片，末尾 rebindKnown 会绑定 id。
  // 词组为中心时不走离线词网：它的可替换只保留卡片自带的同义/推荐表达，避免锚词通用近义的噪声。
  const lexiconVariants = [];
  if (lexiconCandidates && !phraseCenter) {
    if (!phraseCenter) {
      for (const candidate of Array.isArray(lexiconCandidates.kin) ? lexiconCandidates.kin : []) {
        const text = String(candidate?.text || '').trim();
        const key = normalizeVariant(text);
        if (!key || key === subjectKey || claimed.has(key) || !isSingleWord(text)) continue;
        kinCards.push({
        text, gloss: candidate.gloss || '', cardId: '', state: 0,
        kind: 'word', relation: 'kin', pos: guessPos(text),
        familyScore: familyScore(headword, text), source: 'lexicon',
      });
      claimed.add(key);
      }
    }
    for (const candidate of Array.isArray(lexiconCandidates.variant) ? lexiconCandidates.variant : []) {
      const text = String(candidate?.text || '').trim();
      const key = normalizeVariant(text);
      if (!key || key === subjectKey || claimed.has(key) || !isSingleWord(text)) continue;
      if (relateWords(headword, text) === 'kin') continue; // 同族词已归「同根词」
      lexiconVariants.push({
        text, gloss: candidate.gloss || '', cardId: '', state: 0,
        kind: 'variant', relation: 'synonym', pos: guessPos(text), source: 'lexicon',
      });
      claimed.add(key);
    }
  }

  kinCards.sort((left, right) => (right.familyScore - left.familyScore)
    || (right.state - left.state)
    || left.text.localeCompare(right.text));
  phrases.sort((left, right) => (right.state - left.state) || left.text.localeCompare(right.text));
  confusables.sort((left, right) => (right.score - left.score) || left.text.localeCompare(right.text));

  // 同根词里要剔除「规则词形变化」（复数/三单/过去式/现在分词等），单独收集到 inflections，
  // 只在单词栏展示，不再作为星图里的同根词节点。
  const kinAll = [...kinVariantsB, ...kinCards];
  const inflections = [];
  const inflectSeen = new Set();
  const kinMain = [];
  for (const item of kinAll) {
    const form = inflectionOf(headword, item.text);
    if (form) {
      const k = normalizeVariant(item.text);
      if (k && !inflectSeen.has(k)) {
        inflectSeen.add(k);
        inflections.push({ ...item, form, relation: 'inflection' });
      }
    } else {
      kinMain.push(item);
    }
  }
  inflections.sort((left, right) => left.text.localeCompare(right.text));
  // 同根词按词性分组排序（形容词→副词→名词→动词→其它），让笔记栏能按词性分小标题展示
  const kinSorted = [...kinMain].sort((a, b) => (posRank(a.pos) - posRank(b.pos))
    || ((b.familyScore || 0) - (a.familyScore || 0))
    || a.text.localeCompare(b.text));
  const kin = kinSorted.slice(0, BRANCH_LIMIT);
  const variant = [...synonymsB, ...lexiconVariants].slice(0, BRANCH_LIMIT);
  // 词组为中心：只连同义词(可替换表达) / 词组(短语搭配)，不再出同根词 / 易混。
  const kinFinal = phraseCenter ? [] : kin;
  const confusableFinal = phraseCenter ? [] : confusables.slice(0, BRANCH_LIMIT);
  // 词根只由「真同族词」决定；共享词根的远亲（familyScore = 0）不参与，避免把词根算歪
  const stemBasis = [...kinVariantsB, ...kinMain.filter((item) => Number(item.familyScore) > 0)];
  // 词根：优先标准词根；没有时用「实际展示的同根词」共同词干兜底（kinFinal 才是星图里真正连出来的同族词）
  const rootStemBasis = kinFinal.length ? kinFinal : stemBasis;
  const rootWord = phraseCenter ? null : deriveRootWord(headword, rootStemBasis);

  // 全库索引兜底：任何节点的文本只要是词库里的真实卡片（且不是当前词自己），
  // 就绑定到那张真实卡片的 id —— 即使它没进入候选集（候选有上限会被截断）。
  // 这样星图里凡是「真实存在的词」都一定可点击跳转，不会再出现某些词跳不过去的个例。
  const rebindKnown = (arr) => {
    if (!cardIndex || typeof cardIndex.get !== 'function') return arr;
    return arr.map((item) => {
      const key = normalizeVariant(item.text);
      const hit = key ? cardIndex.get(key) : null;
      if (!hit || !hit.id || hit.id === subject.cardId) return item;
      return {
        ...item,
        cardId: hit.id,
        state: hit.state,
        isExtension: Boolean(item.isExtension) || Boolean(hit.isExtension),
      };
    });
  };

  // C 阶段：给每个关联项补「核验状态 + 来源标签」，供记忆树节点/笔记栏逐项展示与落库。
  const SOURCE_LABELS = {
    accepted: '词库·可替换',
    recommend: '词库·推荐',
    card: '词库',
    ai_kin: 'AI 补充·同根',
    ai_confusable: 'AI 补充·易混',
    lexicon: '离线词网',
    phrase_similar: '短语相似',
    rule: '规则推导',
  };
  const decorateItem = (item) => {
    // 不再区分「待核验」：无真实卡片的派生词直接按「拓展入库」处理（标为拓展，verifyStatus 统一 built）
    const hasCard = Boolean(item.cardId);
    const verifyStatus = 'built';
    let source = item.source;
    if (!source) source = item.isExtension ? (item.kind === 'confusable' ? 'ai_confusable' : 'ai_kin') : (item.cardId ? 'card' : 'rule');
    return { ...item, isExtension: Boolean(item.isExtension) || !hasCard, verifyStatus, sourceLabel: SOURCE_LABELS[source] || '' };
  };

  return {
    ok: true,
    root: {
      text: subject.focusEn,
      tag: subject.tag,
      headword,
      pos: guessPos(headword),
      hintZh: subject.hintZh,
      exampleEn: subject.exampleEn,
      state: subject.state,
    },
    rootWord,
    formula: buildFormula(subject),
    blocks: subject.blocks,
    // 词形变化（复数/三单/过去式/现在分词）单独给单词栏展示，不进同根词分支
    inflections: rebindKnown(inflections).map(decorateItem),
    branches: [
      { type: 'kin', label: '同根词', items: rebindKnown(kinFinal).map(decorateItem) },
      { type: 'variant', label: '可替换表达', items: rebindKnown(variant).map(decorateItem) },
      { type: 'phrase', label: '短语搭配', items: rebindKnown(phrases.slice(0, BRANCH_LIMIT)).map(decorateItem) },
      { type: 'confusable', label: '易混词', items: rebindKnown(confusableFinal).map(decorateItem) },
    ],
    counts: {
      kin: kinFinal.length,
      variant: variant.length,
      phrase: Math.min(phrases.length, BRANCH_LIMIT),
      confusable: confusableFinal.length,
    },
  };
}

function emptyBranchHint(branches = []) {
  return (Array.isArray(branches) ? branches : [])
    .filter((branch) => !branch.items.length)
    .map((branch) => branch.type);
}

module.exports = { normalizeCard, buildRelations, emptyBranchHint, parseBlocks, containsWord };

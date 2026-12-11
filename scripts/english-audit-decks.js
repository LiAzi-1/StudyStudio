'use strict';
/**
 * 老词库体检：逐张检查「例句 / 例句中文 / 音标 / 推荐表达 / 记忆树信息（词块·标签·可替换表达）」。
 *
 * 用法：
 *   ELECTRON_RUN_AS_NODE=1 npx electron scripts/english-audit-decks.js            # 只体检
 *   ELECTRON_RUN_AS_NODE=1 npx electron scripts/english-audit-decks.js --fix      # 顺手修确定性问题
 *   ... --deck 词组 --deck 真题                                                    # 只查指定词库（名称包含）
 *
 * 确定性修复（不需要 AI）：词块重切、可替换表达/推荐表达清洗、例句中文去〔备注〕、分类重算。
 * 需要 AI 的问题（缺例句、例句不覆盖考点、例句中文对不上、缺音标）只报告，交给自检里的补全动作。
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const DB_PATH = 'D:/StudyStudio/plugins/english-learning/data/english-learning.db';

const args = process.argv.slice(2);
const fix = args.includes('--fix');
const deckFilters = [];
args.forEach((arg, index) => { if (arg === '--deck') deckFilters.push(String(args[index + 1] || '').trim()); });
const DEFAULT_FILTERS = ['翻译对应考点', '真题卷'];
const filters = deckFilters.length ? deckFilters : DEFAULT_FILTERS;

const { matchExample } = require(path.join(ROOT, 'src/main/english/practice/exampleMatch.js'));
const { segmentPattern, normalizePattern } = require(path.join(ROOT, 'src/main/english/phrase/segment.js'));
const { normalizeVariant } = require(path.join(ROOT, 'src/main/english/phrase/variants.js'));
const { looksLikeWrittenSentence } = require(path.join(ROOT, 'src/main/english/practice/quizFilters.js'));
const { mentionsWord } = require(path.join(ROOT, 'src/main/english/wordForms.js'));
const { parseRecommendations } = (() => {
  // translationReview 的 parseRecommendations 没导出，这里按同一口径实现
  return {
    parseRecommendations(value) {
      let list = [];
      try { const parsed = JSON.parse(value || '[]'); list = Array.isArray(parsed) ? parsed : []; } catch { list = []; }
      return list.map((item) => (typeof item === 'string'
        ? { en: item.trim(), zh: '' }
        : { en: String(item?.en || '').trim(), zh: String(item?.zh || '').trim() }))
        .filter((item) => item.en);
    },
  };
})();

const CJK_RE = /[\u4e00-\u9fa5]/;
const JUNK_RE = /熟词僻义|僻义|生义|引申义/;
const POS_ZH_RE = /^(?:[a-z]{1,4}\.|\[[^\]]+\])\s*[（(]?\s*[\u4e00-\u9fa5]/i;
const POS_HEAD_RE = /^\s*(?:[a-z]{1,5}\.|\[[^\]]+\])/i;
const VARIANT_NOTE_RE = /〔[^〕]*〕/g;

function parseBlocks(value) {
  try {
    const parsed = JSON.parse(value || '[]');
    return Array.isArray(parsed) ? parsed.map((item) => String(item)).filter(Boolean) : [];
  } catch { return []; }
}

function isJunkExpression(text) {
  const value = String(text || '').trim();
  if (!value) return true;
  if (!/^[A-Za-z]/.test(value)) return true;
  if (!/[A-Za-z]{2}/.test(value)) return true;
  if (JUNK_RE.test(value) || POS_ZH_RE.test(value)) return true;
  return false;
}

/** 词块拼起来是否等于焦点（占位符按 normalizePattern 归一后比） */
function blocksMismatch(card, blocks) {
  if (!blocks.length) return true;
  const joined = normalizeVariant(blocks.join(' '));
  const focus = normalizeVariant(normalizePattern(card.focus_en));
  if (!focus) return false;
  if (joined === focus) return false;
  // X / + / ... 这类占位卡：只要求固定词块都出现在焦点里
  return !blocks.every((block) => focus.includes(normalizeVariant(block)) || normalizeVariant(block).split(' ').every((word) => focus.includes(word)));
}

function auditCard(card) {
  const issues = [];
  const blocks = parseBlocks(card.focus_blocks);
  const answer = String(card.answer_en || '').trim();
  const prompt = String(card.prompt_zh || '').trim();
  const hint = String(card.hint_zh || '').trim();
  const focus = String(card.focus_en || '').trim();

  if (!focus) issues.push({ code: 'no_focus', level: 'error', text: '词条为空' });
  if (!hint) issues.push({ code: 'no_hint', level: 'error', text: '缺中文释义' });
  if (!String(card.tag || '').trim()) issues.push({ code: 'no_tag', level: 'warn', text: '缺标签（记忆树根节点无分类）' });

  // 例句
  if (!answer) issues.push({ code: 'no_example', level: 'error', text: '没有例句' });
  else if (normalizeVariant(answer) === normalizeVariant(focus)) issues.push({ code: 'example_is_focus', level: 'error', text: '例句就是词条本身' });
  else if (!looksLikeWrittenSentence(answer, focus)) issues.push({ code: 'example_not_sentence', level: 'error', text: '例句不是完整句子（短语/片段）' });

  // 例句是否覆盖考点：用和小测同一套挖空判定，必须整段命中（半命中 = 有小测挖不出那块）
  if (answer && focus && normalizeVariant(answer) !== normalizeVariant(focus)) {
    const matched = matchExample({ focusEn: focus, focusBlocks: blocks, exampleEn: answer });
    const template = /\b[ABXY]\b|\bsb\b|\bsth\b|\+/.test(focus);
    if (!matched.ok || !(matched.anchors || []).length) {
      if (template) issues.push({ code: 'template_dictation', level: 'warn', text: '句式模板，小测走整句默写（可接受）' });
      else issues.push({ code: 'example_miss_focus', level: 'error', text: '例句里找不到考点（小测只能整句默写）' });
    } else if (!matched.resolved) {
      const missing = (matched.missing || []).join(' / ') || '部分词块';
      if (template) issues.push({ code: 'template_dictation', level: 'warn', text: `句式模板，小测走整句默写（缺 ${missing}）` });
      else issues.push({ code: 'example_partial_focus', level: 'error', text: `例句只覆盖了考点的一部分，缺「${missing}」` });
    }
  }

  // 例句中文
  if (!prompt) issues.push({ code: 'no_sentence_zh', level: 'error', text: '缺例句中文' });
  else {
    if (hint && prompt === hint) issues.push({ code: 'zh_is_hint', level: 'error', text: '例句中文是词条释义' });
    if (VARIANT_NOTE_RE.test(prompt)) issues.push({ code: 'zh_variant_note', level: 'warn', text: '例句中文带着〔…〕备注' });
    VARIANT_NOTE_RE.lastIndex = 0;
    if (POS_HEAD_RE.test(prompt)) issues.push({ code: 'zh_pos_head', level: 'error', text: '例句中文以词性标记开头，疑似释义' });
    if (answer && !looksLikeWrittenSentence(prompt, focus) && prompt.length < 8 && answer.split(/\s+/).length >= 6) {
      issues.push({ code: 'zh_too_short', level: 'warn', text: '例句中文过短，疑似没翻译整句' });
    }
  }

  // 音标：只要求单词卡；词组/句式卡本身没有单一音标
  const isSingleWord = focus && !/\s/.test(focus.trim());
  if (isSingleWord && !String(card.pron || '').trim()) issues.push({ code: 'no_pron', level: 'warn', text: '缺音标' });

  // 记忆树：词块
  if (blocksMismatch(card, blocks)) issues.push({ code: 'blocks_bad', level: 'error', text: `词块与词条对不上：${blocks.join(' + ') || '(空)'}` });

  // 记忆树：可替换表达 / 推荐表达
  const accepted = parseRecommendations(card.accepted_answers).map((item) => item.en);
  const acceptedJunk = accepted.filter((text) => isJunkExpression(text) || normalizeVariant(text) === normalizeVariant(focus));
  if (acceptedJunk.length) issues.push({ code: 'accepted_dirty', level: 'error', text: `可替换表达有脏数据：${acceptedJunk.slice(0, 2).join(' / ')}` });
  const altJunk = String(card.alternatives_en || '').split('/').map((text) => text.trim()).filter(Boolean)
    .filter((text) => isJunkExpression(text) || normalizeVariant(text) === normalizeVariant(focus));
  if (altJunk.length) issues.push({ code: 'alternatives_dirty', level: 'error', text: `可替换表达列有脏数据：${altJunk.slice(0, 2).join(' / ')}` });
  const recs = parseRecommendations(card.recommendations_json);
  const recJunk = recs.filter((item) => isJunkExpression(item.en) || normalizeVariant(item.en) === normalizeVariant(focus));
  if (recJunk.length) issues.push({ code: 'recommendation_dirty', level: 'error', text: `推荐表达有脏数据：${recJunk.slice(0, 2).map((i) => i.en).join(' / ')}` });
  if (!recs.length && !accepted.length) issues.push({ code: 'no_recommendation', level: 'warn', text: '没有推荐表达 / 可替换表达（记忆树同根词为空）' });

  return { issues, blocks, accepted, recs };
}

function backup() {
  const dir = path.join(ROOT, '.test-tmp');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `audit-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  fs.copyFileSync(DB_PATH, target);
  return target;
}

function main() {
  const db = new Database(DB_PATH);
  const decks = db.prepare('SELECT id, name FROM translation_decks ORDER BY created_at').all()
    .filter((deck) => filters.some((keyword) => deck.name.includes(keyword)));
  if (!decks.length) { console.log('没找到匹配的词库', filters); return; }

  let translationReview = null;
  if (fix) {
    const { createPluginDataStore } = require(path.join(ROOT, 'src/main/storage/pluginData.js'));
    translationReview = require(path.join(ROOT, 'src/main/translationReview.js'));
    const store = createPluginDataStore({ pluginRoot: 'D:/StudyStudio/plugins' });
    translationReview.attach({ pluginDataStore: store });
    translationReview.initPluginData();
    console.log('备份：', backup());
  }

  const select = db.prepare(`
    SELECT id, deck_id, source_no, focus_en, focus_blocks, answer_en, prompt_zh, hint_zh, pron,
           tag, pitfall, alternatives_en, accepted_answers, recommendations_json,
           primary_category, card_kind, origin
    FROM translation_cards
    WHERE deck_id = ? AND COALESCE(deleted_at, '') = ''
    ORDER BY source_no, created_at
  `);
  const update = db.prepare(`
    UPDATE translation_cards SET focus_blocks = ?, prompt_zh = ?, alternatives_en = ?, accepted_answers = ?,
      recommendations_json = ?, updated_at = ? WHERE id = ?
  `);

  const summary = { decks: 0, cards: 0, clean: 0, withIssues: 0, errors: 0, warns: 0, fixed: 0, byCode: {} };
  const fixLog = [];

  for (const deck of decks) {
    const cards = select.all(deck.id);
    summary.decks += 1;
    summary.cards += cards.length;
    console.log(`\n######## ${deck.name}（${cards.length} 张）########`);
    for (const card of cards) {
      const { issues, blocks, accepted, recs } = auditCard(card);
      const errors = issues.filter((item) => item.level === 'error');
      const warns = issues.filter((item) => item.level === 'warn');
      if (!issues.length) { summary.clean += 1; continue; }
      summary.withIssues += 1;
      summary.errors += errors.length;
      summary.warns += warns.length;
      for (const item of issues) summary.byCode[item.code] = (summary.byCode[item.code] || 0) + 1;
      console.log(`- ${card.focus_en}${card.origin === 'user' ? '（user）' : ''}`);
      for (const item of issues) console.log(`    ${item.level === 'error' ? '✗' : '!'} [${item.code}] ${item.text}`);

      if (!fix) continue;

      // ---- 确定性修复 ----
      const nextBlocks = blocksMismatch(card, blocks)
        ? (() => { const seg = segmentPattern(normalizePattern(card.focus_en)); return seg.blocks.length ? seg.blocks : blocks; })()
        : blocks;
      const nextPrompt = String(card.prompt_zh || '').replace(VARIANT_NOTE_RE, '').replace(/\s+/g, ' ').trim();
      const nextAccepted = accepted.filter((text) => !isJunkExpression(text) && normalizeVariant(text) !== normalizeVariant(card.focus_en));
      const nextRecs = recs.filter((item) => !isJunkExpression(item.en) && normalizeVariant(item.en) !== normalizeVariant(card.focus_en));
      const nextAlt = String(card.alternatives_en || '').split('/').map((text) => text.trim()).filter(Boolean)
        .filter((text) => !isJunkExpression(text) && normalizeVariant(text) !== normalizeVariant(card.focus_en))
        .join(' / ');
      const changed = JSON.stringify(nextBlocks) !== JSON.stringify(blocks)
        || nextPrompt !== String(card.prompt_zh || '').trim()
        || nextAccepted.length !== accepted.length
        || nextRecs.length !== recs.length
        || nextAlt !== String(card.alternatives_en || '').trim();
      if (!changed) continue;
      update.run(
        JSON.stringify(nextBlocks),
        nextPrompt,
        nextAlt,
        JSON.stringify(nextAccepted),
        nextRecs.length ? JSON.stringify(nextRecs) : null,
        new Date().toISOString(),
        card.id,
      );
      summary.fixed += 1;
      fixLog.push({ focus: card.focus_en, blocks: nextBlocks, accepted: nextAccepted.length, recs: nextRecs.length });
    }
  }

  // 分类重算（只动匹配到的词库）
  if (fix && translationReview) {
    const deckIds = new Set(decks.map((deck) => deck.id));
    let drift = 0;
    const rows = db.prepare(`
      SELECT id, deck_id, focus_en, card_kind, hint_zh, trigger_zh, tag, pitfall, note, hint_note, alternatives_en, primary_category, origin
      FROM translation_cards WHERE COALESCE(deleted_at, '') = ''
    `).all().filter((row) => deckIds.has(row.deck_id) && row.origin !== 'user');
    const setCat = db.prepare('UPDATE translation_cards SET primary_category = ?, categories = ?, updated_at = ? WHERE id = ?');
    const { classifyCard } = translationReview;
    const now = new Date().toISOString();
    for (const row of rows) {
      const result = classifyCard({
        focus: row.focus_en,
        cardKind: row.card_kind,
        hint: row.hint_zh || row.trigger_zh,
        tag: row.tag,
        pitfall: row.pitfall,
        hintNote: row.hint_note || row.note,
        alternatives: row.alternatives_en,
      });
      if (result.primary === row.primary_category) continue;
      drift += 1;
      setCat.run(result.primary, JSON.stringify(result.categories), now, row.id);
    }
    console.log(`\n分类重算：${drift} 张改判`);
    summary.reclassified = drift;
  }

  console.log('\n===== 汇总 =====');
  console.log(JSON.stringify(summary, null, 1));
  if (fixLog.length) console.log('已修：', JSON.stringify(fixLog.slice(0, 12)));
  db.close();
}

main();

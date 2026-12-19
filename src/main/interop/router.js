'use strict';
/**
 * 移动端互通：API 处理器。
 *
 * 直接复用 translationReview 的数据域（attach 后为同一模块实例），
 * 数据单源落在桌面端 SQLite，不存在多副本冲突。
 * 输出统一精简 DTO，避免把内部字段/答案泄露给移动端。
 */

const { createDesktopBridge } = require('./desktopBridge.js');

const INTEROP_SCHEMA_VERSION = 1;

function createError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function createHandlers({
  translationReview, database, writingService, quizSession, pluginGateway,
  getDeviceId, getVersion, getBuildTime, aiComplete, aiGeneratePaper, getAISettings,
} = {}) {
  function requireTR() {
    if (!translationReview) throw createError('E_INTEROP_NO_DATA', '英语数据域未就绪');
    return translationReview;
  }

  // 平板复用桌面整套英语 UI：桌面 translationReview 完整方法面的原样透传
  const desktopBridge = createDesktopBridge({
    translationReview,
    database,
    getAISettings,
    aiComplete,
  });

  async function desktopInvoke(body = {}) {
    const method = String(body.method || '').trim();
    if (!method) throw createError('E_BAD_REQUEST', '缺少桌面方法名');
    return desktopBridge.invoke(method, body.payload && typeof body.payload === 'object' ? body.payload : {});
  }

  function requireDb() {
    if (!database) throw createError('E_INTEROP_NO_DATA', '数据库未就绪');
    return database;
  }

  function ping() {
    return {
      app: 'StudyStudio',
      version: typeof getVersion === 'function' ? getVersion() : '',
      buildTime: typeof getBuildTime === 'function' ? getBuildTime() : '',
      schemaVersion: INTEROP_SCHEMA_VERSION,
      deviceId: typeof getDeviceId === 'function' ? getDeviceId() : '',
      serverTime: new Date().toISOString(),
    };
  }

  function health() {
    return { ok: true, uptime: Math.round(process.uptime()) };
  }

  function listDecks() {
    const decks = requireTR().listDecks() || [];
    return {
      decks: decks.map((deck) => ({
        id: deck.id,
        name: deck.name,
        subject: deck.subject || '',
        cardCount: Number(deck.card_count) || 0,
        newCount: Number(deck.new_count) || 0,
        dueCount: Number(deck.due_count) || 0,
        extCount: Number(deck.ext_count) || 0,
      })),
    };
  }

  function toListCard(row) {
    return {
      id: row.id,
      deckId: row.deck_id,
      focusEn: row.focus_en || '',
      displayEn: row.display_en || '',
      pron: row.pron || '',
      hintZh: row.hint_zh || row.prompt_zh || '',
      promptZh: row.prompt_zh || '',
      category: row.primary_category || 'new',
      state: Number(row.state) || 0,
      starred: Boolean(row.starred_at),
      exampleEn: row.example_en || row.answer_en || '',
      tag: row.tag || '',
      isExtension: Boolean(Number(row.is_extension) || 0),
      extKind: row.ext_kind || '',
    };
  }

  function listCards(query = {}) {
    const deckId = String(query.deckId || '');
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 200);
    const offset = Math.max(Number(query.cursor) || 0, 0);
    const filters = { deckId, limit, offset };
    const keyword = String(query.keyword || '').trim();
    if (keyword) filters.keyword = keyword.slice(0, 100);
    const category = String(query.category || '');
    if (['new', 'writing', 'phrase'].includes(category)) filters.category = category;
    const extensions = String(query.extensions || '');
    if (extensions === 'only' || extensions === 'exclude') filters.extensions = extensions;
    const tag = String(query.tag || '').trim();
    if (tag) filters.tag = tag.slice(0, 60);
    if (String(query.starred) === 'true' || String(query.starred) === '1') filters.starred = true;
    const tr = requireTR();
    let rows = [];
    let total = 0;
    if (typeof tr.listCardsPage === 'function') {
      const page = tr.listCardsPage(filters) || {};
      rows = Array.isArray(page.cards) ? page.cards : [];
      total = Number(page.total) || rows.length;
    } else {
      rows = tr.listCards(filters) || [];
      total = rows.length;
    }
    const nextCursor = offset + rows.length < total ? offset + rows.length : null;
    return { items: rows.map(toListCard), nextCursor, total, hasMore: nextCursor !== null };
  }

  function getCard(id) {
    const card = requireTR().getPracticeCard(String(id || ''));
    if (!card) throw createError('E_CARD_NOT_FOUND', '卡片不存在或不可练习');
    return {
      id: card.id,
      deckId: card.deckId,
      focusEn: card.focusEn || '',
      focusBlocks: Array.isArray(card.focusBlocks) ? card.focusBlocks.filter(Boolean) : [],
      displayEn: card.displayEn || '',
      pron: card.pron || '',
      hintZh: card.hintZh || '',
      definitionZh: card.definitionZh || '',
      promptZh: card.promptZh || '',
      exampleZh: card.exampleZh || '',
      exampleEn: card.exampleEn || '',
      tag: card.tag || '',
      triggerZh: card.triggerZh || '',
      patternEn: card.patternEn || '',
      pitfall: card.pitfall || '',
      category: card.category || 'new',
      state: Number(card.state) || 0,
      starred: Boolean(card.starred),
      recommendations: Array.isArray(card.recommendations) ? card.recommendations : [],
      acceptedAnswers: Array.isArray(card.acceptedAnswers) ? card.acceptedAnswers : [],
      exampleSource: card.exampleSource || '',
      exampleSourceStatus: card.exampleSourceStatus || '',
      examplePaperId: card.examplePaperId || '',
      exampleParagraphId: card.exampleParagraphId || '',
      exampleMatch: card.exampleMatch || null,
    };
  }

  function setCardStar(body = {}) {
    const cardId = String(body.cardId || body.id || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    return requireTR().setCardStar({ cardId, starred: body.starred });
  }

  function updateCard(body = {}) {
    const cardId = String(body.cardId || body.id || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = requireTR().updateCard({
      cardId,
      hintZh: body.hintZh,
      exampleZh: body.exampleZh,
      exampleEn: body.exampleEn,
      sourceRef: body.sourceRef,
      category: body.category,
      note: body.note,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_BAD_REQUEST', (result && result.message) || '保存失败');
    }
    return result;
  }

  function listCardTags() {
    const rows = requireTR().listTags() || [];
    return {
      tags: rows.map((row) => ({ tag: row.tag, count: Number(row.count) || 0 })),
    };
  }

  function listCategoryStats() {
    const stats = requireTR().getCategoryStats() || {};
    return {
      new: Number(stats.new) || 0,
      writing: Number(stats.writing) || 0,
      phrase: Number(stats.phrase) || 0,
    };
  }

  function removeCard(body = {}) {
    const cardId = String(body.cardId || body.id || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = requireTR().deleteCard({ cardId });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_CARD_NOT_FOUND', (result && result.message) || '卡片不存在');
    }
    return result;
  }

  function listWrongCards() {
    const rows = requireTR().getWrongBook() || [];
    return {
      items: rows.map((card) => ({
        id: card.id,
        deckId: card.deck_id || '',
        focusEn: card.focus_en || '',
        hintZh: card.hint_zh || card.prompt_zh || '',
        category: card.primary_category || 'new',
        tag: card.tag || '',
        wrongCount: Number(card.wrong_count) || 0,
        lastWrongAt: card.last_wrong_at || '',
      })),
    };
  }

  function resetWrongCount(body = {}) {
    const cardId = String(body.cardId || body.id || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = requireTR().resetWrongCount({ cardId });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_CARD_NOT_FOUND', (result && result.message) || '重置失败');
    }
    return result;
  }

  function listEnglishPapers() {
    const papers = require('../english/paper/papers.js');
    const rows = papers.listPapers() || [];
    return {
      items: rows.map((row) => ({
        id: row.id,
        title: row.title || '',
        kind: row.kind || 'pdf',
        pageCount: Number(row.page_count) || 0,
        paragraphCount: Number(row.paragraph_count) || 0,
        markCount: Number(row.mark_count) || 0,
        cardCount: Number(row.card_count) || 0,
        createdAt: row.created_at || '',
      })),
    };
  }

  function getEnglishPaper(body = {}) {
    const paperId = String(body.paperId || '').trim();
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    const papers = require('../english/paper/papers.js');
    const result = papers.getPaper({ paperId });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_PAPER_NOT_FOUND', (result && result.message) || '试卷不存在');
    }
    return {
      paper: {
        id: result.paper.id,
        title: result.paper.title || '',
        kind: result.paper.kind || 'pdf',
        pageCount: Number(result.paper.page_count) || 0,
      },
      paragraphs: (result.paragraphs || []).map((row) => ({
        id: row.id,
        idx: Number(row.idx) || 0,
        text: row.text || '',
        isHeading: Number(row.is_heading) === 1,
        marks: (row.marks || []).map((mark) => ({
          id: mark.id,
          start: Number(mark.start_offset) || 0,
          end: Number(mark.end_offset) || 0,
          text: mark.text || '',
          category: mark.category || 'new',
          note: mark.note || '',
          cardId: mark.card_id || '',
        })),
      })),
      markCount: Number(result.markCount) || 0,
    };
  }

  function startQuizSession(body = {}) {
    const quizSession = require('../english/practice/quizSession.js');
    const scope = (body.scope && typeof body.scope === 'object') ? body.scope : {};
    const result = quizSession.startSession({
      scope,
      count: Math.min(Math.max(Number(body.count) || 20, 1), 100),
      typedOnly: scope.sources?.includes('typed') ?? true,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_QUIZ_START_FAILED', (result && result.message) || '组题失败');
    }
    return result;
  }

  async function submitQuizAnswer(body = {}) {
    const quizSession = require('../english/practice/quizSession.js');
    const result = await quizSession.submitAnswer({
      sessionId: body.sessionId,
      index: Number.isInteger(Number(body.index)) ? Number(body.index) : null,
      userAnswer: body.userAnswer,
      hintLevel: Number(body.hintLevel) || 0,
      durationMs: Number(body.durationMs) || 0,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_QUIZ_ANSWER_FAILED', (result && result.message) || '提交失败');
    }
    return result;
  }

  function skipQuizQuestion(body = {}) {
    const quizSession = require('../english/practice/quizSession.js');
    const result = quizSession.skipQuestion({
      sessionId: body.sessionId,
      index: Number.isInteger(Number(body.index)) ? Number(body.index) : null,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_QUIZ_SKIP_FAILED', (result && result.message) || '跳过失败');
    }
    return result;
  }

  function finishQuizSession(body = {}) {
    const quizSession = require('../english/practice/quizSession.js');
    const result = quizSession.finishSession({ sessionId: body.sessionId });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_QUIZ_FINISH_FAILED', (result && result.message) || '结束失败');
    }
    return result;
  }

  function resumeQuizSession() {
    const quizSession = require('../english/practice/quizSession.js');
    const result = quizSession.resumeSession();
    return result || { ok: true };
  }

  function quizCoverage(body = {}) {
    const quizSession = require('../english/practice/quizSession.js');
    const scope = (body.scope && typeof body.scope === 'object') ? body.scope : {};
    return quizSession.coverage(scope) || { total: 0, available: 0 };
  }

  function listExamples(query = {}) {
    const cardId = String(query.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const examples = require('../english/paper/examples.js');
    examples.attach({ getDb: () => requireTR().getPracticeDb() });
    return examples.list({ cardId, limit: Math.min(Math.max(Number(query.limit) || 20, 1), 100) });
  }

  function resolveCardFocus(body = {}) {
    let focusEn = String(body.focusEn || '').trim();
    let hintZh = String(body.hintZh || '').trim();
    if ((!focusEn || !hintZh) && body.cardId) {
      const card = requireTR().getPracticeCard(String(body.cardId).trim());
      if (card) {
        focusEn = focusEn || card.focusEn || '';
        hintZh = hintZh || card.hintZh || card.promptZh || '';
      }
    }
    if (!focusEn) throw createError('E_BAD_REQUEST', '缺少单词或短语');
    return { focusEn, hintZh };
  }

  async function generateCardExample(body = {}) {
    const { focusEn, hintZh } = resolveCardFocus(body);
    const examples = require('../english/paper/examples.js');
    examples.attach({ getDb: () => requireTR().getPracticeDb() });
    const result = await examples.generateExample({ focusEn, hintZh });
    if (!result || result.ok === false) {
      throw createError('E_AI_FAILED', (result && result.message) || 'AI 生成例句失败');
    }
    return {
      exampleEn: String(result.exampleEn || ''),
      exampleZh: String(result.exampleZh || ''),
    };
  }

  async function classifyCardByAI(body = {}) {
    const { focusEn, hintZh } = resolveCardFocus(body);
    const examples = require('../english/paper/examples.js');
    examples.attach({ getDb: () => requireTR().getPracticeDb() });
    const result = await examples.suggestCategory({ focusEn, hintZh });
    if (!result || result.ok === false) {
      throw createError('E_AI_FAILED', (result && result.message) || 'AI 分类失败');
    }
    return {
      category: String(result.category || 'new'),
      reason: String(result.reason || ''),
    };
  }

  async function breakCardSentence(body = {}) {
    const cardId = String(body.cardId || '').trim();
    const example = String(body.example || '').trim();
    if (!cardId && !example) throw createError('E_BAD_REQUEST', '缺少卡片 id 或例句');
    const service = require('../english/practice/sentenceService.js');
    const result = example
      ? service.breakdownText({ text: example, zh: body.zh || '' })
      : await service.breakdown({ cardId, force: Boolean(body.force) });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_BREAK_FAILED', (result && result.message) || '长难句拆解失败');
    }
    return result;
  }

  function cardRelationTree(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = require('../english/practice/treeService.js').getRelations({ cardId });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_TREE_NOT_FOUND', '无法生成记忆树');
    }
    return result;
  }

  /** AI 补充同根词 / 易混词：写进同一词库并标记为拓展词 */
  async function cardTreeEnrich(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = await require('../english/practice/treeService.js')
      .enrich({ cardId, force: Boolean(body.force) });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_TREE_ENRICH', (result && result.message) || '补充失败');
    }
    return result;
  }

  /** 拓展词转正：从「只在词库里」变成进入复习队列的正式卡 */
  function promoteExtensionCard(body = {}) {
    const cardId = String(body.cardId || body.id || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = require('../english/practice/treeService.js').promoteExtension({ cardId });
    if (!result || result.ok === false) throw createError('E_CARD_NOT_FOUND', '卡片不存在');
    return result;
  }

  function getCardNote(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = require('../english/practice/noteService.js').getNote({ cardId });
    if (!result || result.ok === false) throw createError('E_CARD_NOT_FOUND', '卡片不存在');
    return result;
  }

  function setCardNote(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const note = String(body.note == null ? '' : body.note).slice(0, 2000);
    const result = require('../english/practice/noteService.js').setNote({ cardId, note });
    if (!result || result.ok === false) throw createError('E_CARD_NOT_FOUND', '卡片不存在');
    return result;
  }

  function overrideCardRating(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = require('../english/practice/ratingService.js').overrideRating({
      cardId,
      newRating: Number(body.newRating),
      confirm: true,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_REV_FAILED', (result && result.message) || '改判失败');
    }
    return result;
  }

  function undoCardRating(body = {}) {
    const overrideId = String(body.overrideId || '').trim();
    if (!overrideId) throw createError('E_BAD_REQUEST', '缺少改判 id');
    const result = require('../english/practice/ratingService.js').undoOverride({ overrideId, confirm: true });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_REV_FAILED', (result && result.message) || '撤回失败');
    }
    return result;
  }

  function listCardRecommends(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = require('../english/paper/recommend.js').list({ cardId });
    if (!result || result.ok === false) throw createError('E_PAPER_NOT_FOUND', '卡片不存在');
    return result;
  }

  async function generateCardRecommends(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const result = await require('../english/paper/recommend.js').generate({ cardId });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_AI_FAILED', (result && result.message) || '生成推荐表达失败');
    }
    return result;
  }

  function confirmCardRecommend(body = {}) {
    const id = String(body.id || '').trim();
    if (!id) throw createError('E_BAD_REQUEST', '缺少推荐表达 id');
    const result = require('../english/paper/recommend.js').confirm({ id });
    if (!result || result.ok === false) throw createError('E_PAPER_NOT_FOUND', '推荐表达不存在');
    return result;
  }

  function editCardRecommend(body = {}) {
    const id = String(body.id || '').trim();
    if (!id) throw createError('E_BAD_REQUEST', '缺少推荐表达 id');
    const result = require('../english/paper/recommend.js').edit({ id, en: body.en, zh: body.zh });
    if (!result || result.ok === false) throw createError('E_PAPER_NOT_FOUND', '推荐表达不存在');
    return result;
  }

  function removeCardRecommend(body = {}) {
    const id = String(body.id || '').trim();
    if (!id) throw createError('E_BAD_REQUEST', '缺少推荐表达 id');
    const result = require('../english/paper/recommend.js').remove({ id });
    if (!result || result.ok === false) throw createError('E_PAPER_NOT_FOUND', '推荐表达不存在');
    return result;
  }

  async function importWords(body = {}) {
    const words = Array.isArray(body.words) ? body.words : [];
    if (!words.length) throw createError('E_BAD_REQUEST', '缺少导入内容');
    const service = require('../english/writing/service.js');
    let added = 0;
    let failed = 0;
    for (const item of words) {
      const focusEn = String(item.word || item.en || '').trim();
      if (!focusEn) { failed += 1; continue; }
      try {
        await service.addWord({
          focusEn,
          hintZh: String(item.meaning || item.zh || '').trim(),
          exampleEn: String(item.example || '').trim(),
          category: 'import',
        });
        added += 1;
      } catch {
        failed += 1;
      }
    }
    return { ok: true, added, failed, total: words.length };
  }

  function addCardExample(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    let focus = String(body.focus || '').trim();
    if (!focus) {
      const card = requireTR().getPracticeCard(cardId);
      if (card) focus = String(card.focusEn || '').trim();
    }
    const examples = require('../english/paper/examples.js');
    examples.attach({ getDb: () => requireTR().getPracticeDb() });
    const result = examples.addExample({
      cardId,
      focus,
      text: body.text || '',
      translation: body.translation || '',
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_EXAMPLE_ADD_FAILED', (result && result.message) || '例句添加失败');
    }
    return result;
  }

  function removeCardExample(body = {}) {
    const exampleId = String(body.exampleId || '').trim();
    if (!exampleId) throw createError('E_BAD_REQUEST', '缺少例句 id');
    const examples = require('../english/paper/examples.js');
    examples.attach({ getDb: () => requireTR().getPracticeDb() });
    const result = examples.remove({ exampleId });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_EXAMPLE_NOT_FOUND', '例句不存在');
    }
    return result;
  }

  function updateCardExample(body = {}) {
    const exampleId = String(body.exampleId || '').trim();
    if (!exampleId) throw createError('E_BAD_REQUEST', '缺少例句 id');
    const examples = require('../english/paper/examples.js');
    examples.attach({ getDb: () => requireTR().getPracticeDb() });
    const result = examples.updateExample({
      exampleId,
      text: body.text,
      translation: body.translation,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_EXAMPLE_NOT_FOUND', (result && result.message) || '例句更新失败');
    }
    return result;
  }

  async function listPaperSentences(body = {}) {
    const sentences = require('../english/paper/sentences.js');
    sentences.attach({ getDb: () => requireTR().getPracticeDb() });
    return sentences.list(body);
  }

  async function parseSentence(body = {}) {
    const sentenceId = String(body.sentenceId || '').trim();
    if (!sentenceId) throw createError('E_BAD_REQUEST', '缺少句子 id');
    const sentences = require('../english/paper/sentences.js');
    sentences.attach({
      getDb: () => requireTR().getPracticeDb(),
      getSettings: getAISettings,
      aiStatus: () => requireTR().aiStatus(),
      aiComplete,
    });
    return sentences.parse({ sentenceId, force: Boolean(body.force) });
  }

  async function importAiExtract(body = {}) {
    const text = String(body.text || '').trim();
    if (!text) throw createError('E_BAD_REQUEST', '缺少待抽取文本');
    const aiImport = require('../english/phrase/aiImport.js');
    aiImport.attach({ getDb: () => requireTR().getPracticeDb() });
    const result = await aiImport.extractDrafts({
      text,
      aiComplete,
      aiStatus: () => requireTR().aiStatus(),
      settings: typeof getAISettings === 'function' ? getAISettings() : null,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_EXTRACT_FAILED', (result && result.message) || 'AI 抽取失败');
    }
    return result;
  }

  function importAiCommit(body = {}) {
    const drafts = Array.isArray(body.drafts) ? body.drafts : [];
    if (!drafts.length) throw createError('E_BAD_REQUEST', '缺少草稿');
    const aiImport = require('../english/phrase/aiImport.js');
    aiImport.attach({ getDb: () => requireTR().getPracticeDb() });
    const result = aiImport.commitDrafts({
      drafts,
      deckName: String(body.deckName || 'AI 导入').slice(0, 60),
      onlyReady: body.onlyReady !== false,
    });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_COMMIT_FAILED', (result && result.message) || '入库失败');
    }
    return result;
  }

  async function gradeSentence(body = {}) {
    const sentenceId = String(body.sentenceId || '').trim();
    if (!sentenceId) throw createError('E_BAD_REQUEST', '缺少句子 id');
    const userZh = String(body.userZh || '').trim();
    if (!userZh) throw createError('E_BAD_REQUEST', '请先写出中文译文');
    const sentences = require('../english/paper/sentences.js');
    sentences.attach({
      getDb: () => requireTR().getPracticeDb(),
      getSettings: getAISettings,
      aiStatus: () => requireTR().aiStatus(),
      aiComplete,
    });
    const result = await sentences.gradeTranslation({ sentenceId, userZh });
    if (!result || result.ok === false) {
      throw createError((result && result.code) || 'E_GRADE_FAILED', (result && result.message) || '评分失败');
    }
    return result;
  }

  function wordInfo(word) {
    const target = String(word || '').trim();
    if (!target) throw createError('E_BAD_REQUEST', '缺少单词');
    const dict = require('../english/paper/dict.js');
    const hit = dict.lookupPhonetic(target);
    const gloss = dict.translate(target);
    const format = (value) => `/${String(value || '').replace(/'/g, 'ˈ').replace(/:/g, 'ː').replace(/ә/g, 'ə')}/`;
    let phoneticDisplay = hit?.p ? format(hit.p) : '';
    if (!phoneticDisplay) {
      const tokens = target.split(/\s+/).filter(Boolean);
      if (tokens.length > 1) {
        phoneticDisplay = tokens.map((token) => {
          const clean = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
          const tokenHit = clean ? dict.lookupPhonetic(clean) : null;
          return tokenHit?.p ? `${token} ${format(tokenHit.p)}` : '';
        }).filter(Boolean).join(' · ');
      }
    }
    return {
      word: target,
      phonetic: hit?.p || '',
      phoneticDisplay,
      pos: hit?.pos || '',
      translation: gloss?.translation || '',
    };
  }

  // ---- 阅读器（PaperReader）互通：复用桌面 paper 服务模块，数据同源 ----
  function attachReader() {
    const reader = require('../english/paper/reader.js');
    reader.attach({ getDb: () => requireTR().getPracticeDb() });
    return reader;
  }

  function attachMarks() {
    const marks = require('../english/paper/marks.js');
    marks.attach({ getDb: () => requireTR().getPracticeDb() });
    return marks;
  }

  function attachSentences() {
    const sentences = require('../english/paper/sentences.js');
    sentences.attach({
      getDb: () => requireTR().getPracticeDb(),
      getSettings: getAISettings,
      aiStatus: () => requireTR().aiStatus(),
      aiComplete,
    });
    return sentences;
  }

  function attachPracticeService() {
    const practice = require('../english/paper/practice.js');
    practice.attach({
      getDb: () => requireTR().getPracticeDb(),
      getSettings: getAISettings,
      aiStatus: () => requireTR().aiStatus(),
      aiComplete,
    });
    return practice;
  }

  function attachEnrich() {
    const enrich = require('../english/paper/enrich.js');
    enrich.attach({
      getDb: () => requireTR().getPracticeDb(),
      getSettings: getAISettings,
      aiStatus: () => requireTR().aiStatus(),
      aiComplete,
    });
    return enrich;
  }

  function paperOverview(body = {}) {
    const paperId = String(body.paperId || '').trim();
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    return attachReader().overview({ paperId });
  }

  function paperBlock(body = {}) {
    const paperId = String(body.paperId || '').trim();
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    return attachReader().block({
      paperId,
      section: String(body.section || 'reading'),
      blockKey: String(body.blockKey || ''),
      cursor: Math.max(0, Number(body.cursor) || 0),
      limit: Math.min(Math.max(Number(body.limit) || 40, 1), 120),
    });
  }

  function paperReviewList(body = {}) {
    const paperId = String(body.paperId || '').trim();
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    return attachReader().reviewList({ paperId });
  }

  function paperReviewUpdate(body = {}) {
    const paperId = String(body.paperId || '').trim();
    const paragraphId = String(body.paragraphId || '').trim();
    if (!paperId || !paragraphId) throw createError('E_BAD_REQUEST', '缺少参数');
    return attachReader().reviewUpdate({ paperId, paragraphId, section: String(body.section || '') });
  }

  function paperReExtract(body = {}) {
    const paperId = String(body.paperId || '').trim();
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    const importService = require('../english/paper/importService.js');
    importService.attach({ getDb: () => requireTR().getPracticeDb() });
    return importService.reExtract({ paperId });
  }

  function paperMarkAdd(body = {}) {
    const marks = attachMarks();
    const data = marks.addMark(body);
    if (!data || data.ok === false) return data;
    if (data.mark?.markKind === 'sentence') return data;
    const gloss = data.gloss;
    if (!gloss?.translation) return data;
    const linked = marks.addMarkToDeck({
      markId: data.mark.id,
      hintZh: gloss.translation,
      category: data.mark.category,
    });
    if (linked?.ok) {
      data.autoLinked = true;
      data.cardId = linked.cardId;
      data.exampleId = linked.exampleId;
      if (data.mark) data.mark.cardId = linked.cardId || '';
    }
    return data;
  }

  function paperMarkRemove(body = {}) {
    const markId = String(body.markId || '').trim();
    if (!markId) throw createError('E_BAD_REQUEST', '缺少标记 id');
    return attachMarks().removeMark({ markId });
  }

  function paperMarkRevert(body = {}) {
    const markId = String(body.markId || '').trim();
    if (!markId) throw createError('E_BAD_REQUEST', '缺少标记 id');
    return attachMarks().revertMark({ markId });
  }

  function paperMarkInfo(body = {}) {
    const markId = String(body.markId || '').trim();
    if (!markId) throw createError('E_BAD_REQUEST', '缺少标记 id');
    return attachMarks().markInfo({ markId });
  }

  function paperMarkedWords() {
    return attachMarks().markedWords();
  }

  function paperWordEnrich(body = {}) {
    const word = String(body.word || '').trim();
    if (!word) throw createError('E_BAD_REQUEST', '缺少单词');
    return attachEnrich().enrichWord({ word, context: String(body.context || word) });
  }

  function paperMarkAddToDeck(body = {}) {
    const markId = String(body.markId || '').trim();
    if (!markId) throw createError('E_BAD_REQUEST', '缺少标记 id');
    return attachMarks().addMarkToDeck(body);
  }

  function paperSentenceMark(body = {}) {
    return attachMarks().sentenceMark(body);
  }

  function paperSentencesList(body = {}) {
    return attachSentences().list({
      paperId: String(body.paperId || ''),
      cursor: Math.max(0, Number(body.cursor) || 0),
      limit: Math.min(Math.max(Number(body.limit) || 20, 1), 100),
    });
  }

  function paperSentenceZhSave(body = {}) {
    const sentenceId = String(body.sentenceId || '').trim();
    if (!sentenceId) throw createError('E_BAD_REQUEST', '缺少句子 id');
    const sentences = require('../english/paper/sentences.js');
    sentences.attach({ getDb: () => requireTR().getPracticeDb() });
    return sentences.zhManual(sentenceId, String(body.zh || ''));
  }

  function paperPracticeOpen(body = {}) {
    const paperId = String(body.paperId || '').trim();
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    return attachPracticeService().openSession({ paperId });
  }

  function paperPracticeNext(body = {}) {
    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) throw createError('E_BAD_REQUEST', '缺少练习会话 id');
    return attachPracticeService().next({ sessionId });
  }

  function paperPracticeSubmit(body = {}) {
    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) throw createError('E_BAD_REQUEST', '缺少练习会话 id');
    return attachPracticeService().submit(body);
  }

  function paperPracticeSkip(body = {}) {
    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) throw createError('E_BAD_REQUEST', '缺少练习会话 id');
    return attachPracticeService().skip(body);
  }

  function paperPracticeClose(body = {}) {
    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) return { ok: true };
    return attachPracticeService().close({ sessionId });
  }

  function paperAnswers(body = {}) {
    const paperId = String(body.paperId || '').trim();
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    const answerImport = require('../english/paper/answerImport.js');
    answerImport.attach({ getDb: () => requireTR().getPracticeDb() });
    return answerImport.getAnswers({ paperId });
  }

  function paperRecommendGenerate(body = {}) {
    const cardId = String(body.cardId || '').trim();
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const recommend = require('../english/paper/recommend.js');
    recommend.attach({
      getDb: () => requireTR().getPracticeDb(),
      getSettings: getAISettings,
      aiStatus: () => requireTR().aiStatus(),
      aiComplete,
    });
    return recommend.generate({ cardId });
  }

  function recordTyping(body = {}) {
    if (!quizSession || typeof quizSession.recordTyping !== 'function') {
      throw createError('E_INTEROP_NO_DATA', '跟打数据域未就绪');
    }
    const cardId = String(body.cardId || '');
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    return quizSession.recordTyping({
      cardId,
      sessionId: String(body.sessionId || ''),
      hitRatio: Math.min(1, Math.max(0, Number(body.hitRatio) || 0)),
      targetTokens: body.targetTokens == null ? null : Math.max(0, Number(body.targetTokens) || 0),
      correctTokens: body.correctTokens == null ? null : Math.max(0, Number(body.correctTokens) || 0),
      durationMs: Math.max(0, Number(body.durationMs) || 0),
    });
  }

  function getQuiz(id) {
    const card = requireTR().getPracticeCard(String(id || ''));
    if (!card) throw createError('E_CARD_NOT_FOUND', '卡片不存在或不可练习');
    return {
      id: card.id,
      hintZh: card.hintZh || '',
      promptZh: card.promptZh || '',
      tag: card.tag || '',
      wordCount: String(card.focusEn || '').trim() ? String(card.focusEn || '').trim().split(/\s+/).length : 0,
    };
  }

  function submitReview(body = {}) {
    const cardId = String(body.cardId || '');
    if (!cardId) throw createError('E_BAD_REQUEST', '缺少卡片 id');
    const tr = requireTR();
    const card = tr.getPracticeCard(cardId);
    if (!card) throw createError('E_CARD_NOT_FOUND', '卡片不存在或不可练习');
    const userAnswer = String(body.userAnswer || '').slice(0, 2000);
    const durationMs = Math.max(0, Number(body.durationMs) || 0);
    const result = tr.submitReview({
      cardId,
      userAnswer,
      singleStage: true,
      questionType: 'write',
      expectedAnswer: card.focusEn || '',
      durationMs,
    });
    const grade = result.grade || {};
    return {
      cardId,
      verdict: grade.verdict || '',
      score: Number(grade.score) || 0,
      rating: result.rating,
      nextDueAt: result.nextDueAt || '',
      state: result.state,
      acceptedAnswer: card.focusEn || '',
    };
  }

  function toWrongItem(row) {
    return {
      id: row.id,
      content: row.content || '',
      answer: row.answer || '',
      category: row.category || '',
      paperTitle: row.paper_title || '',
      stage: Number(row.review_stage) || 0,
      nextReviewAt: row.next_review_at || '',
      hasImages: Array.isArray(row.images) ? row.images.length > 0 : false,
    };
  }

  function toTodoItem(item) {
    return {
      id: item.id,
      title: item.title || '',
      kind: item.kind || '',
      status: item.status || 'todo',
      progress: Number(item.progress) || 0,
      percent: Number(item.percent) || 0,
      target: item.target || null,
    };
  }

  function todayReview() {
    const data = requireDb().getTodayReviewQueue() || {};
    return {
      date: data.date || '',
      total: Number(data.total) || 0,
      groups: (data.groups || []).map((group) => ({
        key: group.key,
        label: group.label,
        count: Number(group.count) || 0,
        items: (group.items || []).map(toWrongItem),
      })),
    };
  }

  function listWrong(query = {}) {
    const limit = Math.min(Math.max(Number(query.limit) || 100, 1), 200);
    const keyword = String(query.query || '').trim();
    const sourceType = ['platform', 'manual', 'upload'].includes(String(query.sourceType || ''))
      ? String(query.sourceType)
      : '';
    const category = String(query.category || '').trim();
    const options = { limit };
    if (keyword) options.query = keyword;
    if (sourceType) options.sourceType = sourceType;
    if (category) options.category = category;
    const rows = requireDb().getWrongQuestions(options) || [];
    return { items: rows.map(toWrongItem), total: rows.length };
  }

  function listWrongCategories() {
    const categories = requireDb().getWrongQuestionCategories() || [];
    return { categories };
  }

  function reviewWrong(body = {}) {
    const id = String(body.id || '');
    if (!id) throw createError('E_BAD_REQUEST', '缺少错题 id');
    const outcome = body.outcome === 'remembered' ? 'remembered' : 'again';
    const row = requireDb().reviewWrongQuestion(id, outcome);
    return { item: toWrongItem(row) };
  }

  function addWrongToToday(body = {}) {
    const id = String(body.id || '');
    if (!id) throw createError('E_BAD_REQUEST', '缺少错题 id');
    const row = requireDb().addWrongQuestionToTodayReview(id);
    return { item: toWrongItem(row) };
  }

  const AI_GENERATE_DEFAULTS = {
    track: 'kaoyan',
    focus: 'standard',
    customFocusName: '',
    mode: 'single',
    category: 'math',
    mixedCategories: ['math', 'english', 'politics', 'major'],
    analysisMode: 'brief',
    includeCurrentAffairs: false,
    currentAffairsDays: 30,
    currentAffairsKeywords: '',
    difficulty: 3,
    count: 10,
    customPrompt: '',
  };
  // 允许任意 category（旧四科 math/english/politics/major，或自建科目 id / categoryKey），
  // 仅在未提供时回落到温和默认，不再把合法自定义值强制改成 'math'。

  async function aiGenerate(body = {}) {
    if (typeof aiGeneratePaper !== 'function' || typeof getAISettings !== 'function') {
      throw createError('E_AI_NOT_CONFIGURED', '当前环境未配置 AI 出题');
    }
    const settings = getAISettings();
    if (!settings) throw createError('E_AI_NOT_CONFIGURED', '尚未配置 AI，请先在电脑端设置里填写模型与密钥');
    const source = body.config && typeof body.config === 'object' ? body.config : {};
    // 仅在未提供 category 时回落默认；显式传入的自定义值原样保留。
    const rawCategory = (source.category === undefined || source.category === null)
      ? ''
      : String(source.category).trim();
    const category = rawCategory || AI_GENERATE_DEFAULTS.category;
    const config = {
      ...AI_GENERATE_DEFAULTS,
      ...source,
      mode: 'single',
      category,
      mixedCategories: (Array.isArray(source.mixedCategories) && source.mixedCategories.length)
        ? source.mixedCategories
        : AI_GENERATE_DEFAULTS.mixedCategories,
      count: Math.min(Math.max(Number(source.count) || 5, 1), 20),
      difficulty: Math.min(Math.max(Number(source.difficulty) || 3, 1), 5),
      customPrompt: String(source.customPrompt || '').slice(0, 2000),
      customFocusName: String(source.customFocusName || '').slice(0, 40),
    };
    // 自建科目：调用方传了 subjectName / subjectId 时透传进生成配置
    if (source.subjectName !== undefined) config.subjectName = source.subjectName;
    if (source.subjectId !== undefined) config.subjectId = source.subjectId;
    const result = await aiGeneratePaper(settings, config);
    if (!result || result.success === false) {
      throw createError('E_AI_GENERATE_FAILED', result?.error || 'AI 出题失败');
    }
    const questions = Array.isArray(result.questions) ? result.questions.slice(0, 30) : [];
    if (!questions.length) throw createError('E_AI_GENERATE_EMPTY', 'AI 没有返回有效题目');
    return {
      questions,
      count: questions.length,
      debugId: result.debugId || '',
      category,
      difficulty: config.difficulty,
    };
  }

  function aiSavePaper(body = {}) {
    const questions = Array.isArray(body.questions) ? body.questions.slice(0, 30) : [];
    if (!questions.length) throw createError('E_BAD_REQUEST', '缺少题目');
    const paper = body.paper && typeof body.paper === 'object' ? body.paper : {};
    const title = String(paper.title || '').trim();
    if (!title) throw createError('E_BAD_REQUEST', '缺少试卷名称');
    const db = requireDb();
    if (typeof db.saveAIPaper !== 'function') throw createError('E_AI_NOT_CONFIGURED', '当前环境不支持保存 AI 试卷');
    const result = db.saveAIPaper({
      title,
      year: Number(paper.year) || new Date().getFullYear(),
      subject: paper.subject || paper.category || 'math',
      subjectId: paper.subjectId || paper.subject_id || '',
      category: paper.category || 'math',
      subCategory: paper.subCategory || 'standard',
      difficulty: Number(paper.difficulty) || 3,
      duration: Math.max(20, Number(paper.duration) || questions.length * 2),
      type: 'ai_exam',
    }, questions);
    return {
      paperId: result?.paperId || result?.id || '',
      title: result?.title || title,
    };
  }

  async function aiChat(body = {}) {
    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const messages = rawMessages
      .filter((message) => message && (message.role === 'user' || message.role === 'assistant')
        && typeof message.content === 'string')
      .slice(-20)
      .map((message) => ({ role: message.role, content: String(message.content).slice(0, 8000) }));
    if (!messages.length) throw createError('E_BAD_REQUEST', '缺少对话内容');
    if (typeof getAISettings !== 'function' || typeof aiComplete !== 'function') {
      throw createError('E_AI_NOT_CONFIGURED', '当前环境未配置 AI');
    }
    const settings = getAISettings();
    if (!settings) throw createError('E_AI_NOT_CONFIGURED', '尚未配置 AI，请先在电脑端设置里填写模型与密钥');
    const result = await aiComplete(settings, {
      system: '你是 StudyStudio 移动端学习助手。回答简洁、准确，优先给要点或步骤；公式用纯文本表示。',
      messages,
      maxTokens: 1200,
    });
    if (!result || result.success === false) {
      throw createError('E_AI_FAILED', (result && result.error) || 'AI 调用失败');
    }
    return { answer: String(result.content || '') };
  }

  function toWritingTemplate(template) {
    // 与桌面端 WritingPane 使用同一份结构：挖空、主题替换、范文、真题、金句全部保留
    return {
      ...template,
      id: template.id,
      title: template.title || '',
      subtitle: template.subtitle || '',
      summary: template.summary || '',
      themeColor: template.themeColor || '#4f7cff',
      examLevel: template.examLevel || '导入模板',
      imported: true,
      blocks: (template.blocks || []).map((block) => ({
        seg: Number(block.seg) || 1,
        role: block.role || '',
        intent: block.intent || '',
      })),
      sentences: (template.sentences || []).map((sentence) => ({
        ...sentence,
        id: sentence.id,
        block: Number(sentence.block) || 1,
        seq: Number(sentence.seq) || 0,
        functionTag: sentence.functionTag || '功能句',
        advanced: sentence.advanced || '',
        standard: sentence.standard || '',
        basic: sentence.basic || '',
        zh: sentence.zh || '',
        tips: Array.isArray(sentence.tips) ? sentence.tips : [],
      })),
    };
  }

  function listWritingTemplates() {
    if (!writingService || typeof writingService.listTemplates !== 'function') return { templates: [] };
    try {
      const data = writingService.listTemplates() || {};
      const templates = (data.templates || [])
        .filter((template) => template && template.id && template.title && Array.isArray(template.sentences))
        .map(toWritingTemplate);
      return { templates };
    } catch {
      return { templates: [] };
    }
  }

  /** 写作服务：与桌面端 writing:ipc 共用同一个 service，仅把 fail() 转成 HTTP 错误 */
  function requireWriting() {
    return writingService || require('../english/writing/service.js');
  }

  function unwrapWriting(result) {
    if (!result) throw createError('E_WRITING', '写作服务不可用');
    if (result.ok === false) throw createError(result.code || 'E_WRITING', result.message || '写作操作失败');
    return result;
  }

  function listWritingMarks() {
    const result = unwrapWriting(requireWriting().listMarks());
    return { marks: result.marks || [] };
  }

  async function addWritingWord(body = {}) {
    const result = unwrapWriting(await requireWriting().addWord(body));
    signal('writing');
    return result;
  }

  function removeWritingWord(body = {}) {
    const result = unwrapWriting(requireWriting().removeWord({ markId: body.markId }));
    signal('writing');
    return result;
  }

  function importWritingTemplate(body = {}) {
    const result = unwrapWriting(requireWriting().importTemplate({ template: body.template, sourceDoc: body.sourceDoc }));
    signal('writing');
    return result;
  }

  function deleteWritingTemplate(body = {}) {
    const result = unwrapWriting(requireWriting().deleteTemplate({ id: body.id }));
    signal('writing');
    return result;
  }

  async function parseWritingTemplate(body = {}) {
    return unwrapWriting(await requireWriting().parseTemplateText({ text: body.text }));
  }

  async function autoImportWriting(body = {}) {
    const result = unwrapWriting(await requireWriting().autoImport({ text: body.text, sourceDoc: body.sourceDoc }));
    if (result.imported) signal('writing');
    return result;
  }

  async function extractWritingDocx(body = {}) {
    return unwrapWriting(await requireWriting().extractDocxText({ base64: body.base64 }));
  }

  function listMobilePlugins() {
    return pluginGateway ? pluginGateway.listMobilePlugins() : { plugins: [] };
  }

  async function runPluginAction(body = {}) {
    const pluginId = String(body.pluginId || '');
    const action = String(body.action || '');
    if (!pluginId || !action) throw createError('E_BAD_REQUEST', '缺少插件 id 或动作');
    if (!pluginGateway) throw createError('E_PLUGIN_UNAVAILABLE', '插件服务未就绪');
    return pluginGateway.executePluginAction(pluginId, action, body.input || {});
  }

  function simplifyGraphNode(node) {
    return {
      id: node.id,
      label: node.label,
      type: node.type,
      count: Number(node.count) || 0,
      category: node.category || '',
      subCategory: node.subCategory || '',
      chapter: node.chapter || '',
      point: node.point || '',
      subjectId: node.subjectId || '',
      children: Array.isArray(node.children) ? node.children.map(simplifyGraphNode) : [],
    };
  }

  function knowledgeQuestions(query = {}) {
    const category = String(query.category || '').trim();
    if (!category) throw createError('E_BAD_REQUEST', '缺少科目');
    const options = { category };
    if (query.subCategory) options.subCategory = String(query.subCategory);
    if (query.chapter) options.chapter = String(query.chapter);
    if (query.point) options.point = String(query.point);
    options.limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
    const rows = requireDb().getQuestionsByKnowledge(options) || [];
    return { items: rows.map(toQuestion) };
  }

  function gradeKnowledgeAnswers(rows, answers) {
    let correctCount = 0;
    let gradedCount = 0;
    const wrong = [];
    rows.forEach((row) => {
      if (row.type !== 'single' && row.type !== 'multiple') return;
      const target = String(row.answer || '').toUpperCase().replace(/[^A-Z]/g, '');
      if (!target) return;
      gradedCount += 1;
      const raw = answers[row.id];
      const userText = Array.isArray(raw) ? raw.join('') : String(raw || '');
      const normalized = userText.toUpperCase().replace(/[^A-Z]/g, '').split('').sort().join('');
      if (normalized && normalized === target.split('').sort().join('')) {
        correctCount += 1;
      } else if (userText.trim()) {
        wrong.push({
          questionId: row.id,
          userAnswer: userText,
          correctAnswer: String(row.answer || ''),
          paperId: row.paper_id || null,
        });
      }
    });
    return { correctCount, gradedCount, wrong };
  }

  function learnSubmit(body = {}) {
    const answers = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const ids = Object.keys(answers).slice(0, 100);
    if (!ids.length) throw createError('E_BAD_REQUEST', '缺少作答内容');
    const db = requireDb();
    const rows = db.getQuestionsByIds(ids) || [];
    if (!rows.length) throw createError('E_QUESTION_NOT_FOUND', '题目不存在');

    const { correctCount, gradedCount, wrong } = gradeKnowledgeAnswers(rows, answers);
    const accuracy = gradedCount > 0 ? Math.round((correctCount / gradedCount) * 100) : 0;
    const now = new Date().toISOString();
    const record = {
      id: `mobile_k_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      paperId: rows[0].paper_id || null,
      category: body.category || rows[0].category || null,
      subCategory: body.subCategory || rows[0].sub_category || null,
      startTime: body.startTime || now,
      endTime: now,
      duration: Math.max(0, Number(body.duration) || 0),
      status: 'completed',
      answers,
      correctCount,
      totalCount: rows.length,
      accuracy,
      score: accuracy,
      meta: {
        source: 'mobile-knowledge',
        questionIds: ids,
        knowledge: {
          chapter: String(body.chapter || ''),
          point: String(body.point || ''),
        },
      },
    };
    db.savePracticeRecord(record);

    let wrongAdded = 0;
    wrong.forEach((item) => {
      try {
        db.addWrongQuestion(item.questionId, item.paperId, item.userAnswer, item.correctAnswer, null);
        wrongAdded += 1;
      } catch { /* 单题收录失败不影响本次判分 */ }
    });

    return {
      id: record.id,
      correctCount,
      gradedCount,
      totalCount: rows.length,
      accuracy,
      wrongAdded,
    };
  }

  function learnGraph() {
    const data = requireDb().getKnowledgeGraph() || {};
    return {
      configured: Boolean(data.configured),
      tree: Array.isArray(data.tree) ? data.tree.map(simplifyGraphNode) : [],
    };
  }

  function learnOverview() {
    const db = requireDb();
    const practice = db.getPracticeStats() || {};
    const categories = (db.getCategoryStats() || []).map((item) => ({
      category: item.category,
      label: item.label || item.category,
      isCustom: Boolean(item.isCustom),
      total: Number(item.total) || 0,
      done: Number(item.done) || 0,
      accuracy: Number(item.accuracy) || 0,
      notes: Number(item.notes) || 0,
    }));
    const stats = getStats({ days: 7 });
    return {
      practice: {
        totalQuestions: Number(practice.totalQuestions) || 0,
        totalDone: Number(practice.totalDone) || 0,
        wrongCount: Number(practice.wrongCount) || 0,
        accuracy: Number(practice.accuracy) || 0,
      },
      categories,
      today: stats.today,
      streak: stats.streak,
      daily: stats.daily,
    };
  }

  function getStats(query = {}) {

    const db = requireDb();
    const days = Math.min(Math.max(Number(query.days) || 7, 1), 30);
    const today = db.getTodayStats() || {};
    const total = Number(today.total) || 0;
    const correct = Number(today.correct) || 0;
    const daily = (db.getDailyStats(days) || []).map((day) => {
      const dayTotal = Number(day.total) || 0;
      return {
        date: day.date || '',
        sessions: Number(day.sessions) || 0,
        total: dayTotal,
        correct: Number(day.correct) || 0,
        accuracy: dayTotal > 0 ? Math.round((Number(day.correct) || 0) / dayTotal * 100) : 0,
        minutes: Math.round((Number(day.duration) || 0) / 60),
      };
    });
    return {
      today: {
        sessions: Number(today.sessions) || 0,
        total,
        correct,
        accuracy: total > 0 ? Math.round((correct / total) * 100) : 0,
        minutes: Number(today.duration) || 0,
      },
      streak: Number(db.getStreakDays()) || 0,
      daily,
    };
  }

  function listNotes(query = {}) {
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);
    const data = requireDb().getNotes({ limit, offset }) || { items: [], total: 0 };
    return {
      total: Number(data.total) || 0,
      items: (data.items || []).map((note) => ({
        id: note.id,
        title: note.title || '',
        preview: String(note.content || '').replace(/\s+/g, ' ').slice(0, 120),
        updatedAt: note.updatedAt || '',
        tags: Array.isArray(note.tags) ? note.tags : [],
      })),
    };
  }

  function getNote(id) {
    const note = requireDb().getNote(String(id || ''));
    if (!note) throw createError('E_NOTE_NOT_FOUND', '笔记不存在');
    return {
      id: note.id,
      title: note.title || '',
      content: note.content || '',
      tags: Array.isArray(note.tags) ? note.tags : [],
      updatedAt: note.updatedAt || '',
    };
  }

  function searchNotes(body = {}) {
    const keyword = String(body.keyword || '').trim().slice(0, 100);
    const db = requireDb();
    const result = db.searchNotes(keyword, {
      limit: Math.min(Math.max(Number(body.limit) || 100, 1), 200),
      tag: body.tag || undefined,
    }) || { items: [], total: 0 };
    return {
      total: Number(result.total) || 0,
      items: (result.items || []).map((note) => ({
        id: note.id,
        title: note.title || '',
        snippet: String(note.snippet || note.content || '').replace(/\s+/g, ' ').slice(0, 160),
        pinned: Boolean(note.pinned),
        tags: Array.isArray(note.tags) ? note.tags : [],
        subjectId: note.subjectId || null,
        updatedAt: note.updatedAt || '',
      })),
    };
  }

  function noteTree() {
    const db = requireDb();
    const subjectManager = require('../subjectManager.js');
    const tree = db.buildNoteTree(subjectManager.getSubjects());
    // 树里只需要骨架：学科 → 分组(清单/学科笔记/答疑) → 模块 → 笔记标题
    return {
      subjects: (tree?.subjects || []).map((entry) => ({
        id: entry.id,
        name: entry.name,
        noteCount: (entry.notes || []).length,
      })),
    };
  }

  function noteTags() {
    return { tags: requireDb().getNoteTags() || [] };
  }

  function removeNote(body = {}) {
    const id = String(body.id || '');
    if (!id) throw createError('E_BAD_REQUEST', '缺少笔记 id');
    const result = requireDb().deleteNote(id);
    if (!result || result.ok === false) throw createError('E_NOTE_NOT_FOUND', '笔记不存在');
    return { ok: true, id };
  }

  function updateNote(body = {}) {
    const id = String(body.id || '');
    if (!id) throw createError('E_BAD_REQUEST', '缺少笔记 id');
    const db = requireDb();
    // 字段存在性协议：仅在传入 content 时才改正文，避免「只切置顶」时把正文清空
    if (body.content !== undefined) {
      const content = String(body.content ?? '');
      if (content.length > 200000) throw createError('E_BAD_REQUEST', '笔记内容过长');
      try {
        db.updateNoteContent(id, content);
      } catch (error) {
        // 内容未变化时 updateNoteContent 会抛「没有变化」，对调用方视为保存成功
        if (!/没有变化/.test(String(error?.message || ''))) throw error;
      }
    }
    // 平板端置顶开关：pinned 显式传入时才更新，未传则保持原值（字段存在性协议）
    if (body.pinned !== undefined) {
      db.saveNote({ id, pinned: Boolean(body.pinned) });
    }
    return getNote(id);
  }

  function listTodos() {
    const data = requireDb().getDailyTodos() || {};
    return {
      date: data.date || '',
      summary: data.summary || {},
      overdue: (data.overdue || []).map(toTodoItem),
      items: (data.items || []).map(toTodoItem),
    };
  }

  function toggleTodo(body = {}) {
    const id = String(body.id || '');
    if (!id) throw createError('E_BAD_REQUEST', '缺少待办 id');
    const done = body.status === 'done';
    const row = requireDb().updateTodoInstance(done
      ? { id, status: 'done' }
      : { id, status: 'todo', progress: 0 });
    return { item: toTodoItem(row) };
  }

  const ASSET_PREFIX_RE = /openexam-asset:\/\/question-assets\//gi;

  function rewriteAssets(value) {
    return String(value || '').replace(ASSET_PREFIX_RE, 'asset/');
  }

  function toPaper(row) {
    return {
      id: row.id,
      title: row.title || '',
      type: row.type || '',
      year: row.year || '',
      province: row.province || '',
      subjectId: row.subject_id || '',
      category: row.category || '',
      questionCount: Number(row.actual_question_count ?? row.question_count ?? 0),
      missingAnswerCount: Number(row.missing_answer_count || 0),
      createdAt: row.created_at || '',
    };
  }

  function listPapers() {
    const rows = requireDb().getPapers() || [];
    return { items: rows.map(toPaper) };
  }

  function toQuestion(question) {
    const options = Array.isArray(question.options)
      ? question.options.map((option) => ({
        key: String(option?.key || ''),
        text: rewriteAssets(option?.value ?? option?.text ?? ''),
      }))
      : [];
    const answerImages = Array.isArray(question.answerImages)
      ? question.answerImages.map(rewriteAssets).filter(Boolean)
      : [];
    return {
      id: question.id,
      type: question.type || 'single',
      order: Number(question.order_num) || 0,
      content: rewriteAssets(question.content_html || question.content || ''),
      material: rewriteAssets(question.material_html || ''),
      options,
      answer: rewriteAssets(question.answer || ''),
      analysis: rewriteAssets(question.analysis_html || question.analysis || ''),
      answerImages,
      hasMaterial: Boolean(question.has_material),
    };
  }

  function getPaperQuestions(query = {}) {
    const paperId = String(query.paperId || '');
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    const limit = Number(query.limit);
    const rows = requireDb().getQuestionsByPaperId(paperId, limit > 0 ? limit : undefined) || [];
    return { paperId, items: rows.map(toQuestion) };
  }

  function savePractice(body = {}) {
    const paperId = String(body.paperId || '');
    if (!paperId) throw createError('E_BAD_REQUEST', '缺少试卷 id');
    const totalCount = Math.max(0, Number(body.totalCount) || 0);
    const correctCount = Math.max(0, Number(body.correctCount) || 0);
    const answered = body.answers && typeof body.answers === 'object' ? body.answers : {};
    const now = new Date().toISOString();
    const record = {
      id: String(body.id || `mobile_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`),
      paperId,
      category: body.category || null,
      subCategory: body.subCategory || null,
      startTime: body.startTime || now,
      endTime: body.endTime || now,
      duration: Math.max(0, Number(body.duration) || 0),
      status: 'completed',
      answers: answered,
      correctCount: Math.min(correctCount, totalCount),
      totalCount,
      accuracy: Math.max(0, Math.min(100, Number(body.accuracy) || 0)),
      score: Math.max(0, Math.min(100, Number(body.score) || Number(body.accuracy) || 0)),
      meta: { source: 'mobile', ...(body.meta && typeof body.meta === 'object' ? body.meta : {}) },
    };
    requireDb().savePracticeRecord(record);
    return {
      id: record.id,
      correctCount: record.correctCount,
      totalCount: record.totalCount,
      accuracy: record.accuracy,
    };
  }

  function collectWrong(body = {}) {
    const paperId = String(body.paperId || '');
    const items = Array.isArray(body.items) ? body.items : [];
    if (!paperId || !items.length) return { added: 0 };
    const db = requireDb();
    let added = 0;
    for (const item of items) {
      const questionId = String(item.questionId || '');
      if (!questionId) continue;
      const question = typeof db.readQuestionById === 'function' ? db.readQuestionById(questionId) : null;
      const correctAnswer = item.correctAnswer != null
        ? String(item.correctAnswer)
        : String(question?.answer || '');
      const rawUser = item.userAnswer;
      const userAnswer = Array.isArray(rawUser) ? rawUser.join('') : String(rawUser || '');
      db.addWrongQuestion(questionId, paperId, userAnswer, correctAnswer, null);
      added += 1;
    }
    return { added };
  }

  return {
    ping,
    health,
    listDecks,
    listCards,
    getCard,
    getQuiz,
    submitReview,
    recordTyping,
    setCardStar,
    updateCard,
    listExamples,
    generateCardExample,
    classifyCardByAI,
    breakCardSentence,
    cardRelationTree,
    cardTreeEnrich,
    promoteExtensionCard,
    getCardNote,
    setCardNote,
    overrideCardRating,
    undoCardRating,
    listCardRecommends,
    removeCardExample,
    updateCardExample,
    addCardExample,
    generateCardRecommends,
    confirmCardRecommend,
    editCardRecommend,
    removeCardRecommend,
    searchNotes,
    noteTree,
    noteTags,
    removeNote,
    importWords,
    listPaperSentences,
    parseSentence,
    gradeSentence,
    paperOverview,
    paperBlock,
    paperReviewList,
    paperReviewUpdate,
    paperReExtract,
    paperMarkAdd,
    paperMarkRemove,
    paperMarkRevert,
    paperMarkInfo,
    paperMarkedWords,
    paperWordEnrich,
    paperMarkAddToDeck,
    paperSentenceMark,
    paperSentencesList,
    paperSentenceZhSave,
    paperPracticeOpen,
    paperPracticeNext,
    paperPracticeSubmit,
    paperPracticeSkip,
    paperPracticeClose,
    paperAnswers,
    paperRecommendGenerate,
    importAiExtract,
    importAiCommit,
    listCardTags,
    listCategoryStats,
    removeCard,
    listWrongCards,
    resetWrongCount,
    listEnglishPapers,
    getEnglishPaper,
    startQuizSession,
    submitQuizAnswer,
    skipQuizQuestion,
    finishQuizSession,
    resumeQuizSession,
    quizCoverage,
    wordInfo,
    todayReview,
    listWrong,
    listWrongCategories,
    reviewWrong,
    addWrongToToday,
    aiChat,
    aiGenerate,
    aiSavePaper,
    listWritingTemplates,
    listWritingMarks,
    addWritingWord,
    removeWritingWord,
    importWritingTemplate,
    deleteWritingTemplate,
    parseWritingTemplate,
    autoImportWriting,
    extractWritingDocx,
listMobilePlugins,
    runPluginAction,
    learnGraph,
    learnOverview,
    knowledgeQuestions,
    learnSubmit,
    getStats,
    desktopInvoke,
    listNotes,
    getNote,
    updateNote,
    listTodos,
    toggleTodo,
    listPapers,
    getPaperQuestions,
    savePractice,
    collectWrong,
  };
}

module.exports = { INTEROP_SCHEMA_VERSION, createError, createHandlers };
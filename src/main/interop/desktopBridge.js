'use strict';
/**
 * 平板复用桌面整套英语 UI：把桌面端 preload 暴露的 `window.openexam.translationReview`
 * 完整方法面（含 paper / quiz / writing / template / rating / note / tree / sentence）
 * 原样桥接到互通层，保持与桌面 IPC 完全一致的返回形状。
 *
 * 设计要点：
 * - 直接复用与桌面 main.js 相同的服务单例，数据同源，返回形状与桌面逐字节对齐。
 * - 仅在「当前环境缺少「文件选择对话框」等桌面能力」时做安全降级（返回 canceled / ok）。
 */

const practiceService = require('../english/practice/practiceService.js');
const templateService = require('../english/practice/templateService.js');
const ratingService = require('../english/practice/ratingService.js');
const noteService = require('../english/practice/noteService.js');
const treeService = require('../english/practice/treeService.js');
const sentenceService = require('../english/practice/sentenceService.js');
const quizSession = require('../english/practice/quizSession.js');
const speech = require('../english/speech.js');
const viewPositionStore = require('../english/viewPositionStore.js');
const writingService = require('../english/writing/service.js');
const ime = require('../english/writing/ime.js');

const paperService = require('../english/paper/papers.js');
const importService = require('../english/paper/importService.js');
const reader = require('../english/paper/reader.js');
const decks = require('../english/paper/decks.js');
const marks = require('../english/paper/marks.js');
const sentences = require('../english/paper/sentences.js');
const paperPractice = require('../english/paper/practice.js');
const examples = require('../english/paper/examples.js');
const recommend = require('../english/paper/recommend.js');
const enrich = require('../english/paper/enrich.js');
const dict = require('../english/paper/dict.js');
const answerImport = require('../english/paper/answerImport.js');
const aiImport = require('../english/phrase/aiImport.js');
const subjectManager = require('../subjectManager.js');
const subjectTextbook = require('../subjectTextbook.js');
const noteTutor = require('../noteTutor.js');
const noteAssets = require('../noteAssets.js');
const obsidianSync = require('../obsidian/index.js');
// IPC handler 直通注册表（main.js 顶部 installCapture 捕获全部 ipcMain.handle）
const ipcRegistry = require('./ipcRegistry.js');

function createDesktopBridge({ translationReview, database, getAISettings, aiComplete } = {}) {
  function requireTR() {
    if (!translationReview) {
      const error = new Error('英语数据域未就绪');
      error.code = 'E_INTEROP_NO_DATA';
      throw error;
    }
    return translationReview;
  }

  const getDb = () => requireTR().getPracticeDb();
  const getSettings = () => (typeof getAISettings === 'function' ? getAISettings() : null);
  const aiStatus = (settings) => {
    const s = settings || getSettings();
    const hasKey = Boolean(s && (s.apiKey
      || (s.aiRoles && Object.values(s.aiRoles).some((role) => role && role.apiKey))));
    return { available: hasKey, message: hasKey ? '' : '尚未配置 AI' };
  };
  // 服务层以单参 (options) 调用 aiComplete，这里适配互通层双参签名
  const aiCompleteOpts = (options) => aiComplete(getSettings(), options);

  // 与 main.js 一致：装配所有子服务（模块单例，attach 幂等）
  practiceService.attach({
    getDb,
    listPracticeCards: (options) => requireTR().listPracticeCards(options),
    getPracticeCard: (cardId) => requireTR().getPracticeCard(cardId),
    listQuizPool: (options) => requireTR().listQuizPool(options),
    countOpenCardSessions: () => requireTR().countOpenCardSessions(),
  });
  templateService.attach({ getDb });
  ratingService.attach({ getDb });
  noteService.attach({ getDb });
  treeService.attach({ getDb, aiStatus, aiComplete: aiCompleteOpts });
  sentenceService.attach({ getDb, getSettings, aiStatus, aiComplete: aiCompleteOpts });
  importService.attach({ getDb });
  reader.attach({ getDb });
  decks.attach({ getDb });
  marks.attach({ getDb });
  paperPractice.attach({ getDb, getSettings, aiStatus, aiComplete: aiCompleteOpts });
  examples.attach({ getDb, getSettings, aiStatus, aiComplete: aiCompleteOpts });
  sentences.attach({ getDb, getSettings, aiStatus, aiComplete: aiCompleteOpts });
  recommend.attach({ getDb, getSettings, aiStatus, aiComplete: aiCompleteOpts });
  enrich.attach({ getDb, getSettings, aiStatus, aiComplete: aiCompleteOpts });
  answerImport.attach({ getDb });
  aiImport.attach({ getDb });
  writingService.attach({ getDb, getSettings, aiStatus, aiComplete: aiCompleteOpts });
  speech.attach({ getDb, getSettings });
  viewPositionStore.attach({ getDb });
  try {
    // 重要：subjectManager 是全局单例，其内部 db 必须是主库的「原始 better-sqlite3 连接」。
    // 桌面启动时由 studyPlan.initStudyPlan(db) 用原始连接初始化；这里若直接传数据库包装对象
    // （只有 getNotes/buildNoteTree 等方法、没有 exec/prepare），会把单例的 db 覆盖成不可用对象，
    // 导致开启互通后「桌面端和移动端都读不到学科/笔记」。
    // 因此优先取 database.getDatabase() 的原始连接，且仅在具备 prepare 能力时才初始化。
    const conn = typeof database?.getDatabase === 'function' ? database.getDatabase() : database;
    if (conn && typeof conn.prepare === 'function') subjectManager.initSubjects(conn);
  } catch { /* 忽略 */ }

  // {ok:false,code,message} 透传；否则包成 {ok:true,data}，与 paper/ipc、writing/ipc 一致
  async function wrap(fn, payload) {
    try {
      const data = await fn(payload || {});
      if (data && data.ok === false) {
        return { ok: false, code: data.code || 'E-DESKTOP-500', message: data.message || '' };
      }
      return { ok: true, data };
    } catch (error) {
      return { ok: false, code: error?.code || 'E-DESKTOP-500', message: error?.message || '操作失败' };
    }
  }
  const W = (fn) => (payload) => wrap(fn, payload);

  function paperMarkAdd(payload = {}) {
    const data = marks.addMark(payload);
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

  function paperWordInfo(payload = {}) {
    const word = String(payload?.word || '').trim();
    const hit = dict.lookupPhonetic(word);
    const gloss = dict.translate(word);
    const format = (value) => `/${String(value || '').replace(/'/g, 'ˈ').replace(/:/g, 'ː').replace(/ә/g, 'ə')}/`;
    let phoneticDisplay = hit?.p ? format(hit.p) : '';
    if (!phoneticDisplay) {
      const tokens = word.split(/\s+/).filter(Boolean);
      if (tokens.length > 1) {
        phoneticDisplay = tokens.map((token) => {
          const clean = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
          const tokenHit = clean ? dict.lookupPhonetic(clean) : null;
          return tokenHit?.p ? `${token} ${format(tokenHit.p)}` : '';
        }).filter(Boolean).join(' · ');
      }
    }
    return {
      ok: true,
      word,
      phonetic: hit?.p || '',
      phoneticDisplay,
      pos: hit?.pos || '',
      translation: gloss?.translation || '',
      roots: dict.morphology(word),
    };
  }

  // 顶层 translation:* 原始返回（与 main.js 完全一致，不额外包裹）
  const RAW = {
    listDecks: () => requireTR().listDecks(),
    listTags: (p) => requireTR().listTags(p || {}),
    listCards: (p) => requireTR().listCards(p || {}),
    listCardsPage: (p) => requireTR().listCardsPage(p || {}),
    getQueue: (p) => requireTR().getQueue(p || {}),
    getStats: () => requireTR().getStats(),
    submitReview: (p) => requireTR().submitReview(p || {}),
    getWrongBook: () => requireTR().getWrongBook(),
    resetWrongCount: (p) => requireTR().resetWrongCount(p || {}),
    getCategoryStats: () => requireTR().getCategoryStats(),
    setCategory: (p) => requireTR().setCardCategory(p || {}),
    setStar: (p) => requireTR().setCardStar(p || {}),
    setMastered: (p) => requireTR().setCardMastered(p || {}),
    updateCard: (p) => requireTR().updateCard(p || {}),
    deleteCard: (p) => requireTR().deleteCard(p || {}),
    deleteDeck: (p) => requireTR().deleteDeck(p || {}),
    reclassify: () => requireTR().reclassifyCards(),
    aiStatus: () => requireTR().aiStatus(),
    aiEnrich: (p) => requireTR().aiEnrichBatch(p?.batchId),
    candidates: (p) => requireTR().listCandidates(p || {}),
    confirmCandidates: (p) => requireTR().confirmCandidates(p || {}),
    rebuild: (p) => requireTR().rebuildLibrary(p || {}),
    resetSubject: (subject) => requireTR().resetSubject(subject),
    // 「观看单词」停留位置：读写与桌面同一份共享记忆
    getViewPosition: () => viewPositionStore.get(),
    setViewPosition: (value) => viewPositionStore.set(value),
    // 平板无系统文件对话框，走 AI 粘贴导入或返回取消
    importFile: () => ({ canceled: true }),
    importPath: () => ({ canceled: true }),
  };

  const TABLE = {
    // ---- template / rating / note / tree / sentence（原始返回）----
    'template.list': (p) => templateService.listTemplates(p || {}),
    'template.save': (p) => templateService.saveTemplate(p || {}),
    'template.archive': (p) => templateService.archiveTemplate(p || {}),
    'template.preview': (p) => templateService.previewApply(p || {}),
    'template.apply': (p) => templateService.applyTemplate(p || {}),
    'template.rollback': (p) => templateService.rollbackApply(p || {}),
    'rating.override': (p) => ratingService.overrideRating(p || {}),
    'rating.undo': (p) => ratingService.undoOverride(p || {}),
    'rating.stats': (p) => ratingService.getOverrideStats(p || {}),
    'note.set': (p) => noteService.setNote(p || {}),
    'note.get': (p) => noteService.getNote(p || {}),
    'note.orphans': (p) => noteService.listOrphans(p || {}),
    'note.claim': (p) => noteService.claimOrphan(p || {}),
    'tree.get': (p) => treeService.getRelations(p || {}),
    'tree.enrich': (p) => treeService.enrich(p || {}),
    'card.promote': (p) => treeService.promoteExtension(p || {}),
    'sentence.breakdown': (p) => sentenceService.breakdown(p || {}),
    'sentence.breakdownText': (p) => sentenceService.breakdownText(p || {}),

    // ---- 错题本（db.* 与桌面 main.js 一致，返回原始数据）----
    'db.getWrongQuestions': (p) => database.getWrongQuestions(p || {}),
    'db.getWrongQuestionById': (p) => database.getWrongQuestionById(p?.id),
    'db.reviewWrongQuestion': (p) => database.reviewWrongQuestion(p?.id || p?.questionId, p?.outcome),
    'db.removeWrongQuestion': (p) => database.removeWrongQuestion(p || ''),
    'db.updateWrongQuestionTaxonomy': (p) => database.updateWrongQuestionTaxonomy(p || {}),
    'db.saveCustomWrongQuestion': (p) => database.saveCustomWrongQuestion(p || {}),
    'db.addWrongQuestion': (p) => database.addWrongQuestion(p?.questionId, p?.paperId, p?.userAnswer, p?.correctAnswer, p?.snapshot || null),
    'review.addToday': (p) => database.addWrongQuestionToTodayReview(p?.id),
    'review.getTodayQueue': () => database.getTodayReviewQueue(),

    // ---- 分析报告（db.* 与桌面 main.js 一致）----
    'db.getPracticeStats': () => database.getPracticeStats(),
    'db.getCategoryStats': () => database.getCategoryStats(),
    'db.getSmartRecommend': (p) => database.getSmartRecommend(p || {}),

    // ---- practice（{ok，data} 包裹）----
    'practice.open': W((p) => practiceService.openPracticeSession(p)),
    'practice.question': W((p) => practiceService.getPracticeQuestion(p)),
    'practice.submit': W((p) => practiceService.submitPractice(p)),
    'practice.skip': W((p) => practiceService.skipPractice(p)),
    'practice.close': W((p) => practiceService.closePractice(p)),
    'practice.stats': W((p) => practiceService.getPracticeStats(p)),
    'practice.exportCsv': W((p) => practiceService.exportPracticeCsv(p)),

    // ---- quiz（{ok，data} 包裹，与 paper/ipc 一致）----
    'quiz.start': W((p) => quizSession.startSession(p || {})),
    'quiz.coverage': W((p) => quizSession.coverage((p && p.scope) || {})),
    'quiz.submit': W((p) => quizSession.submitAnswer(p || {})),
    'quiz.skip': W((p) => quizSession.skipQuestion(p || {})),
    'quiz.finish': W((p) => quizSession.finishSession(p || {})),
    'quiz.abandon': W((p) => quizSession.abandonSession(p || {})),
    'quiz.resume': W(() => quizSession.resumeSession()),
    'quiz.recordTyping': W((p) => quizSession.recordTyping(p || {})),
    'quiz.listTyped': W((p) => quizSession.listTypedCards(p || {})),

    // ---- paper：main.js 原始返回 ----
    'paper.list': () => paperService.listPapers(),
    'paper.get': (p) => paperService.getPaper(p || {}),
    'paper.remove': (p) => paperService.deletePaper(p || {}),
    'paper.addMark': (p) => paperService.addMark(p || {}),
    'paper.removeMark': (p) => paperService.removeMark(p || {}),
    'paper.addToDeck': (p) => paperService.addMarkToDeck(p || {}),
    'paper.importFile': () => ({ canceled: true }),
    'paper.answerImport': () => ({ canceled: true }),

    // ---- paper：阅读 / 标记 / 例句 / 推荐 / 句子 / 练习（{ok，data} 包裹）----
    'paper.overview': W((p) => reader.overview(p)),
    'paper.block': W((p) => reader.block(p)),
    'paper.openAt': W((p) => reader.openAt(p)),
    'paper.reviewList': W((p) => reader.reviewList(p)),
    'paper.reviewUpdate': W((p) => reader.reviewUpdate(p)),
    'paper.reExtract': W((p) => importService.reExtract(p)),
    'paper.markAdd': W((p) => paperMarkAdd(p)),
    'paper.markRemove': W((p) => marks.removeMark(p)),
    'paper.markRevert': W((p) => marks.revertMark(p)),
    'paper.markInfo': W((p) => marks.markInfo(p)),
    'paper.markedWords': W(() => marks.markedWords()),
    'paper.wordInfo': W((p) => paperWordInfo(p)),
    'paper.wordEnrich': W((p) => enrich.enrichWord(p)),
    'paper.markAddToDeck': W((p) => marks.addMarkToDeck(p)),
    'paper.sentenceMark': W((p) => marks.sentenceMark(p)),
    'paper.sentences': W((p) => sentences.list(p)),
    'paper.sentenceZhSave': W((p) => sentences.zhManual(p.sentenceId, p.zh)),
    'paper.sentenceDelete': W((p) => sentences.softDelete(p.sentenceId)),
    'paper.sentenceParse': W((p) => sentences.parse(p)),
    'paper.sentenceStatus': W((p) => sentences.parseStatus(p)),
    'paper.sentenceGrade': W((p) => sentences.gradeTranslation(p || {})),
    'paper.practiceOpen': W((p) => paperPractice.openSession(p)),
    'paper.practiceNext': W((p) => paperPractice.next(p)),
    'paper.practiceSubmit': W((p) => paperPractice.submit(p)),
    'paper.practiceSkip': W((p) => paperPractice.skip(p)),
    'paper.practiceClose': W((p) => paperPractice.close(p)),
    'paper.practiceStats': W((p) => paperPractice.stats(p)),
    'paper.rename': W((p) => decks.renamePaper(p)),
    'paper.deckEnsure': W((p) => ({ ok: true, deck: decks.ensureForPaper(p.paperId) })),
    'paper.deckRemove': W((p) => decks.removeDeck(p)),
    'paper.deckSplitPreview': W((p) => decks.splitPreview(p)),
    'paper.deckSplitApply': W((p) => decks.splitApply(p)),
    'paper.deckSplitRollback': W((p) => decks.splitRollback(p)),
    'paper.deckSplitBatches': W((p) => decks.splitBatches(p)),
    'paper.exampleList': W((p) => examples.list(p)),
    'paper.exampleLink': W((p) => examples.link(p)),
    'paper.exampleDelete': W((p) => examples.remove(p)),
    'paper.exampleUpdate': W((p) => examples.updateExample(p)),
    'paper.exampleAdd': W((p) => examples.addExample(p)),
    'paper.exampleSuggest': W((p) => examples.suggestAlt(p)),
    'paper.exampleGenerate': W((p) => examples.generateExample(p || {})),
    'paper.exampleCategory': W((p) => examples.suggestCategory(p || {})),
    'paper.recommendGenerate': W((p) => recommend.generate(p)),
    'paper.recommendList': W((p) => recommend.list(p)),
    'paper.recommendConfirm': W((p) => recommend.confirm(p)),
    'paper.recommendEdit': W((p) => recommend.edit(p)),
    'paper.recommendDelete': W((p) => recommend.remove(p)),
    'paper.recommendAdd': W((p) => recommend.add(p)),
    'paper.importAiExtract': W((p) => aiImport.extractDrafts({
      text: p?.text,
      aiComplete: aiCompleteOpts,
      aiStatus,
      settings: getSettings(),
    })),
    'paper.importAiCommit': W((p) => aiImport.commitDrafts({
      drafts: p?.drafts,
      deckName: p?.deckName || 'AI 导入',
      onlyReady: p?.onlyReady !== false,
    })),
    'paper.answers': W((p) => answerImport.getAnswers(p || {})),
    'paper.exampleRepair': W((p) => answerImport.exampleRepair(p || {})),
    // ---- 发音（{ok，data} 包裹，与 paper/ipc 的 english:speech:speak 一致）----
    'english.speech.speak': W((p) => speech.speak(p || {})),

    // ---- 我的科目（科目管理）----
    'subject.save': (p) => subjectManager.saveSubject(p || {}),
    'subject.list': () => subjectManager.getSubjects(),
    'subject.get': (p) => subjectManager.getSubject(p?.id),
    'subject.stats': (p) => subjectManager.getSubjectStats(p?.id),
    'subject.remove': (p) => subjectManager.deleteSubject(p?.id),
    'subject.textbookPage': () => ({ ok: true, data: null }),
    'subject.saveTextbook': () => ({ ok: true, data: null }),
    'subject.saveTextbookPage': () => ({ ok: true, data: null }),
    'subject.saveTextbookPageImage': () => ({ ok: true, data: null }),
    'subject.saveTextbookFigures': () => ({ ok: true, data: null }),
    'subject.mineruDetect': () => ({ available: false }),
    'subject.parseTextbookLocal': () => ({ ok: false }),
    'subject.textbookProgress': () => ({}),
    'subject.failTextbook': () => ({ ok: true }),
    'subject.resetTextbook': () => ({ ok: true }),
    'subject.generateInventory': () => ({ ok: true, data: null }),
    'subject.planInventory': () => ({ ok: true, data: null }),
    'subject.chapterStructure': () => ({ ok: true, data: null }),
    'subject.saveChapterStructure': () => ({ ok: true, data: null }),
    'subject.rebuildChapterStructure': () => ({ ok: true, data: null }),
    'subject.generateQuestions': () => ({ ok: true, data: null }),

    // ---- writing（{ok，data} 包裹，与 writing/ipc 一致）----
    'writing.addWord': W((p) => writingService.addWord(p || {})),
    'writing.addWordAuto': W((p) => writingService.addWordAuto(p || {})),
    'writing.addToDeck': W((p) => writingService.addMarkToDeck(p || {})),
    'writing.marks': W(() => writingService.listMarks()),
    'writing.removeWord': W((p) => writingService.removeWord(p || {})),
    'writing.listTemplates': W(() => writingService.listTemplates()),
    'writing.importTemplate': W((p) => writingService.importTemplate(p || {})),
    'writing.deleteTemplate': W((p) => writingService.deleteTemplate(p || {})),
    'writing.parseTemplate': W((p) => writingService.parseTemplateText(p || {})),
    'writing.autoImport': W((p) => writingService.autoImport(p || {})),
    'writing.extractDocx': W((p) => writingService.extractDocxText(p || {})),
    'writing.importMaterial': W((p) => writingService.importMaterial(p || {})),
    'writing.importCollocations': W((p) => writingService.importCollocations(p || {})),
    'writing.forceEnglishIme': W(() => ime.forceEnglishIme()),

    // ---- note（{items,...} 或原始，与 main.js 一致）----
    'note.save': (p) => database.saveNote(p || {}),
    'note.saveBatch': (p) => database.saveBatchNotes(p || {}),
    'note.list': (p) => database.getNotes(p || {}),
    'note.get': (p) => database.getNote(p?.id ?? p),
    'note.remove': (p) => database.deleteNote(p?.id ?? p),
    'note.search': (p) => database.searchNotes(p?.keyword, p?.options || {}),
    'note.tags': () => database.getNoteTags(),
    'note.tree': () => database.buildNoteTree(subjectManager.getSubjects()),
    'note.candidates': (p) => {
      const ne = require('../noteEditor.js');
      return { success: true, items: ne.listNoteCandidates(database, p || {}) };
    },
    'note.planEdit': (p) => {
      const ne = require('../noteEditor.js');
      return { success: true, ...ne.planNoteEdit(database, p || {}) };
    },
    'note.applyEdit': (p) => {
      const ne = require('../noteEditor.js');
      return ne.applyNoteEdit(database, p || {});
    },
    'note.classify': (p) => database.classifyNote(p || {}),
    'note.tutor': (p) => noteTutor.tutorNote(p || {}),
    'note.addImage': (p) => noteAssets.saveImage(p || {}),
    'note.removeImage': (p) => noteAssets.removeImage(p || {}),
    'note.solveFigure': (p) => require('../noteFigures.js').solveNoteFigure(p || {}),

    // ---- obsidian（{success,...}，与 main.js 一致）----
    'obsidian.status': () => obsidianSync.status(),
    'obsidian.sync': () => {
      try { return { success: true, ...obsidianSync.refresh({ mindmap: true }) }; }
      catch (e) { return { success: false, error: e.message }; }
    },
    'obsidian.refresh': () => {
      try { return { success: true, ...obsidianSync.refresh() }; }
      catch (e) { return { success: false, error: e.message }; }
    },
    'obsidian.mindmap': () => {
      try { return { success: true, ...obsidianSync.refresh({ pull: false }) }; }
      catch (e) { return { success: false, error: e.message }; }
    },
    'obsidian.openNote': async (p) => {
      const { shell } = require('electron');
      const info = obsidianSync.resolveNoteFile(p?.id);
      if (!info.ok) return { success: false, error: info.error };
      try {
        const err = await shell.openPath(info.absolute);
        return err ? { success: false, error: err } : { success: true, file: info.file };
      } catch (e) { return { success: false, error: e.message }; }
    },
    'obsidian.notePath': (p) => {
      const info = obsidianSync.resolveNoteFile(p?.id);
      return info.ok
        ? { success: true, file: info.file, absolute: info.absolute }
        : { success: false, error: info.error };
    },
    'obsidian.openMap': () => ({ success: false, code: 'not-supported', message: '平板端暂不支持打开知识地图' }),
    'obsidian.openVault': async () => {
      const { shell } = require('electron');
      const vaultDir = obsidianSync.resolveVaultDir();
      try { const err = await shell.openPath(vaultDir); return err ? { success: false, error: err } : { success: true }; }
      catch (e) { return { success: false, error: e.message }; }
    },

    // ---- 平板端降级：系统文件对话框/窗口类操作返回取消，与桌面用户点「取消」同形状 ----
    'db.exportBackupFile': () => ({ canceled: true, filePaths: [] }),
    'db.importBackupFile': () => ({ canceled: true, filePaths: [] }),
    'db.exportAllData': () => ({ canceled: true, filePaths: [] }),
    'paper.exportPdf': () => ({ canceled: true, filePaths: [] }),
    'materials.pickFiles': () => ({ canceled: true, filePaths: [] }),
    'materials.pickPrimary': () => ({ canceled: true, filePaths: [] }),
    'storage.chooseDirectory': () => ({ canceled: true, filePaths: [] }),
    'plugins.importFile': () => ({ canceled: true, filePaths: [] }),
    'runtimeEnv.choosePython': () => ({ canceled: true, filePaths: [] }),
    'obsidian.chooseVault': () => ({ canceled: true, filePaths: [] }),

    // ---- 进度/流式事件轮询：假 event.sender 缓冲的 webContents.send 帧从这里下发 ----
    'events.drain': (p) => ({ events: ipcRegistry.drainEvents(p?.channel || '') }),
  };

  // ns.method 与 IPC channel 不是默认规则（ns:method）的映射表
  const CHANNEL_OVERRIDES = {
    'db.addWrongImage': 'wrong:addImage',
    'db.removeWrongImage': 'wrong:removeImage',
    'dailyPractice.getToday': 'daily:get',
    'dailyPractice.ensure': 'daily:ensure',
    'dailyPractice.complete': 'daily:complete',
    'note.remove': 'note:delete',
    'subject.remove': 'subject:delete',
    'translationReview.importFile': 'translation:import',
    'translationReview.importPath': 'translation:importPath',
    'translationReview.getViewPosition': 'translation:viewPositionGet',
    'translationReview.setViewPosition': 'translation:viewPositionSet',
    'translationReview.quiz.start': 'quiz:start',
    'translationReview.quiz.coverage': 'quiz:coverage',
    'translationReview.quiz.submit': 'quiz:submit',
    'translationReview.quiz.skip': 'quiz:skip',
    'translationReview.quiz.finish': 'quiz:finish',
    'translationReview.quiz.abandon': 'quiz:abandon',
    'translationReview.quiz.resume': 'quiz:resume',
    'translationReview.quiz.recordTyping': 'quiz:recordTyping',
    'translationReview.quiz.listTyped': 'quiz:listTyped',
    'translationReview.quiz.match': 'quiz:match',
    'translationReview.setMastered': 'translation:setMastered',
    'analysisWindow.open': 'analysis:openWindow',
    'analysisWindow.getLaunch': 'analysis:launch',
    'analysisWindow.returnToChat': 'analysis:returnToChat',
    'analysisWindow.close': 'analysis:closeWindow',
    'english.readSource': 'english:readSource',
    'english.doctor.check': 'english:doctor',
    'english.doctor.action': 'english:doctor:action',
    'plugins.importFile': 'plugins:import',
    'plugins.importFromPath': 'plugins:importFile',
    'runtimeEnv.getState': 'runtimeEnv:state',
    'aiChat.chat': 'aiChat:chat',
    'paper.remove': 'paper:delete',
    'paper.importFile': 'paper:import',
    'paper.exampleRepair': 'paper:answerExampleRepair',
  };

  function channelFor(key) {
    if (CHANNEL_OVERRIDES[key]) return CHANNEL_OVERRIDES[key];
    return String(key).replace('.', ':');
  }

  async function invoke(method, payload = {}) {
    const key = String(method || '');
    if (RAW[key]) return RAW[key](payload);
    const fn = TABLE[key];
    if (fn) return fn(payload);
    // 兜底：直通主进程已注册的 ipcMain.handle，与桌面 ipcRenderer.invoke 语义一致。
    // 渲染层通用桥用 { __args: [...] } 传位置参数；旧桥直接传对象（handler 双兼容）。
    const args = Array.isArray(payload && payload.__args)
      ? payload.__args
      : (payload && Object.keys(payload).length ? [payload] : []);
    return ipcRegistry.invoke(channelFor(key), ...args);
  }

  return { invoke };
}

module.exports = { createDesktopBridge };

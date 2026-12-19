import { api } from '../api.js';

/**
 * 平板复用桌面整套英语 UI：把桌面 `window.openexam.translationReview` 的完整方法面
 * 安装成基于互通 HTTP 的实现，让复用的桌面 TranslationReview / PaperReader / WritingPane
 * 等组件无需改动即可工作，返回形状与桌面 IPC 完全一致（由主进程 desktopBridge 保证）。
 */

const call = (method, payload) => api.desktopInvoke(method, payload);
const fn = (method) => (arg) => call(method, arg == null ? {} : arg);

function installSpeech(root) {
  const english = root.english || (root.english = {});
  english.doctor = english.doctor || {};
  if (!english.doctor.action) {
    // 平板无桌面端的一键补全进程；静默成功，不阻断主流程
    english.doctor.action = async () => ({ ok: true });
  }
  english.speech = english.speech || {};
  if (!english.speech.speak) {
    // 复用桌面端神经网络发音（msedge-tts）合成，返回 dataUrl 由组件用 <audio> 播放；
    // 合成失败时返回 ok:false，组件自动降级到系统 speechSynthesis。
    english.speech.speak = fn('english.speech.speak');
  }
}

export function installTranslationReviewBridge() {
  if (typeof window === 'undefined') return;
  const root = window.openexam || (window.openexam = {});
  const tr = root.translationReview || (root.translationReview = {});

  // 顶层原始方法
  [
    'listDecks', 'listTags', 'listCards', 'listCardsPage', 'getQueue', 'getStats',
    'submitReview', 'getWrongBook', 'resetWrongCount', 'resetSubject', 'getCategoryStats', 'setCategory',
    'setStar', 'updateCard', 'deleteCard', 'reclassify', 'aiStatus', 'aiEnrich',
    'candidates', 'confirmCandidates', 'rebuild', 'importFile', 'importPath',
    'getViewPosition', 'setViewPosition', 'setMastered',
  ].forEach((name) => { tr[name] = fn(name); });

  tr.template = {
    list: fn('template.list'),
    save: fn('template.save'),
    archive: fn('template.archive'),
    preview: fn('template.preview'),
    apply: fn('template.apply'),
    rollback: fn('template.rollback'),
  };
  tr.rating = {
    override: fn('rating.override'),
    undo: fn('rating.undo'),
    stats: fn('rating.stats'),
  };
  tr.note = {
    set: fn('note.set'),
    get: fn('note.get'),
    orphans: fn('note.orphans'),
    claim: fn('note.claim'),
  };
  tr.tree = { get: fn('tree.get') };
  tr.sentence = {
    breakdown: fn('sentence.breakdown'),
    breakdownText: fn('sentence.breakdownText'),
  };
  tr.practice = {
    open: fn('practice.open'),
    question: fn('practice.question'),
    submit: fn('practice.submit'),
    skip: fn('practice.skip'),
    close: fn('practice.close'),
    stats: fn('practice.stats'),
    exportCsv: fn('practice.exportCsv'),
  };
  tr.quiz = {
    start: fn('quiz.start'),
    coverage: fn('quiz.coverage'),
    submit: fn('quiz.submit'),
    skip: fn('quiz.skip'),
    finish: fn('quiz.finish'),
    abandon: fn('quiz.abandon'),
    resume: fn('quiz.resume'),
    recordTyping: fn('quiz.recordTyping'),
    listTyped: fn('quiz.listTyped'),
    match: fn('quiz.match'),
  };
  tr.paper = {
    importFile: fn('paper.importFile'),
    answerImport: fn('paper.answerImport'),
    list: fn('paper.list'),
    get: fn('paper.get'),
    remove: fn('paper.remove'),
    addMark: fn('paper.addMark'),
    removeMark: fn('paper.removeMark'),
    addToDeck: fn('paper.addToDeck'),
    overview: fn('paper.overview'),
    block: fn('paper.block'),
    openAt: fn('paper.openAt'),
    reviewList: fn('paper.reviewList'),
    reviewUpdate: fn('paper.reviewUpdate'),
    reExtract: fn('paper.reExtract'),
    markAdd: fn('paper.markAdd'),
    markRemove: fn('paper.markRemove'),
    markRevert: fn('paper.markRevert'),
    markInfo: fn('paper.markInfo'),
    markedWords: fn('paper.markedWords'),
    wordInfo: fn('paper.wordInfo'),
    wordEnrich: fn('paper.wordEnrich'),
    markAddToDeck: fn('paper.markAddToDeck'),
    sentenceMark: fn('paper.sentenceMark'),
    sentences: fn('paper.sentences'),
    sentenceZhSave: fn('paper.sentenceZhSave'),
    sentenceDelete: fn('paper.sentenceDelete'),
    sentenceParse: fn('paper.sentenceParse'),
    sentenceStatus: fn('paper.sentenceStatus'),
    sentenceGrade: fn('paper.sentenceGrade'),
    practiceOpen: fn('paper.practiceOpen'),
    practiceNext: fn('paper.practiceNext'),
    practiceSubmit: fn('paper.practiceSubmit'),
    practiceSkip: fn('paper.practiceSkip'),
    practiceClose: fn('paper.practiceClose'),
    practiceStats: fn('paper.practiceStats'),
    rename: fn('paper.rename'),
    deckEnsure: fn('paper.deckEnsure'),
    deckRemove: fn('paper.deckRemove'),
    deckSplitPreview: fn('paper.deckSplitPreview'),
    deckSplitApply: fn('paper.deckSplitApply'),
    deckSplitRollback: fn('paper.deckSplitRollback'),
    deckSplitBatches: fn('paper.deckSplitBatches'),
    exampleList: fn('paper.exampleList'),
    exampleLink: fn('paper.exampleLink'),
    exampleDelete: fn('paper.exampleDelete'),
    exampleUpdate: fn('paper.exampleUpdate'),
    exampleAdd: fn('paper.exampleAdd'),
    exampleSuggest: fn('paper.exampleSuggest'),
    exampleGenerate: fn('paper.exampleGenerate'),
    exampleCategory: fn('paper.exampleCategory'),
    recommendGenerate: fn('paper.recommendGenerate'),
    recommendList: fn('paper.recommendList'),
    recommendConfirm: fn('paper.recommendConfirm'),
    recommendEdit: fn('paper.recommendEdit'),
    recommendDelete: fn('paper.recommendDelete'),
    recommendAdd: fn('paper.recommendAdd'),
    importAiExtract: fn('paper.importAiExtract'),
    importAiCommit: fn('paper.importAiCommit'),
    answers: fn('paper.answers'),
    exampleRepair: fn('paper.exampleRepair'),
  };
  tr.writing = {
    addWord: fn('writing.addWord'),
    addToDeck: fn('writing.addToDeck'),
    marks: fn('writing.marks'),
    removeWord: fn('writing.removeWord'),
    listTemplates: fn('writing.listTemplates'),
    importTemplate: fn('writing.importTemplate'),
    deleteTemplate: fn('writing.deleteTemplate'),
    parseTemplate: fn('writing.parseTemplate'),
    autoImport: fn('writing.autoImport'),
    extractDocx: fn('writing.extractDocx'),
    forceEnglishIme: fn('writing.forceEnglishIme'),
  };

  installSpeech(root);

  const app = root.app || (root.app = {});
  if (!app.openExternal) {
    app.openExternal = (url) => {
      try { window.open(url, '_blank', 'noopener'); } catch { /* 忽略 */ }
    };
  }
  const plugins = root.plugins || (root.plugins = {});
  if (!plugins.detail) plugins.detail = async () => null;
}

export default installTranslationReviewBridge;

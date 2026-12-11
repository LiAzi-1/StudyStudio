'use strict';
/**
 * paper IPC（P1 阅读 + P2 文件夹/标注/句子）：统一 { ok, data } / { ok:false, code, message }。
 * 不注册答案通道。
 */

const importService = require('./importService.js');
const aiImport = require('../phrase/aiImport.js');
const reader = require('./reader.js');
const decks = require('./decks.js');
const marks = require('./marks.js');
const sentences = require('./sentences.js');
const practice = require('./practice.js');
const examples = require('./examples.js');
const recommend = require('./recommend.js');
const enrich = require('./enrich.js');
const dict = require('./dict.js');
const speech = require('../speech.js');
const quizSession = require('../practice/quizSession.js');
const answerImport = require('./answerImport.js');

const CHANNELS = [
  'paper:overview',
  'paper:block',
  'paper:reviewList',
  'paper:reviewUpdate',
  'paper:reExtract',
  'paper:markAdd',
  'paper:markRemove',
  'paper:markRevert',
  'paper:markInfo',
  'paper:markedWords',
  'paper:wordInfo',
  'paper:wordEnrich',
  'paper:markAddToDeck',
  'paper:sentenceMark',
  'paper:sentences',
  'paper:sentenceZhSave',
  'paper:sentenceDelete',
  'paper:sentenceParse',
  'paper:sentenceStatus',
  'paper:sentenceGrade',
  'paper:practiceOpen',
  'paper:practiceNext',
  'paper:practiceSubmit',
  'paper:practiceSkip',
  'paper:practiceClose',
  'paper:practiceStats',
  'paper:rename',
  'paper:deckEnsure',
  'paper:deckRemove',
  'paper:deckSplitPreview',
  'paper:deckSplitApply',
  'paper:deckSplitRollback',
  'paper:deckSplitBatches',
  'paper:exampleList',
  'paper:exampleLink',
  'paper:exampleDelete',
  'paper:exampleUpdate',
  'paper:exampleAdd',
  'paper:exampleSuggest',
  'paper:exampleGenerate',
  'paper:exampleCategory',
  'paper:recommendGenerate',
  'paper:recommendList',
  'paper:recommendConfirm',
  'paper:recommendEdit',
  'paper:recommendDelete',
  'paper:recommendAdd',
  'paper:importAiExtract',
  'paper:importAiCommit',
  'paper:answerImportPath',
  'paper:answers',
  'paper:answerExampleRepair',
  'english:speech:speak',
  'quiz:start',
  'quiz:coverage',
  'quiz:submit',
  'quiz:skip',
  'quiz:finish',
  'quiz:abandon',
  'quiz:resume',
  'quiz:recordTyping',
  'quiz:listTyped',
];

const HANDLERS = {
  'paper:overview': (payload) => reader.overview(payload),
  'paper:block': (payload) => reader.block(payload),
  'paper:reviewList': (payload) => reader.reviewList(payload),
  'paper:reviewUpdate': (payload) => reader.reviewUpdate(payload),
  'paper:reExtract': (payload) => importService.reExtract(payload),
  'paper:markAdd': (payload) => {
    const data = marks.addMark(payload);
    if (!data.ok) return data;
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
  },
  'paper:markRemove': (payload) => marks.removeMark(payload),
  'paper:markRevert': (payload) => marks.revertMark(payload),
  'paper:markInfo': (payload) => marks.markInfo(payload),
  'paper:markedWords': () => marks.markedWords(),
  'paper:wordInfo': (payload) => {
    const word = String(payload?.word || '').trim();
    const hit = dict.lookupPhonetic(word);
    const gloss = dict.translate(word);
    const format = (value) => `/${String(value || '').replace(/'/g, 'ˈ').replace(/:/g, 'ː').replace(/ә/g, 'ə')}/`;
    let phoneticDisplay = hit?.p ? format(hit.p) : '';
    if (!phoneticDisplay) {
      const tokens = word.split(/\s+/).filter(Boolean);
      if (tokens.length > 1) {
        phoneticDisplay = tokens
          .map((token) => {
            const clean = token.replace(/^[^A-Za-z]+|[^A-Za-z]+$/g, '');
            const tokenHit = clean ? dict.lookupPhonetic(clean) : null;
            return tokenHit?.p ? `${token} ${format(tokenHit.p)}` : '';
          })
          .filter(Boolean)
          .join(' · ');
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
  },
  'paper:wordEnrich': (payload) => enrich.enrichWord(payload),
  'paper:markAddToDeck': (payload) => marks.addMarkToDeck(payload),
  'paper:sentenceMark': (payload) => marks.sentenceMark(payload),
  'paper:sentences': (payload) => sentences.list(payload),
  'paper:sentenceZhSave': (payload) => sentences.zhManual(payload.sentenceId, payload.zh),
  'paper:sentenceDelete': (payload) => sentences.softDelete(payload.sentenceId),
  'paper:sentenceParse': (payload) => sentences.parse(payload),
  'paper:sentenceStatus': (payload) => sentences.parseStatus(payload),
  'paper:sentenceGrade': (payload) => sentences.gradeTranslation(payload || {}),
  'paper:practiceOpen': (payload) => practice.openSession(payload),
  'paper:practiceNext': (payload) => practice.next(payload),
  'paper:practiceSubmit': (payload) => practice.submit(payload),
  'paper:practiceSkip': (payload) => practice.skip(payload),
  'paper:practiceClose': (payload) => practice.close(payload),
  'paper:practiceStats': (payload) => practice.stats(payload),
  'paper:rename': (payload) => decks.renamePaper(payload),
  'paper:deckEnsure': (payload) => ({ ok: true, deck: decks.ensureForPaper(payload.paperId) }),
  'paper:deckRemove': (payload) => decks.removeDeck(payload),
  'paper:deckSplitPreview': (payload) => decks.splitPreview(payload),
  'paper:deckSplitApply': (payload) => decks.splitApply(payload),
  'paper:deckSplitRollback': (payload) => decks.splitRollback(payload),
  'paper:deckSplitBatches': (payload) => decks.splitBatches(payload),
  'paper:exampleList': (payload) => examples.list(payload),
  'paper:exampleLink': (payload) => examples.link(payload),
  'paper:exampleDelete': (payload) => examples.remove(payload),
  'paper:exampleUpdate': (payload) => examples.updateExample(payload),
  'paper:exampleAdd': (payload) => examples.addExample(payload),
  'paper:exampleSuggest': (payload) => examples.suggestAlt(payload),
  'paper:exampleGenerate': (payload) => examples.generateExample(payload || {}),
  'paper:exampleCategory': (payload) => examples.suggestCategory(payload || {}),
  'paper:recommendGenerate': (payload) => recommend.generate(payload),
  'paper:recommendList': (payload) => recommend.list(payload),
  'paper:recommendConfirm': (payload) => recommend.confirm(payload),
  'paper:recommendEdit': (payload) => recommend.edit(payload),
  'paper:recommendDelete': (payload) => recommend.remove(payload),
  'paper:recommendAdd': (payload) => recommend.add(payload),
  'paper:importAiExtract': (payload) => aiImport.extractDrafts({
    text: payload?.text,
    aiComplete: aiServices.aiComplete,
    aiStatus: aiServices.aiStatus,
    settings: aiServices.getSettings ? aiServices.getSettings() : null,
  }),
  'paper:importAiCommit': (payload) => aiImport.commitDrafts({
    drafts: payload?.drafts,
    deckName: payload?.deckName || 'AI 导入',
    onlyReady: payload?.onlyReady !== false,
  }),
  'paper:answerImportPath': (payload) => answerImport.importAnswerDoc(payload || {}),
  'paper:answers': (payload) => answerImport.getAnswers(payload || {}),
  'paper:answerExampleRepair': (payload) => answerImport.exampleRepair(payload || {}),
  'english:speech:speak': (payload) => speech.speak(payload || {}),
  'quiz:start': (payload) => quizSession.startSession(payload || {}),
  'quiz:coverage': (payload) => quizSession.coverage(payload?.scope || {}),
  'quiz:submit': (payload) => quizSession.submitAnswer(payload || {}),
  'quiz:skip': (payload) => quizSession.skipQuestion(payload || {}),
  'quiz:finish': (payload) => quizSession.finishSession(payload || {}),
  'quiz:abandon': (payload) => quizSession.abandonSession(payload || {}),
  'quiz:resume': () => quizSession.resumeSession(),
  'quiz:recordTyping': (payload) => quizSession.recordTyping(payload || {}),
  'quiz:listTyped': (payload) => quizSession.listTypedCards(payload || {}),
};

const aiServices = { getSettings: null, aiStatus: null, aiComplete: null };

function attachServices(options = {}) {
  const {
    getDb, getSettings, aiStatus, aiComplete,
  } = options;
  if (!getDb) return;
  aiServices.getSettings = getSettings;
  aiServices.aiStatus = aiStatus;
  aiServices.aiComplete = aiComplete;
  importService.attach({ getDb });
  aiImport.attach({ getDb });
  reader.attach({ getDb });
  decks.attach({ getDb });
  marks.attach({ getDb });
  practice.attach({ getDb });
  examples.attach({ getDb, getSettings, aiStatus, aiComplete });
  sentences.attach({ getDb, getSettings, aiStatus, aiComplete });
  recommend.attach({ getDb, getSettings, aiStatus, aiComplete });
  enrich.attach({ getDb, getSettings, aiStatus, aiComplete });
  speech.attach({ getDb, getSettings });
  answerImport.attach({ getDb });
}

function register(options = {}) {
  const { ipcMain } = options;
  if (!ipcMain) return false;
  attachServices(options);
  for (const channel of CHANNELS) {
    try { ipcMain.removeHandler(channel); } catch { /* 未注册时忽略 */ }
    ipcMain.handle(channel, async (_event, payload = {}) => {
      try {
        const data = await HANDLERS[channel](payload || {});
        if (data && data.ok === false) {
          return { ok: false, code: data.code || 'E-PAPER-201', message: data.message || '' };
        }
        return { ok: true, data };
      } catch (error) {
        return { ok: false, code: error?.code || 'E-PAPER-201', message: error?.message || '试卷操作失败' };
      }
    });
  }
  return true;
}

module.exports = { CHANNELS, register };
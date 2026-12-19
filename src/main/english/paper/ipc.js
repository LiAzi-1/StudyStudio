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
const aiCoach = require('./aiCoach.js');
const recommend = require('./recommend.js');
const enrich = require('./enrich.js');
const dict = require('./dict.js');
const online = require('./online.js');
const speech = require('../speech.js');
const quizSession = require('../practice/quizSession.js');
const answerImport = require('./answerImport.js');
const aiArticles = require('./aiArticles.js');

/**
 * 短语搭配质量过滤（考生视角）：从词典 collocations 里剔除噪声，只留「像搭配」的项。
 * 剔除：
 *  - 非多词短语、含“词根：”占位、中文==英文冗余、过长释义句
 *  - 人名 / 专有名词 / 作品名（含大写词且非句首者，如 Ignazio Abate、The Jungle Book、Mineral Water）
 *  - 不含目标词（或其词干）的项（多为近义词/同族派生，如 abandon→desert、abiding→abide by）
 *  - 带 [学科] 标签或过长中文释义的词典条目、单字母截断噪声（如 "abbreviate e"）
 *  - 疑问句/完整句子（含标点或多重 be 动词等），不是搭配
 */
function filterCollocations(rawList, word) {
  if (!Array.isArray(rawList)) return [];
  const w = String(word || '').trim().toLowerCase();
  const stem = w.length >= 5 ? w.slice(0, Math.max(4, w.length - 2)) : w;
  const containsTarget = (p) => {
    const pl = p.toLowerCase();
    if (pl.split(/\s+/).some((t) => t.replace(/[^a-z-]/g, '') === w)) return true;
    if (stem.length >= 4 && pl.includes(stem)) return true;
    return false;
  };
  const isCompleteSentence = (p) =>
    /[.!?;:]$/.test(p) ||
    (/^[A-Z]/.test(p) && /\s(is|are|was|were|has|have|had|do|does|did|can|will|would|should)\s/i.test(p)) ||
    /\sof\s.*\sof\s/i.test(p);

  const out = [];
  for (const c of rawList) {
    const p = String((c && (c.phrase || c.en)) || c || '').trim();
    if (!p) continue;
    if (!/\s/.test(p)) continue;                              // 必须多词
    if (p.toLowerCase() === w) continue;                      // 中心词本身
    if (!/[a-z]/.test(p)) continue;                           // 全大写标题
    if (p.length > 30) continue;                              // 过长释义
    if (isCompleteSentence(p)) continue;                      // 完整句子不是搭配
    if (!containsTarget(p)) continue;                         // 必须含目标词/词干
    if (/^[A-Z]/.test(p) && /[A-Z]/.test(p.slice(1))) continue; // 含内部大写 → 专有名词/人名/标题
    // 末尾单字母/单字符截断噪声
    const tokens = p.split(/\s+/);
    const lastTok = tokens[tokens.length - 1];
    if (tokens.length >= 2 && lastTok.length <= 1) continue;
    const zh = String((c && c.zh) || '').trim();
    if (zh === '词根：') continue;
    if (zh && zh.toLowerCase() === p.toLowerCase()) continue;   // 中文==英文冗余
    if (/^\[[^\]]+\]/.test(zh)) continue;                       // [专利]/[地质] 等学科标签条目
    if (zh.length > 18) continue;                               // 中文过长 → 多半是释义/词条
    out.push({ phrase: p, zh });
  }
  return out.slice(0, 8);
}

const CHANNELS = [
  'paper:overview',
  'paper:block',
  'paper:openAt',
  'paper:reviewList',
  'paper:reviewUpdate',
  'paper:reExtract',
  'paper:markAdd',
  'paper:markRemove',
  'paper:markRevert',
  'paper:markUpdateCategory',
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
  'paper:exampleTranslate',
  'paper:suggestPitfall',
  'paper:aiExplainMistake',
  'paper:aiCompareExample',
  'paper:aiDistractors',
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
  'paper:aiArticleGenerate',
  'paper:figures',
  'paper:articles',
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
  'quiz:match',
];

const HANDLERS = {
  'paper:overview': (payload) => reader.overview(payload),
  'paper:block': (payload) => reader.block(payload),
  'paper:openAt': (payload) => reader.openAt(payload),
  'paper:reviewList': (payload) => reader.reviewList(payload),
  'paper:reviewUpdate': (payload) => reader.reviewUpdate(payload),
  'paper:reExtract': (payload) => importService.reExtract(payload),
  'paper:markAdd': (payload) => {
    const data = marks.addMark(payload);
    if (!data.ok) return data;
    if (data.mark?.markKind === 'sentence') return data;
    // 阅读标记只做标注，不自动进词库
    if (data.mark?.category === 'read') return data;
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
  'paper:markUpdateCategory': (payload) => marks.updateMarkCategory(payload),
  'paper:markInfo': (payload) => marks.markInfo(payload),
  'paper:markedWords': () => marks.markedWords(),
  'paper:wordInfo': async (payload) => {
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
    // 可选：取该词本身的多条英文义项 + 中文义项（在线词典），供记忆树「可替换表达」按义项归类展示
    let definitions = [];
    let definitionItems = [];
    let translations = [];
    let senses = [];
    let examples = [];
    let collocations = [];
    if (payload?.withDef && /^[A-Za-z][A-Za-z' -]*$/.test(word)) {
      try {
        // 优先读「内置词典补充缓存」（预取脚本批量写好的英英释义/例句/短语搭配）；未命中再联网抓并回填。
        const enrich = require('./enrichCache.js');
        let result = null;
        try { result = enrich.get(word); } catch { result = null; }
        // cacheOnly：地图等「要求快」的场景只读本地缓存，绝不联网阻塞；未命中先留空，等预取/缓存补上
        const cacheOnly = Boolean(payload?.cacheOnly);
        if (!result && !cacheOnly) {
          result = await online.lookup(word);
          try { enrich.put(word, result); } catch { /* 忽略 */ }
        }
        // 成对义项（英文为主 + 中文）来自剑桥英汉双解；缺英文或中文的都已被过滤
        senses = (result?.senses || [])
          .filter((item) => item && item.en && item.zh)
          .map((item) => ({ pos: String(item.pos || ''), en: String(item.en || '').trim(), zh: String(item.zh || '').trim() }));
        definitionItems = senses.map((item) => ({ pos: item.pos, en: item.en }));
        definitions = senses.slice(0, 2).map((item) => (item.pos ? `${item.pos}. ${item.en}` : item.en));
        translations = Array.isArray(result?.translations) ? result.translations.filter(Boolean) : [];
        // 例句只要含目标词（或其词干）的整句，去重后最多 6 条，避免兜底例句里跑题/残句
        const exStem = word.toLowerCase().length >= 5
          ? word.toLowerCase().slice(0, Math.max(4, word.toLowerCase().length - 2))
          : word.toLowerCase();
        const seenEx = new Set();
        let exampleZhCache = null;
        try { exampleZhCache = require('./exampleZhCache.js'); } catch { exampleZhCache = null; }
        examples = Array.isArray(result?.examples)
          ? result.examples
            .map((e) => (typeof e === 'string' ? e : (e && e.en) || ''))
            .map((s) => String(s || '').trim())
            .filter((s) => {
              if (!s || s.length > 160) return false;
              const low = s.toLowerCase();
              if (!(low.includes(word.toLowerCase()) || (exStem.length >= 4 && low.includes(exStem)))) return false;
              if (seenEx.has(low)) return false;
              seenEx.add(low);
              return true;
            })
            .slice(0, 6)
            // 例句对象化：带上缓存里已有的中文译文（没有就留空，前端再懒加载翻译）
            .map((s) => ({ en: s, zh: (exampleZhCache && exampleZhCache.get(s)) || '' }))
          : [];
        // 词典的 collocations 质量参差（混入人名/专有名词/近义词/完整句子），
        // 用 filterCollocations 只保留「含目标词的真搭配」，避免考生看到无用信息。
        collocations = filterCollocations(result?.collocations, word);
      } catch { /* 网络失败则留空，不影响音标/中文 */ }
    }
    // 例句按单词跨词库共享：本卡没有像样的例句时，返回同词其它卡片/例句表里最合适的一句
    let sharedExample = null;
    if (payload?.cardId) {
      try { sharedExample = examples.sharedExample({ focusKey: payload?.focusKey || '', cardId: payload.cardId }); }
      catch { sharedExample = null; }
    }
    return {
      ok: true,
      word,
      phonetic: hit?.p || '',
      phoneticDisplay,
      pos: hit?.pos || '',
      translation: gloss?.translation || '',
      roots: dict.morphology(word),
      definitions,
      definitionItems,
      translations,
      senses,
      examples,
      collocations,
      sharedExample,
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
  // 例句中文「懒加载 + 按句缓存」：只在词典例句缺中文时调用，翻过一次就永久复用（跨单词/跨词库共享）
  'paper:exampleTranslate': (payload) => enrich.translateSentences(payload || {}),
  // AI 生成「避坑提醒」，供卡片编辑器一键填充（只产文本、不写库）
  'paper:suggestPitfall': (payload) => examples.suggestPitfall(payload || {}),
  'paper:aiExplainMistake': (payload) => aiCoach.explainMistake(payload || {}),
  'paper:aiCompareExample': (payload) => aiCoach.compareExample(payload || {}),
  'paper:aiDistractors': (payload) => aiCoach.distractors(payload || {}),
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
  'paper:aiArticleGenerate': (payload) => aiArticles.regenerateQuestions(payload || {}),
  'paper:figures': (payload) => aiArticles.figures(payload || {}),
  'paper:articles': () => aiArticles.listArticles(),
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
  'quiz:match': (payload) => quizSession.buildMatchRound(payload || {}),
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
  aiCoach.attach({ getDb, getSettings, aiStatus, aiComplete });
  sentences.attach({ getDb, getSettings, aiStatus, aiComplete });
  recommend.attach({ getDb, getSettings, aiStatus, aiComplete });
  enrich.attach({ getDb, getSettings, aiStatus, aiComplete });
  speech.attach({ getDb, getSettings });
  answerImport.attach({ getDb });
  aiArticles.attach({ getDb, getSettings, aiStatus, aiComplete });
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
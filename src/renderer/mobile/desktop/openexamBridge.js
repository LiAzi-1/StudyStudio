import { api } from '../api.js';

/**
 * 平板通用桥：把桌面 preload 的 window.openexam 完整方法面安装成互通 HTTP 实现。
 *
 * 与各域专用桥（translationReviewBridge / subjectsBridge / wrongBridge ...）互补：
 * 专用桥已定义的方法一律跳过；其余方法统一走
 *   window.openexam.<ns>.<method>(...args)
 *     → POST /api/v1/desktop/invoke { method: 'ns.method', payload: { __args: args } }
 *     → 主进程 desktopBridge.invoke 兜底 → ipcRegistry 直通同款 ipcMain.handle
 * 返回值与桌面 ipcRenderer.invoke 逐字节一致。
 *
 * 事件类方法（onXxx）没有 IPC 推送通道，改为轮询 events.drain：
 * 桌面 handler 内 webContents.send 的帧被假 event.sender 缓冲，平板按 channel 分发给订阅者。
 */

const call = (method, ...args) => api.desktopInvoke(method, { __args: args });

/** 命名空间 → 方法名列表（与 preload.js 保持一致） */
const METHODS = {
  db: [
    'getPapers', 'getQuestions', 'getQuestionsByIds', 'savePracticeRecord', 'getPracticeRecords',
    'getPracticeRecordsPage', 'repairPracticeRecords', 'addWrongQuestion', 'getWrongQuestions',
    'getWrongQuestionById', 'saveCustomWrongQuestion', 'updateWrongQuestionTaxonomy',
    'reviewWrongQuestion', 'removeWrongQuestion', 'addWrongImage', 'removeWrongImage',
    'updatePracticeRecordScore', 'getCategoryStats', 'getKnowledgeGraph', 'getReclassifyBatches',
    'getQuestionsByKnowledge', 'getSmartRecommend', 'getSubCategoryStats', 'getPracticeStats',
    'resetStudyProgress', 'importPaper', 'appendImportedQuestions', 'stageImportedQuestions',
    'updateStagedQuestions', 'getPendingStagedQuestions', 'getStagingSummary', 'recoverStagedImports',
    'clearStagedQuestions', 'saveAIPaper', 'getImportedPapers', 'getSavedAIPapers',
    'renameSavedPaper', 'deleteSavedPaper', 'getQuestionsByCategory', 'getCategoryMaterialStats',
    'getDailyStats', 'getStreakDays', 'getTodayStats', 'getHeatmapData', 'getGrowthData',
    'getAppSetting', 'setAppSetting', 'getAISettings', 'saveAISettings', 'getAIConnectionState',
    'saveAIConnectionState', 'createAIChatSession', 'getAIChatSessions', 'getAIChatMessages',
    'addAIChatMessage', 'renameAIChatSession', 'searchAIChatSessions', 'setAIChatSessionPinned',
    'deleteAIChatSession', 'exportAllData', 'exportBackupFile', 'importBackupFile',
    'listLocalBackups', 'createLocalBackup', 'restoreLocalBackup', 'resetUserData', 'clearAllData',
  ],
  question: ['updateAnswer', 'updateTaxonomy', 'updateContent', 'aiAnswer', 'addAnswerImage', 'removeAnswerImage'],
  review: ['getTodayQueue', 'addToday'],
  dailyPractice: ['getToday', 'ensure', 'complete'],
  todo: [
    'getTemplates', 'saveTemplate', 'deleteTemplate', 'reorderTemplates', 'getDaily',
    'addInstance', 'updateInstance', 'deleteInstance', 'bumpProgress', 'carryOver', 'getStreak',
  ],
  app: [
    'getInfo', 'getUpdateState', 'checkForUpdates', 'quitAndInstallUpdate', 'openReleasePage',
    'openExternal', 'getProfile', 'saveProfile',
  ],
  ai: [
    'testConnection', 'transcribePage', 'recognizeQuestions', 'recognizeAnswers',
    'structureQuestionsFromText', 'structureAnswersFromText', 'matchQuestionAnswers',
    'cancelRecognition', 'reclassifyPaper', 'reclassifyQuestions', 'classifySubject',
    'chat', 'generatePaper', 'gradeEssay', 'recognizeEssay', 'gradeHandwrittenAnswer',
  ],
  aiChat: [
    'getContext', 'chat', 'structureChatLog', 'importChatLog', 'importShareLink',
    'commitShareImport', 'chatStreamStart', 'chatStreamCancel', 'saveMessageImages',
    'readImage', 'imageStats', 'cleanupImages', 'updateMessageMeta', 'setSessionContext',
    'saveSessionAnalysis',
  ],
  analysis: ['getCache', 'saveCache', 'deleteCache'],
  phoneUpload: ['start', 'stop', 'status'],
  plugins: [
    'list', 'listAiActions', 'executeAiAction', 'devMode', 'detail', 'forSubject', 'setEnabled',
    'importFile', 'importFromPath', 'remove', 'restore', 'inspect', 'deleted', 'rootInfo',
    'bundledStatus', 'seedBundled', 'updateBundled', 'migrationPlan', 'migrate', 'migrationLast',
    'migrationRollback', 'repoList', 'checkUpdates', 'installFromRepo', 'installLocalPackage',
    'autoImport', 'update', 'extract', 'solve', 'transform', 'solvePower', 'explain', 'assist',
    'orchestrate',
  ],
  storage: [
    'getConfig', 'validateRoot', 'setPluginRoot', 'setSyncRoot', 'initPluginRoot',
    'chooseDirectory', 'openRoot', 'translationStatus', 'migrateTranslation', 'planMigration',
    'runMigration', 'lastMigration', 'rollbackMigration',
  ],
  sync: ['getStatus', 'run', 'setSessionSync', 'openConflicts'],
  interop: ['start', 'stop', 'status', 'refreshCode', 'revokeDevices', 'setAllowPublic'],
  assets: ['toBase64'],
  runtimeEnv: ['detect', 'install', 'cancel', 'getState', 'choosePython', 'useLegacy'],
  materials: ['list', 'pickFiles', 'pickPrimary', 'add', 'remove', 'parse', 'uploadPrimary', 'cancelPrimary'],
  paper: ['exportPdf'],
  note: [
    'save', 'saveBatch', 'list', 'get', 'remove', 'search', 'candidates', 'planEdit', 'applyEdit',
    'classify', 'tags', 'tree', 'modules', 'tutor', 'addImage', 'removeImage', 'solveFigure',
  ],
  subject: [
    'save', 'list', 'get', 'stats', 'remove', 'textbookPage', 'saveTextbook', 'saveTextbookPage',
    'saveTextbookPageImage', 'saveTextbookFigures', 'mineruDetect', 'parseTextbookLocal',
    'textbookProgress', 'failTextbook', 'resetTextbook', 'generateInventory', 'planInventory',
    'chapterStructure', 'saveChapterStructure', 'rebuildChapterStructure', 'generateQuestions',
  ],
  translationReview: [
    'importFile', 'importPath', 'listDecks', 'listTags', 'listCards', 'listCardsPage', 'getQueue',
    'getStats', 'submitReview', 'getWrongBook', 'resetWrongCount', 'resetSubject', 'getCategoryStats', 'setCategory',
    'setStar', 'updateCard', 'deleteCard', 'reclassify', 'aiStatus', 'aiEnrich', 'candidates',
    'confirmCandidates', 'purgeLegacy', 'rebuild', 'getViewPosition', 'setViewPosition',
  ],
};

/** 事件方法 → IPC 推送 channel（preload 的 ipcRenderer.on 通道） */
const EVENTS = {
  app: { onUpdateState: 'app:update-state' },
  aiChat: { onEvent: 'aiChat:event', onSessionTouched: 'aiChat:sessionTouched' },
  plugins: { onOrchestrateEvent: 'plugins:orchestrate:event' },
  phoneUpload: { onEvent: 'phoneUpload:event' },
  runtimeEnv: { onProgress: 'mineruEnv:progress' },
  materials: { onChanged: 'materials:changed' },
  ai: { onReclassifyProgress: 'ai:reclassify:progress' },
  subject: { onMineruProgress: 'subject:mineruProgress', onQuestionsProgress: 'subject:questions:progress' },
};

// ---- 事件分发：channel → 订阅者集合；有订阅时轮询 events.drain ----
const subscribers = new Map();
let pollTimer = null;

function dispatch(item) {
  const handlers = subscribers.get(item.channel);
  if (!handlers || !handlers.size) return;
  for (const handler of handlers) {
    try { handler(item.payload); } catch { /* 单个订阅者异常不影响其他 */ }
  }
}

function ensurePolling() {
  if (pollTimer || !subscribers.size) return;
  pollTimer = setInterval(async () => {
    if (!subscribers.size) return;
    let events = [];
    try {
      const data = await api.desktopInvoke('events.drain', {});
      events = (data && data.events) || [];
    } catch {
      return; // 网关暂不可达：保留缓冲，下轮再取
    }
    for (const item of events) dispatch(item);
  }, 700);
  if (typeof pollTimer.unref === 'function') pollTimer.unref();
}

function subscribe(channel, handler) {
  if (typeof handler !== 'function') return () => {};
  if (!subscribers.has(channel)) subscribers.set(channel, new Set());
  const set = subscribers.get(channel);
  set.add(handler);
  ensurePolling();
  return () => {
    set.delete(handler);
    if (!set.size) subscribers.delete(channel);
  };
}

function installNamespace(root, ns, methods) {
  const target = root[ns] || (root[ns] = {});
  for (const method of methods) {
    if (typeof target[method] !== 'undefined') continue; // 专用桥已覆盖，保持原实现
    target[method] = (...args) => call(`${ns}.${method}`, ...args);
  }
  const eventMap = EVENTS[ns];
  if (eventMap) {
    for (const [method, channel] of Object.entries(eventMap)) {
      if (typeof target[method] !== 'undefined') continue;
      target[method] = (handler) => subscribe(channel, handler);
    }
  }
}

export function installOpenexamBridge() {
  if (typeof window === 'undefined') return;
  const root = window.openexam || (window.openexam = {});
  for (const [ns, methods] of Object.entries(METHODS)) installNamespace(root, ns, methods);
  for (const [ns, eventMap] of Object.entries(EVENTS)) {
    const target = root[ns] || (root[ns] = {});
    for (const [method, channel] of Object.entries(eventMap)) {
      if (typeof target[method] !== 'undefined') continue;
      target[method] = (handler) => subscribe(channel, handler);
    }
  }

  // 顶层主题切换：平板本地生效即可
  if (typeof root.setTheme !== 'function') {
    root.setTheme = (theme) => {
      if (theme === 'dark' || theme === 'light') document.documentElement.dataset.theme = theme;
    };
  }
  // 主窗口级事件：分析窗口「回到同一会话」
  if (typeof root.onAnalysisReturnToChat !== 'function') {
    root.onAnalysisReturnToChat = (handler) => subscribe('analysis:returnToChat', handler);
  }
  // 学科分析独立窗口：平板无独立窗口进程，内嵌页面自行处理
  if (!root.analysisWindow || typeof root.analysisWindow.open !== 'function') {
    root.analysisWindow = {
      isAnalysisWindow: false,
      token: '',
      open: (...args) => call('analysisWindow.open', ...args),
      getLaunch: () => Promise.resolve({ success: false, error: 'not-analysis-window' }),
      returnToChat: (...args) => call('analysisWindow.returnToChat', ...args),
      close: () => call('analysisWindow.close'),
    };
  }
}

export default installOpenexamBridge;

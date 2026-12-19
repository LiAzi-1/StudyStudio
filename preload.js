const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("openexam", {

  setTheme: (theme) => {
    if (theme === "dark" || theme === "light") {
      document.documentElement.dataset.theme = theme;
    }
  },

  // 数据库 API
  db: {
    getPapers: () => ipcRenderer.invoke("db:getPapers"),
    getQuestions: (paperId, limit) => ipcRenderer.invoke("db:getQuestions", paperId, limit),
    getQuestionsByIds: (ids) => ipcRenderer.invoke("db:getQuestionsByIds", ids),
    savePracticeRecord: (record) => ipcRenderer.invoke("db:savePracticeRecord", record),
    getPracticeRecords: (options) => ipcRenderer.invoke("db:getPracticeRecords", options),
    getPracticeRecordsPage: (options) => ipcRenderer.invoke("db:getPracticeRecordsPage", options),
    repairPracticeRecords: (input) => ipcRenderer.invoke("db:repairPracticeRecords", input),
    addWrongQuestion: (data) => ipcRenderer.invoke("db:addWrongQuestion", data),
    getWrongQuestions: (options) => ipcRenderer.invoke("db:getWrongQuestions", options),
    getWrongQuestionById: (id) => ipcRenderer.invoke("db:getWrongQuestionById", id),
    saveCustomWrongQuestion: (input) => ipcRenderer.invoke("db:saveCustomWrongQuestion", input),
    updateWrongQuestionTaxonomy: (input) => ipcRenderer.invoke("db:updateWrongQuestionTaxonomy", input),
    reviewWrongQuestion: (input) => ipcRenderer.invoke("db:reviewWrongQuestion", input),
    removeWrongQuestion: (input) => ipcRenderer.invoke("db:removeWrongQuestion", input),
    addWrongImage: (input) => ipcRenderer.invoke("wrong:addImage", input),
    removeWrongImage: (input) => ipcRenderer.invoke("wrong:removeImage", input),
    updatePracticeRecordScore: (input) => ipcRenderer.invoke("db:updatePracticeRecordScore", input),
    getCategoryStats: () => ipcRenderer.invoke("db:getCategoryStats"),
    getKnowledgeGraph: () => ipcRenderer.invoke("db:getKnowledgeGraph"),
    getReclassifyBatches: () => ipcRenderer.invoke("db:getReclassifyBatches"),
    getQuestionsByKnowledge: (options) => ipcRenderer.invoke("db:getQuestionsByKnowledge", options),
    getSmartRecommend: (options) => ipcRenderer.invoke("db:getSmartRecommend", options),
    getSubCategoryStats: (category) => ipcRenderer.invoke("db:getSubCategoryStats", category),
    getPracticeStats: () => ipcRenderer.invoke("db:getPracticeStats"),
    resetStudyProgress: (category) => ipcRenderer.invoke("db:resetStudyProgress", category),
    importPaper: (paperData, questions) => ipcRenderer.invoke("db:importPaper", { paperData, questions }),
    appendImportedQuestions: (paperId, questions) => ipcRenderer.invoke("db:appendImportedQuestions", { paperId, questions }),
    stageImportedQuestions: (input) => ipcRenderer.invoke("db:stageImportedQuestions", input),
    updateStagedQuestions: (input) => ipcRenderer.invoke("db:updateStagedQuestions", input),
    getPendingStagedQuestions: (input) => ipcRenderer.invoke("db:getPendingStagedQuestions", input),
    getStagingSummary: (input) => ipcRenderer.invoke("db:getStagingSummary", input),
    recoverStagedImports: (input) => ipcRenderer.invoke("db:recoverStagedImports", input),
    clearStagedQuestions: (input) => ipcRenderer.invoke("db:clearStagedQuestions", input),
    saveAIPaper: (paperData, questions) => ipcRenderer.invoke("db:saveAIPaper", { paperData, questions }),
    getImportedPapers: () => ipcRenderer.invoke("db:getImportedPapers"),
    getSavedAIPapers: () => ipcRenderer.invoke("db:getSavedAIPapers"),
    renameSavedPaper: (paperId, title) => ipcRenderer.invoke("db:renameSavedPaper", { paperId, title }),
    deleteSavedPaper: (paperId) => ipcRenderer.invoke("db:deleteSavedPaper", { paperId }),
    getQuestionsByCategory: (category, subCategory, limit, shuffle) =>
      ipcRenderer.invoke("db:getQuestionsByCategory", { category, subCategory, limit, shuffle }),
    getCategoryMaterialStats: (category) =>
      ipcRenderer.invoke("db:getCategoryMaterialStats", category || "ziliao"),
    getDailyStats: (days) => ipcRenderer.invoke("db:getDailyStats", days),
    getStreakDays: () => ipcRenderer.invoke("db:getStreakDays"),
    getTodayStats: () => ipcRenderer.invoke("db:getTodayStats"),
    getHeatmapData: (days) => ipcRenderer.invoke("db:getHeatmapData", days),
    getGrowthData: () => ipcRenderer.invoke("db:getGrowthData"),
    getAppSetting: (key) => ipcRenderer.invoke("db:getAppSetting", key),
    setAppSetting: (key, value) => ipcRenderer.invoke("db:setAppSetting", { key, value }),
    getAISettings: () => ipcRenderer.invoke("db:getAISettings"),
    saveAISettings: (settings) => ipcRenderer.invoke("db:saveAISettings", settings),
    getAIConnectionState: () => ipcRenderer.invoke("db:getAIConnectionState"),
    saveAIConnectionState: (state) => ipcRenderer.invoke("db:saveAIConnectionState", state),
    createAIChatSession: (input) => ipcRenderer.invoke("db:createAIChatSession", input),
    getAIChatSessions: (limit) => ipcRenderer.invoke("db:getAIChatSessions", limit),
    getAIChatMessages: (sessionId, limit) => ipcRenderer.invoke("db:getAIChatMessages", sessionId, limit),
    addAIChatMessage: (input) => ipcRenderer.invoke("db:addAIChatMessage", input),
    renameAIChatSession: (sessionId, title) => ipcRenderer.invoke("db:renameAIChatSession", sessionId, title),
    searchAIChatSessions: (query, limit) => ipcRenderer.invoke("db:searchAIChatSessions", query, limit),
    setAIChatSessionPinned: (sessionId, pinned) => ipcRenderer.invoke("db:setAIChatSessionPinned", sessionId, pinned),
    deleteAIChatSession: (sessionId) => ipcRenderer.invoke("db:deleteAIChatSession", sessionId),
    exportAllData: (options) => ipcRenderer.invoke("db:exportAllData", options),
    exportBackupFile: (clientState, options) => ipcRenderer.invoke("db:exportBackupFile", clientState, options),
    importBackupFile: () => ipcRenderer.invoke("db:importBackupFile"),
    listLocalBackups: () => ipcRenderer.invoke("db:listLocalBackups"),
    createLocalBackup: () => ipcRenderer.invoke("db:createLocalBackup"),
    restoreLocalBackup: (name) => ipcRenderer.invoke("db:restoreLocalBackup", name),
    previewLocalBackup: (name) => ipcRenderer.invoke("db:previewLocalBackup", name),
    resetUserData: (options) => ipcRenderer.invoke("db:resetUserData", options),
    clearAllData: () => ipcRenderer.invoke("db:clearAllData"),
  },

  // 数据迁移进度：启动时同步执行，渲染层可等待就绪
  migration: {
    waitReady: () => ipcRenderer.invoke("migration:waitReady"),
    onProgress: (callback) => {
      const listener = (event, payload) => callback?.(payload);
      ipcRenderer.on("migration:progress", listener);
      return () => ipcRenderer.removeListener("migration:progress", listener);
    },
  },

  // 题目答案：文字/图片补充（图片落盘到 question-assets，只在库里存引用）
  question: {
    updateAnswer: (input = {}) => ipcRenderer.invoke("question:updateAnswer", input),
    updateTaxonomy: (input = {}) => ipcRenderer.invoke("question:updateTaxonomy", input),
    updateContent: (input = {}) => ipcRenderer.invoke("question:updateContent", input),
    aiAnswer: (input = {}) => ipcRenderer.invoke("question:aiAnswer", input),
    addAnswerImage: (input = {}) => ipcRenderer.invoke("question:addAnswerImage", input),
    removeAnswerImage: (input = {}) => ipcRenderer.invoke("question:removeAnswerImage", input),
  },

  // 今日复习队列（错题阶梯到期）
  review: {
    getTodayQueue: () => ipcRenderer.invoke("review:getTodayQueue"),
    addToday: (id) => ipcRenderer.invoke("review:addToday", id),
  },

  // 中译英复习卡片（独立数据域，不影响题库 / 错题本 / 笔记）
  translationReview: {
    importFile: (options) => ipcRenderer.invoke("translation:import", options),
    importPath: (filePath, options) => ipcRenderer.invoke("translation:importPath", { filePath, ...(options || {}) }),
    importSamples: () => ipcRenderer.invoke("translation:importSamples"),
    listDecks: () => ipcRenderer.invoke("translation:listDecks"),
    listTags: (filters) => ipcRenderer.invoke("translation:listTags", filters),
    listCards: (filters) => ipcRenderer.invoke("translation:listCards", filters),
    listCardsPage: (filters) => ipcRenderer.invoke("translation:listCardsPage", filters),
    getQueue: (options) => ipcRenderer.invoke("translation:getQueue", options),
    getStats: () => ipcRenderer.invoke("translation:getStats"),
    studyOverview: (options) => ipcRenderer.invoke("translation:studyOverview", options),
    submitReview: (input) => ipcRenderer.invoke("translation:submitReview", input),
    getWrongBook: () => ipcRenderer.invoke("translation:getWrongBook"),
    resetWrongCount: (payload) => ipcRenderer.invoke("translation:resetWrongCount", payload),
    resetSubject: (subject) => ipcRenderer.invoke("translation:resetSubject", subject),
    getCategoryStats: () => ipcRenderer.invoke("translation:getCategoryStats"),
    setCategory: (payload) => ipcRenderer.invoke("translation:setCategory", payload),
    setStar: (payload) => ipcRenderer.invoke("translation:setStar", payload),
    setMastered: (payload) => ipcRenderer.invoke("translation:setMastered", payload),
    updateCard: (payload) => ipcRenderer.invoke("translation:updateCard", payload),
    deleteCard: (payload) => ipcRenderer.invoke("translation:deleteCard", payload),
    deleteDeck: (payload) => ipcRenderer.invoke("translation:deleteDeck", payload),
    createDeck: (payload) => ipcRenderer.invoke("translation:createDeck", payload),
    moveCards: (payload) => ipcRenderer.invoke("translation:moveCards", payload),
    addCardsToDeck: (payload) => ipcRenderer.invoke("translation:addCardsToDeck", payload),
    cardDecks: (payload) => ipcRenderer.invoke("translation:cardDecks", payload),
    reclassify: () => ipcRenderer.invoke("translation:reclassify"),
    aiStatus: () => ipcRenderer.invoke("translation:aiStatus"),
    aiCancel: (requestId) => ipcRenderer.invoke("ai:cancel", { requestId }),
    aiDiagnose: (payload) => ipcRenderer.invoke("translation:aiDiagnose", payload),
    aiExplainWrongWord: (payload) => ipcRenderer.invoke("translation:aiExplainWrongWord", payload),
    aiBatchAnalyze: (payload) => ipcRenderer.invoke("translation:aiBatchAnalyze", payload),
    aiEnrich: (payload) => ipcRenderer.invoke("translation:aiEnrich", payload),
    candidates: (payload) => ipcRenderer.invoke("translation:candidates", payload),
    confirmCandidates: (payload) => ipcRenderer.invoke("translation:confirmCandidates", payload),
    rebuild: (payload) => ipcRenderer.invoke("translation:rebuild", payload),
    getViewPosition: () => ipcRenderer.invoke("translation:viewPositionGet"),
    setViewPosition: (value) => ipcRenderer.invoke("translation:viewPositionSet", value),
    practice: {
      open: (payload) => ipcRenderer.invoke("translation:practiceSession", payload),
      question: (payload) => ipcRenderer.invoke("translation:practiceQuestion", payload),
      submit: (payload) => ipcRenderer.invoke("translation:practiceSubmit", payload),
      skip: (payload) => ipcRenderer.invoke("translation:practiceSkip", payload),
      close: (payload) => ipcRenderer.invoke("translation:practiceClose", payload),
      stats: (payload) => ipcRenderer.invoke("translation:practiceStats", payload),
      exportCsv: (payload) => ipcRenderer.invoke("translation:practiceExport", payload),
    },
    template: {
      list: (payload) => ipcRenderer.invoke("translation:templateList", payload),
      save: (payload) => ipcRenderer.invoke("translation:templateSave", payload),
      archive: (payload) => ipcRenderer.invoke("translation:templateArchive", payload),
      preview: (payload) => ipcRenderer.invoke("translation:templatePreview", payload),
      apply: (payload) => ipcRenderer.invoke("translation:templateApply", payload),
      rollback: (payload) => ipcRenderer.invoke("translation:templateRollback", payload),
    },
    rating: {
      override: (payload) => ipcRenderer.invoke("translation:ratingOverride", payload),
      undo: (payload) => ipcRenderer.invoke("translation:ratingUndo", payload),
      stats: (payload) => ipcRenderer.invoke("translation:ratingStats", payload),
    },
    note: {
      set: (payload) => ipcRenderer.invoke("translation:noteSet", payload),
      get: (payload) => ipcRenderer.invoke("translation:noteGet", payload),
      orphans: (payload) => ipcRenderer.invoke("translation:noteOrphans", payload),
      claim: (payload) => ipcRenderer.invoke("translation:noteClaim", payload),
    },
    tree: {
      get: (payload) => ipcRenderer.invoke("translation:treeGet", payload),
      enrich: (payload) => ipcRenderer.invoke("translation:treeEnrich", payload),
    },
    card: {
      promote: (payload) => ipcRenderer.invoke("translation:cardPromote", payload),
    },
    sentence: {
      breakdown: (payload) => ipcRenderer.invoke("translation:sentenceBreakdown", payload),
      breakdownText: (payload) => ipcRenderer.invoke("translation:sentenceBreakdownText", payload),
    },
    quiz: {
      start: (payload) => ipcRenderer.invoke("quiz:start", payload),
      coverage: (payload) => ipcRenderer.invoke("quiz:coverage", payload),
      submit: (payload) => ipcRenderer.invoke("quiz:submit", payload),
      skip: (payload) => ipcRenderer.invoke("quiz:skip", payload),
      finish: (payload) => ipcRenderer.invoke("quiz:finish", payload),
      abandon: (payload) => ipcRenderer.invoke("quiz:abandon", payload),
      resume: () => ipcRenderer.invoke("quiz:resume"),
      recordTyping: (payload) => ipcRenderer.invoke("quiz:recordTyping", payload),
      listTyped: (payload) => ipcRenderer.invoke("quiz:listTyped", payload),
      match: (payload) => ipcRenderer.invoke("quiz:match", payload),
    },
    // 真题卷（PDF / Word）导入、标记与加入词库
    paper: {
      importFile: (options) => ipcRenderer.invoke("paper:import", options),
      answerImport: (options) => ipcRenderer.invoke("paper:answerImport", options),
      answerImportPath: (payload) => ipcRenderer.invoke("paper:answerImportPath", payload),
      importPath: (filePath, options) => ipcRenderer.invoke("paper:importPath", { filePath, ...(options || {}) }),
      list: () => ipcRenderer.invoke("paper:list"),
      get: (payload) => ipcRenderer.invoke("paper:get", payload),
      remove: (payload) => ipcRenderer.invoke("paper:delete", payload),
      addMark: (payload) => ipcRenderer.invoke("paper:addMark", payload),
      removeMark: (payload) => ipcRenderer.invoke("paper:removeMark", payload),
      addToDeck: (payload) => ipcRenderer.invoke("paper:addToDeck", payload),
      overview: (payload) => ipcRenderer.invoke("paper:overview", payload),
      block: (payload) => ipcRenderer.invoke("paper:block", payload),
      openAt: (payload) => ipcRenderer.invoke("paper:openAt", payload),
      reviewList: (payload) => ipcRenderer.invoke("paper:reviewList", payload),
      reviewUpdate: (payload) => ipcRenderer.invoke("paper:reviewUpdate", payload),
      reExtract: (payload) => ipcRenderer.invoke("paper:reExtract", payload),
      markAdd: (payload) => ipcRenderer.invoke("paper:markAdd", payload),
      markRemove: (payload) => ipcRenderer.invoke("paper:markRemove", payload),
      markRevert: (payload) => ipcRenderer.invoke("paper:markRevert", payload),
      markUpdateCategory: (payload) => ipcRenderer.invoke("paper:markUpdateCategory", payload),
      markInfo: (payload) => ipcRenderer.invoke("paper:markInfo", payload),
      markedWords: () => ipcRenderer.invoke("paper:markedWords", {}),
      wordInfo: (payload) => ipcRenderer.invoke("paper:wordInfo", payload),
      wordEnrich: (payload) => ipcRenderer.invoke("paper:wordEnrich", payload),
      markAddToDeck: (payload) => ipcRenderer.invoke("paper:markAddToDeck", payload),
      sentenceMark: (payload) => ipcRenderer.invoke("paper:sentenceMark", payload),
      sentences: (payload) => ipcRenderer.invoke("paper:sentences", payload),
      sentenceZhSave: (payload) => ipcRenderer.invoke("paper:sentenceZhSave", payload),
      sentenceDelete: (payload) => ipcRenderer.invoke("paper:sentenceDelete", payload),
      sentenceParse: (payload) => ipcRenderer.invoke("paper:sentenceParse", payload),
      sentenceStatus: (payload) => ipcRenderer.invoke("paper:sentenceStatus", payload),
      sentenceGrade: (payload) => ipcRenderer.invoke("paper:sentenceGrade", payload),
      practiceOpen: (payload) => ipcRenderer.invoke("paper:practiceOpen", payload),
      practiceNext: (payload) => ipcRenderer.invoke("paper:practiceNext", payload),
      practiceSubmit: (payload) => ipcRenderer.invoke("paper:practiceSubmit", payload),
      practiceSkip: (payload) => ipcRenderer.invoke("paper:practiceSkip", payload),
      practiceClose: (payload) => ipcRenderer.invoke("paper:practiceClose", payload),
      practiceStats: (payload) => ipcRenderer.invoke("paper:practiceStats", payload),
      rename: (payload) => ipcRenderer.invoke("paper:rename", payload),
      deckEnsure: (payload) => ipcRenderer.invoke("paper:deckEnsure", payload),
      deckRemove: (payload) => ipcRenderer.invoke("paper:deckRemove", payload),
      deckSplitPreview: (payload) => ipcRenderer.invoke("paper:deckSplitPreview", payload),
      deckSplitApply: (payload) => ipcRenderer.invoke("paper:deckSplitApply", payload),
      deckSplitRollback: (payload) => ipcRenderer.invoke("paper:deckSplitRollback", payload),
      deckSplitBatches: (payload) => ipcRenderer.invoke("paper:deckSplitBatches", payload),
      exampleList: (payload) => ipcRenderer.invoke("paper:exampleList", payload),
      exampleLink: (payload) => ipcRenderer.invoke("paper:exampleLink", payload),
      exampleDelete: (payload) => ipcRenderer.invoke("paper:exampleDelete", payload),
      exampleUpdate: (payload) => ipcRenderer.invoke("paper:exampleUpdate", payload),
      exampleAdd: (payload) => ipcRenderer.invoke("paper:exampleAdd", payload),
      exampleSuggest: (payload) => ipcRenderer.invoke("paper:exampleSuggest", payload),
      exampleGenerate: (payload) => ipcRenderer.invoke("paper:exampleGenerate", payload),
      exampleCategory: (payload) => ipcRenderer.invoke("paper:exampleCategory", payload),
      exampleTranslate: (payload) => ipcRenderer.invoke("paper:exampleTranslate", payload),
      suggestPitfall: (payload) => ipcRenderer.invoke("paper:suggestPitfall", payload),
      aiExplainMistake: (payload) => ipcRenderer.invoke("paper:aiExplainMistake", payload),
      aiCompareExample: (payload) => ipcRenderer.invoke("paper:aiCompareExample", payload),
      aiDistractors: (payload) => ipcRenderer.invoke("paper:aiDistractors", payload),
      answers: (payload) => ipcRenderer.invoke("paper:answers", payload),
      exampleRepair: (payload) => ipcRenderer.invoke("paper:answerExampleRepair", payload),
      aiArticlePick: (options) => ipcRenderer.invoke("paper:aiArticlePick", options),
      aiArticleGenerate: (payload) => ipcRenderer.invoke("paper:aiArticleGenerate", payload),
      figures: (payload) => ipcRenderer.invoke("paper:figures", payload),
      articles: () => ipcRenderer.invoke("paper:articles"),
      recommendGenerate: (payload) => ipcRenderer.invoke("paper:recommendGenerate", payload),
      importAiExtract: (payload) => ipcRenderer.invoke("paper:importAiExtract", payload),
      importAiCommit: (payload) => ipcRenderer.invoke("paper:importAiCommit", payload),
      recommendList: (payload) => ipcRenderer.invoke("paper:recommendList", payload),
      recommendConfirm: (payload) => ipcRenderer.invoke("paper:recommendConfirm", payload),
      recommendEdit: (payload) => ipcRenderer.invoke("paper:recommendEdit", payload),
      recommendDelete: (payload) => ipcRenderer.invoke("paper:recommendDelete", payload),
      recommendAdd: (payload) => ipcRenderer.invoke("paper:recommendAdd", payload),
    },
    // 写作模块：标记写作词汇 → 词库 / 积累本（记录出自哪篇作文）
    writing: {
      addWord: (payload) => ipcRenderer.invoke("writing:addWord", payload),
      addWordAuto: (payload) => ipcRenderer.invoke("writing:addWordAuto", payload),
      addToDeck: (payload) => ipcRenderer.invoke("writing:addToDeck", payload),
      marks: () => ipcRenderer.invoke("writing:marks"),
      removeWord: (payload) => ipcRenderer.invoke("writing:removeWord", payload),
      listTemplates: () => ipcRenderer.invoke("writing:listTemplates"),
      importTemplate: (payload) => ipcRenderer.invoke("writing:importTemplate", payload),
      deleteTemplate: (payload) => ipcRenderer.invoke("writing:deleteTemplate", payload),
      parseTemplate: (payload) => ipcRenderer.invoke("writing:parseTemplate", payload),
      autoImport: (payload) => ipcRenderer.invoke("writing:autoImport", payload),
      extractDocx: (payload) => ipcRenderer.invoke("writing:extractDocx", payload),
      importMaterial: (payload) => ipcRenderer.invoke("writing:importMaterial", payload),
      importCollocations: (payload) => ipcRenderer.invoke("writing:importCollocations", payload),
      forceEnglishIme: () => ipcRenderer.invoke("writing:forceEnglishIme"),
    },
  },

  // 英语学习插件：数据源 / 自检 / 一键修复
  english: {
    readSource: () => ipcRenderer.invoke("english:readSource"),
    doctor: {
      check: () => ipcRenderer.invoke("english:doctor"),
      action: (payload) => ipcRenderer.invoke("english:doctor:action", payload),
    },
    speech: {
      speak: (payload) => ipcRenderer.invoke("english:speech:speak", payload),
    },
  },

  // 每日一练
  dailyPractice: {
    getToday: (date) => ipcRenderer.invoke("daily:get", date),
    ensure: (input) => ipcRenderer.invoke("daily:ensure", input),
    complete: (input) => ipcRenderer.invoke("daily:complete", input),
  },

  // 备考待办
  todo: {
    getTemplates: () => ipcRenderer.invoke("todo:getTemplates"),
    saveTemplate: (input) => ipcRenderer.invoke("todo:saveTemplate", input),
    deleteTemplate: (templateId) => ipcRenderer.invoke("todo:deleteTemplate", templateId),
    reorderTemplates: (ids) => ipcRenderer.invoke("todo:reorderTemplates", ids),
    getDaily: (date) => ipcRenderer.invoke("todo:getDaily", date),
    addInstance: (input) => ipcRenderer.invoke("todo:addInstance", input),
    updateInstance: (input) => ipcRenderer.invoke("todo:updateInstance", input),
    deleteInstance: (id) => ipcRenderer.invoke("todo:deleteInstance", id),
    bumpProgress: (kind, amount, date) => ipcRenderer.invoke("todo:bumpProgress", { kind, amount, date }),
    carryOver: (ids, date) => ipcRenderer.invoke("todo:carryOver", { ids, date }),
    getStreak: (days) => ipcRenderer.invoke("todo:getStreak", days),
  },

  // 笔记与知识库
  note: {
    save: (input) => ipcRenderer.invoke("note:save", input),
    saveBatch: (input) => ipcRenderer.invoke("note:saveBatch", input),
    list: (options) => ipcRenderer.invoke("note:list", options),
    get: (id) => ipcRenderer.invoke("note:get", id),
    remove: (id) => ipcRenderer.invoke("note:delete", id),
    search: (keyword, options) => ipcRenderer.invoke("note:search", { keyword, options }),
    candidates: (options) => ipcRenderer.invoke("note:candidates", options),
    planEdit: (input) => ipcRenderer.invoke("note:planEdit", input),
    applyEdit: (input) => ipcRenderer.invoke("note:applyEdit", input),
    classify: (input) => ipcRenderer.invoke("note:classify", input),
    tags: () => ipcRenderer.invoke("note:tags"),
    tree: () => ipcRenderer.invoke("note:tree"),
    modules: (subjectId) => ipcRenderer.invoke("note:modules", subjectId),
    tutor: (input) => ipcRenderer.invoke("note:tutor", input),
    addImage: (input) => ipcRenderer.invoke("note:addImage", input),
    removeImage: (input) => ipcRenderer.invoke("note:removeImage", input),
    solveFigure: (ir) => ipcRenderer.invoke("note:solveFigure", ir),
  },

  // Obsidian 联动：笔记双向同步 / 知识地图 / 仓库设置
  obsidian: {
    status: () => ipcRenderer.invoke("obsidian:status"),
    sync: () => ipcRenderer.invoke("obsidian:sync"),
    mindmap: () => ipcRenderer.invoke("obsidian:mindmap"),
    refresh: () => ipcRenderer.invoke("obsidian:refresh"),
    openMap: () => ipcRenderer.invoke("obsidian:openMap"),
    openVault: () => ipcRenderer.invoke("obsidian:openVault"),
    openNote: (noteId) => ipcRenderer.invoke("obsidian:openNote", noteId),
    revealNote: (noteId) => ipcRenderer.invoke("obsidian:revealNote", noteId),
    notePath: (noteId) => ipcRenderer.invoke("obsidian:notePath", noteId),
    openFolder: () => ipcRenderer.invoke("obsidian:openFolder"),
    chooseVault: () => ipcRenderer.invoke("obsidian:chooseVault"),
    setVault: (dir) => ipcRenderer.invoke("obsidian:setVault", dir),
    setAutoSync: (enabled) => ipcRenderer.invoke("obsidian:setAutoSync", enabled),
    advanced: (command) => ipcRenderer.invoke("obsidian:advanced", command),
    onNotesPulled: (handler) => {
      const listener = (_event, pulled) => handler(pulled);
      ipcRenderer.on("obsidian:notesPulled", listener);
      return () => ipcRenderer.removeListener("obsidian:notesPulled", listener);
    },
  },

  // 申论
  essay: {
    savePrompt: (input) => ipcRenderer.invoke("essay:savePrompt", input),
    listPrompts: (options) => ipcRenderer.invoke("essay:listPrompts", options),
    getPrompt: (id) => ipcRenderer.invoke("essay:getPrompt", id),
    deletePrompt: (id) => ipcRenderer.invoke("essay:deletePrompt", id),
    saveAttempt: (input) => ipcRenderer.invoke("essay:saveAttempt", input),
    listAttempts: (options) => ipcRenderer.invoke("essay:listAttempts", options),
    getAttempt: (id) => ipcRenderer.invoke("essay:getAttempt", id),
    deleteAttempt: (id) => ipcRenderer.invoke("essay:deleteAttempt", id),
    recommend: (options) => ipcRenderer.invoke("essay:recommend", options),
  },

  app: {
    getInfo: () => ipcRenderer.invoke("app:getInfo"),
    getUpdateState: () => ipcRenderer.invoke("app:getUpdateState"),
    checkForUpdates: () => ipcRenderer.invoke("app:checkForUpdates"),
    quitAndInstallUpdate: () => ipcRenderer.invoke("app:quitAndInstallUpdate"),
    openReleasePage: () => ipcRenderer.invoke("app:openReleasePage"),
    openExternal: (targetUrl) => ipcRenderer.invoke("app:openExternal", targetUrl),
    getProfile: () => ipcRenderer.invoke("app:getProfile"),
    saveProfile: (input) => ipcRenderer.invoke("app:saveProfile", input),
    onUpdateState: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("app:update-state", listener);
      return () => ipcRenderer.removeListener("app:update-state", listener);
    },
  },

  paper: {
    exportPdf: (payload) => ipcRenderer.invoke("paper:exportPdf", payload),
  },

  // AI 助教（合并后的统一入口：答疑 + 动作）
  aiChat: {
    getContext: () => ipcRenderer.invoke("aiChat:getContext"),
    chat: (payload = {}) => ipcRenderer.invoke("aiChat:chat", payload),
    structureChatLog: (payload = {}) => ipcRenderer.invoke("aiChat:structureChatLog", payload),
    importChatLog: (payload = {}) => ipcRenderer.invoke("aiChat:importChatLog", payload),
    importShareLink: (payload = {}) => ipcRenderer.invoke("aiChat:importShareLink", payload),
    commitShareImport: (payload = {}) => ipcRenderer.invoke("aiChat:commitShareImport", payload),
    chatStreamStart: (payload = {}) => ipcRenderer.invoke("aiChat:chatStreamStart", payload),
    chatStreamCancel: (requestId) => ipcRenderer.invoke("aiChat:chatStreamCancel", requestId),
    onEvent: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("aiChat:event", listener);
      return () => ipcRenderer.removeListener("aiChat:event", listener);
    },
    saveMessageImages: (input = {}) => ipcRenderer.invoke("aiChat:saveMessageImages", input),
    readImage: (relativePath) => ipcRenderer.invoke("aiChat:readImage", relativePath),
    imageStats: (sessionId) => ipcRenderer.invoke("aiChat:imageStats", sessionId),
    cleanupImages: () => ipcRenderer.invoke("aiChat:cleanupImages"),
    updateMessageMeta: (input = {}) => ipcRenderer.invoke("aiChat:updateMessageMeta", input),
    setSessionContext: (input = {}) => ipcRenderer.invoke("aiChat:setSessionContext", input),
    saveSessionAnalysis: (input = {}) => ipcRenderer.invoke("aiChat:saveSessionAnalysis", input),
    // 另一个窗口往同一会话里写了消息：本窗口要重新拉一次，避免两边记忆看起来不同步
    onSessionTouched: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("aiChat:sessionTouched", listener);
      return () => ipcRenderer.removeListener("aiChat:sessionTouched", listener);
    },
  },

  /**
   * 学科分析独立窗口。
   * 窗口进程启动时带一次性 token，seed 留在主进程内存里按 token 取，
   * 避免把整道题的图片塞进 URL。
   */
  analysisWindow: (() => {
    const arg = (process.argv || []).find((item) => String(item).startsWith("--openexam-analysis-token="));
    const token = arg ? String(arg).split("=").slice(1).join("=") : "";
    return {
      isAnalysisWindow: Boolean(token),
      token,
      open: (payload = {}) => ipcRenderer.invoke("analysis:openWindow", payload),
      getLaunch: () => (token
        ? ipcRenderer.invoke("analysis:launch", token)
        : Promise.resolve({ success: false, error: "not-analysis-window" })),
      returnToChat: (payload = {}) => ipcRenderer.invoke("analysis:returnToChat", payload),
      close: () => ipcRenderer.invoke("analysis:closeWindow"),
    };
  })(),

  // 主窗口监听：分析窗口要求「回到同一个 AI 会话」
  onAnalysisReturnToChat: (handler) => {
    if (typeof handler !== "function") return () => {};
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on("analysis:returnToChat", listener);
    return () => ipcRenderer.removeListener("analysis:returnToChat", listener);
  },

  // 手机扫码传图（临时局域网服务，用完即关）
  phoneUpload: {
    start: (options = {}) => ipcRenderer.invoke("phoneUpload:start", options),
    stop: () => ipcRenderer.invoke("phoneUpload:stop"),
    status: () => ipcRenderer.invoke("phoneUpload:status"),
    onEvent: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("phoneUpload:event", listener);
      return () => ipcRenderer.removeListener("phoneUpload:event", listener);
    },
  },

  // 科目体系（学习平台）
  subject: {
    save: (input) => ipcRenderer.invoke("subject:save", input),
    list: () => ipcRenderer.invoke("subject:list"),
    get: (id) => ipcRenderer.invoke("subject:get", id),
    stats: (id) => ipcRenderer.invoke("subject:stats", id),
    remove: (id) => ipcRenderer.invoke("subject:delete", id),
    textbookPage: (subjectId, page) => ipcRenderer.invoke("subject:textbookPage", { subjectId, page }),
    saveTextbook: (input) => ipcRenderer.invoke("subject:saveTextbook", input),
    saveTextbookPage: (input) => ipcRenderer.invoke("subject:saveTextbookPage", input),
    saveTextbookPageImage: (input) => ipcRenderer.invoke("subject:saveTextbookPageImage", input),
    saveTextbookFigures: (input) => ipcRenderer.invoke("subject:saveTextbookFigures", input),
    mineruDetect: () => ipcRenderer.invoke("subject:mineruDetect"),
    parseTextbookLocal: (input) => ipcRenderer.invoke("subject:parseTextbookLocal", input),
    onMineruProgress: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("subject:mineruProgress", listener);
      return () => ipcRenderer.removeListener("subject:mineruProgress", listener);
    },
    getPathForFile: (file) => {
      try {
        const { webUtils } = require("electron");
        return webUtils.getPathForFile(file);
      } catch {
        return file?.path || "";
      }
    },
    textbookProgress: (subjectId) => ipcRenderer.invoke("subject:textbookProgress", subjectId),
    failTextbook: (input) => ipcRenderer.invoke("subject:failTextbook", input),
    resetTextbook: (subjectId) => ipcRenderer.invoke("subject:resetTextbook", subjectId),
    generateInventory: (input) => ipcRenderer.invoke("subject:generateInventory", input),
    planInventory: (input) => ipcRenderer.invoke("subject:planInventory", input),
    chapterStructure: (input) => ipcRenderer.invoke("subject:chapterStructure", input),
    saveChapterStructure: (input) => ipcRenderer.invoke("subject:saveChapterStructure", input),
    rebuildChapterStructure: (input) => ipcRenderer.invoke("subject:rebuildChapterStructure", input),
    generateQuestions: (input) => ipcRenderer.invoke("subject:generateQuestions", input),
    onInventoryProgress: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("subject:inventory:progress", listener);
      return () => ipcRenderer.removeListener("subject:inventory:progress", listener);
    },
    onQuestionsProgress: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("subject:questions:progress", listener);
      return () => ipcRenderer.removeListener("subject:questions:progress", listener);
    },
  },

  // 学科分析插件：列表 / 启停 / 导入 / 结构化识别 / 计算 / 讲解
  plugins: {
    list: () => ipcRenderer.invoke("plugins:list"),
    listAiActions: () => ipcRenderer.invoke("plugins:listAiActions"),
    executeAiAction: (payload) => ipcRenderer.invoke("plugins:executeAiAction", payload),
    devMode: () => ipcRenderer.invoke("plugins:devMode"),
    detail: (id) => ipcRenderer.invoke("plugins:detail", id),
    forSubject: (subjectId) => ipcRenderer.invoke("plugins:forSubject", subjectId),
    setEnabled: (id, enabled) => ipcRenderer.invoke("plugins:setEnabled", { id, enabled }),
    importFile: () => ipcRenderer.invoke("plugins:import"),
    importFromPath: (filePath) => ipcRenderer.invoke("plugins:importFile", filePath),
    remove: (id, options = {}) => ipcRenderer.invoke("plugins:remove", { id, ...options }),
    restore: (payload) => ipcRenderer.invoke("plugins:restore", typeof payload === "string" ? { id: payload } : payload),
    inspect: (id) => ipcRenderer.invoke("plugins:inspect", id),
    deleted: () => ipcRenderer.invoke("plugins:deleted"),
    purgeDeleted: (id) => ipcRenderer.invoke("plugins:purgeDeleted", { id }),
    rootInfo: () => ipcRenderer.invoke("plugins:rootInfo"),
    bundledStatus: () => ipcRenderer.invoke("plugins:bundledStatus"),
    seedBundled: (payload) => ipcRenderer.invoke("plugins:seedBundled", payload),
    updateBundled: (payload) => ipcRenderer.invoke("plugins:updateBundled", payload),
    migrationPlan: () => ipcRenderer.invoke("plugins:migrationPlan"),
    migrate: (payload = {}) => ipcRenderer.invoke("plugins:migrate", payload),
    migrationLast: () => ipcRenderer.invoke("plugins:migrationLast"),
    migrationRollback: (payload = {}) => ipcRenderer.invoke("plugins:migrationRollback", payload),
    repoList: () => ipcRenderer.invoke("plugins:repoList"),
    checkUpdates: (payload = {}) => ipcRenderer.invoke("plugins:checkUpdates", payload),
    installFromRepo: (payload = {}) => ipcRenderer.invoke("plugins:installFromRepo", payload),
    installLocalPackage: (payload = {}) => ipcRenderer.invoke("plugins:installLocalPackage", payload),
    autoImport: (payload = {}) => ipcRenderer.invoke("plugins:autoImport", payload),
    update: (payload = {}) => ipcRenderer.invoke("plugins:update", payload),
    extract: (payload) => ipcRenderer.invoke("plugins:extract", payload),
    solve: (payload) => ipcRenderer.invoke("plugins:solve", payload),
    transform: (payload) => ipcRenderer.invoke("plugins:transform", payload),
    solvePower: (payload) => ipcRenderer.invoke("plugins:solvePower", payload),
    explain: (payload) => ipcRenderer.invoke("plugins:explain", payload),
    assist: (payload) => ipcRenderer.invoke("plugins:assist", payload),
    orchestrate: (payload = {}) => ipcRenderer.invoke("plugins:orchestrate", payload),
    onOrchestrateEvent: (handler) => {
      const listener = (_event, data) => handler(data);
      ipcRenderer.on("plugins:orchestrate:event", listener);
      return () => ipcRenderer.removeListener("plugins:orchestrate:event", listener);
    },
  },

  // 存储与同步：学习数据根（只读）/ 插件根 / 同步根
  storage: {
    getConfig: () => ipcRenderer.invoke("storage:getConfig"),
    validateRoot: (payload) => ipcRenderer.invoke("storage:validateRoot", payload),
    setPluginRoot: (payload) => ipcRenderer.invoke("storage:setPluginRoot", payload),
    setSyncRoot: (payload) => ipcRenderer.invoke("storage:setSyncRoot", payload),
    initPluginRoot: (payload) => ipcRenderer.invoke("storage:initPluginRoot", payload),
    chooseDirectory: (payload) => ipcRenderer.invoke("storage:chooseDirectory", payload),
    openRoot: (payload) => ipcRenderer.invoke("storage:openRoot", payload),
    translationStatus: () => ipcRenderer.invoke("storage:translationStatus"),
    migrateTranslation: (payload) => ipcRenderer.invoke("storage:migrateTranslation", payload),
    planMigration: () => ipcRenderer.invoke("storage:planMigration"),
    runMigration: (payload) => ipcRenderer.invoke("storage:runMigration", payload),
    lastMigration: () => ipcRenderer.invoke("storage:lastMigration"),
    rollbackMigration: (payload) => ipcRenderer.invoke("storage:rollbackMigration", payload),
    cleanupEmptyLegacyTables: () => ipcRenderer.invoke("storage:cleanupEmptyLegacyTables"),
    trashList: () => ipcRenderer.invoke("storage:trashList"),
    trashRestore: (id) => ipcRenderer.invoke("storage:trashRestore", { id }),
    trashRemove: (id) => ipcRenderer.invoke("storage:trashRemove", { id }),
  },

  // 移动端互通：局域网 HTTP 网关（手机浏览器扫码学习）
  interop: {
    start: () => ipcRenderer.invoke("interop:start"),
    stop: () => ipcRenderer.invoke("interop:stop"),
    status: () => ipcRenderer.invoke("interop:status"),
    refreshCode: () => ipcRenderer.invoke("interop:refreshCode"),
    revokeDevices: () => ipcRenderer.invoke("interop:revokeDevices"),
    setAllowPublic: (value) => ipcRenderer.invoke("interop:setAllowPublic", Boolean(value)),
  },

  // 双端同步：个人云盘同步目录 / 局域网共享
  sync: {
    getStatus: () => ipcRenderer.invoke("sync:getStatus"),
    run: (payload) => ipcRenderer.invoke("sync:run", payload),
    setSessionSync: (payload) => ipcRenderer.invoke("sync:setSessionSync", payload),
    openConflicts: () => ipcRenderer.invoke("sync:openConflicts"),
    listConflicts: () => ipcRenderer.invoke("sync:listConflicts"),
    resolveConflict: (payload) => ipcRenderer.invoke("sync:resolveConflict", payload),
  },

  // 审计日志（W11）：同步 / 备份 / 恢复 / 冲突 / 报告等敏感操作留痕
  audit: {
    list: (payload) => ipcRenderer.invoke("audit:list", payload),
    clear: () => ipcRenderer.invoke("audit:clear"),
  },

  // 通用报告导出（W11）：渲染层传入自包含 HTML，主进程打印成 PDF
  report: {
    exportPdf: (payload) => ipcRenderer.invoke("report:exportPdf", payload),
  },

  // 题目资产：把 openexam-asset:// 引用读成多模态请求可用的 base64
  assets: {
    toBase64: (url) => ipcRenderer.invoke("assets:toBase64", url),
  },

  // 题目级分析缓存：同题复用分析结果（不重复读题 / 不重复求解）
  analysis: {
    getCache: (payload = {}) => ipcRenderer.invoke("analysis:getCache", payload),
    saveCache: (payload = {}) => ipcRenderer.invoke("analysis:saveCache", payload),
    deleteCache: (payload = {}) => ipcRenderer.invoke("analysis:deleteCache", payload),
  },

  // 运行环境：MinerU / Python 真实检测 + 一键安装，Obsidian 安装状态
  runtimeEnv: {
    detect: (options = {}) => ipcRenderer.invoke("runtimeEnv:detect", options),
    install: (input = {}) => ipcRenderer.invoke("runtimeEnv:install", input),
    cancel: () => ipcRenderer.invoke("runtimeEnv:cancel"),
    getState: () => ipcRenderer.invoke("runtimeEnv:state"),
    choosePython: () => ipcRenderer.invoke("runtimeEnv:choosePython"),
    useLegacy: (input = {}) => ipcRenderer.invoke("runtimeEnv:useLegacy", input),
    onProgress: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("mineruEnv:progress", listener);
      return () => ipcRenderer.removeListener("mineruEnv:progress", listener);
    },
  },

  // 资料管理：主教材（权威）+ 补充资料（辅助）
  materials: {
    list: (subjectId) => ipcRenderer.invoke("materials:list", subjectId),
    pickFiles: () => ipcRenderer.invoke("materials:pickFiles"),
    pickPrimary: () => ipcRenderer.invoke("materials:pickPrimary"),
    add: (input) => ipcRenderer.invoke("materials:add", input),
    remove: (input) => ipcRenderer.invoke("materials:remove", input),
    parse: (input) => ipcRenderer.invoke("materials:parse", input),
    uploadPrimary: (input) => ipcRenderer.invoke("materials:uploadPrimary", input),
    cancelPrimary: (subjectId) => ipcRenderer.invoke("materials:cancelPrimary", subjectId),
    onChanged: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("materials:changed", listener);
      return () => ipcRenderer.removeListener("materials:changed", listener);
    },
  },

  // AI API
  ai: {
    testConnection: (settings) => ipcRenderer.invoke("ai:testConnection", settings),
    transcribePage: (settings, imageBase64, mimeType, requestId, options = {}) =>
      ipcRenderer.invoke("ai:transcribePage", { settings, imageBase64, mimeType, requestId, withFigures: Boolean(options.withFigures) }),
    recognizeQuestions: (settings, imageBase64, mimeType, requestId) =>
      ipcRenderer.invoke("ai:recognizeQuestions", { settings, imageBase64, mimeType, requestId }),
    recognizeAnswers: (settings, imageBase64, mimeType, requestId) =>
      ipcRenderer.invoke("ai:recognizeAnswers", { settings, imageBase64, mimeType, requestId }),
    structureQuestionsFromText: (settings, text, options, requestId) =>
      ipcRenderer.invoke("ai:structureQuestionsFromText", { settings, text, options, requestId }),
    structureAnswersFromText: (settings, text, options, requestId) =>
      ipcRenderer.invoke("ai:structureAnswersFromText", { settings, text, options, requestId }),
    matchQuestionAnswers: (settings, questions, answers, options, requestId) =>
      ipcRenderer.invoke("ai:matchQuestionAnswers", { settings, questions, answers, options, requestId }),
    cancelRecognition: (requestId) => ipcRenderer.invoke("ai:cancelRecognition", requestId),
    reclassifyPaper: (settings, paperId, options, requestId) =>
      ipcRenderer.invoke("ai:reclassifyPaper", { settings, paperId, options, requestId }),
    reclassifyQuestions: (settings, questionIds, options, requestId) =>
      ipcRenderer.invoke("ai:reclassifyQuestions", { settings, questionIds, ...(options || {}), requestId }),
    classifySubject: (settings, payload, requestId) =>
      ipcRenderer.invoke("ai:classifySubject", { settings, ...(payload || {}), requestId }),
    onReclassifyProgress: (handler) => {
      if (typeof handler !== "function") return () => {};
      const listener = (_event, payload) => handler(payload);
      ipcRenderer.on("ai:reclassify:progress", listener);
      return () => ipcRenderer.removeListener("ai:reclassify:progress", listener);
    },
    chat: (settings, messages, subjectId) =>
      ipcRenderer.invoke("ai:chat", { settings, messages, subjectId }),
    generatePaper: (settings, config) =>
      ipcRenderer.invoke("ai:generatePaper", { settings, config }),
    gradeEssay: (settings, payload) =>
      ipcRenderer.invoke("ai:gradeEssay", { settings, payload }),
    recognizeEssay: (settings, imageBase64, mimeType) =>
      ipcRenderer.invoke("ai:recognizeEssay", { settings, imageBase64, mimeType }),
    gradeHandwrittenAnswer: (settings, payload, imageBase64, mimeType) =>
      ipcRenderer.invoke("ai:gradeHandwrittenAnswer", { settings, payload, imageBase64, mimeType }),
  }
});

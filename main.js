const { app, BrowserWindow, nativeTheme, ipcMain, nativeImage, protocol, shell, dialog, screen } = require("electron");
// 必须先于其他 require：捕获应用内全部 ipcMain.handle 注册，供平板互通层 1:1 直通复用
require("./src/main/interop/ipcRegistry.js").installCapture();
const path = require("path");
const fs = require("fs");
const { spawn } = require("child_process");
const database = require("./src/main/database.js");
const translationReview = require("./src/main/translationReview.js");
const paperExport = require("./src/main/paperExport.js");
const updater = require("./src/main/updater.js");
const questionAssets = require("./src/main/questionAssets.js");
const dataBackup = require("./src/main/dataBackup.js");
const databaseBackup = require("./src/main/databaseBackup.js");
const auditLog = require("./src/main/auditLog.js");
const noteTutor = require("./src/main/noteTutor.js");
const noteAssets = require("./src/main/noteAssets.js");
const wrongAssets = require("./src/main/wrongAssets.js");
const obsidianSync = require("./src/main/obsidian/index.js");
const runtimeEnv = require("./src/main/runtimeEnv.js");
const subjectClassify = require("./src/main/subjectClassify.js");
const analysisPlugins = require("./src/main/plugins/index.js");
const dataTrash = require("./src/main/dataTrash.js");
const { createStorageConfig } = require("./src/main/storage/config.js");
const storageLayout = require("./src/main/storage/layout.js");
const pathGuard = require("./src/main/storage/pathGuard.js");
const translationMigrate = require("./src/main/storage/translationMigrate.js");
const practiceService = require("./src/main/english/practice/practiceService.js");
const templateService = require("./src/main/english/practice/templateService.js");
const viewPositionStore = require("./src/main/english/viewPositionStore.js");
const ratingService = require("./src/main/english/practice/ratingService.js");
const noteService = require("./src/main/english/practice/noteService.js");
const treeService = require("./src/main/english/practice/treeService.js");
const sentenceService = require("./src/main/english/practice/sentenceService.js");
const paperService = require("./src/main/english/paper/papers.js");
const interop = require("./src/main/interop/index.js");
const aiTaskRegistry = require("./src/main/english/aiTaskRegistry.js");

/**
 * W7 - 英语插件统一 AI 补全入口：允许渲染层传入 settings（换模型重试）与 requestId（取消）。
 * 未传 settings 时沿用数据库里的全局 AI 配置；requestId 用来登记 AbortController，支持取消/中断旧请求。
 */
function englishAiComplete(options = {}) {
  const { settings, requestId, ...rest } = options;
  const controller = aiTaskRegistry.start(requestId);
  const signal = aiTaskRegistry.combine(rest.signal, controller ? controller.signal : null);
  return require("./src/main/ai/index.js")
    .complete(settings || database.getAISettings(), { ...rest, signal })
    .finally(() => aiTaskRegistry.finish(requestId));
}

/**
 * W8-M4 平台联动：英语每完成一次卡片判分（观看跟打 / 小测 / 错词复练），
 * 就把今天「英语词汇积累」待办（kind=vocab）进度 +1。
 * 幂等：以「当天 + 卡片 id」去重，同一张卡一天只计一次，避免重复提交/重试把待办刷爆。
 * 任何异常都吞掉，绝不打断复习主流程。
 */
function bumpEnglishVocabTodo(cardId) {
  try {
    const id = String(cardId || '');
    if (!id) return;
    // W9-g 时区统一：去重键里的「当天」必须用本地日期，不能用 toISOString 的 UTC 日期，
    // 否则深夜（UTC 已跨天、本地未跨天）会和 studyPlan 的本地 day 对不上，导致待办重复/漏记。
    const _now = new Date();
    const day = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
    const key = `english:vocabTodoBump:${day}`;
    let map = {};
    try {
      const row = database.getAppPreference(key);
      map = row && row.value ? JSON.parse(row.value) : {};
    } catch { map = {}; }
    if (!map || typeof map !== 'object') map = {};
    if (map[id]) return;
    map[id] = 1;
    database.setAppPreference(key, JSON.stringify(map));
    require("./src/main/studyPlan.js").bumpTodoProgress('vocab', 1);
  } catch (error) {
    console.warn("[EnglishInterop] 回写英语词汇待办失败:", (error && error.message) || error);
  }
}

// 包一层 submitReview：所有复习判分都汇聚到此函数，统一回写今日词汇待办。
// quizSession / interop / IPC 都通过 translationReview.submitReview 属性调用，替换属性即可全覆盖。
const _origSubmitReview = translationReview.submitReview;
translationReview.submitReview = function patchedSubmitReview(input = {}) {
  const result = _origSubmitReview(input);
  try {
    const cardId = (result && result.cardId) || (input && input.cardId);
    if (cardId) bumpEnglishVocabTodo(cardId);
  } catch { /* 回写失败不影响判分结果 */ }
  return result;
};

const englishDataDir = require("./src/main/english/dataDir.js");
const englishDoctor = require("./src/main/english/doctor.js");
const aiActionRegistry = require("./src/main/plugins/aiActionRegistry.js");
const englishAiActions = require("./src/main/english/aiActions.js");
const { createRecords } = require("./src/main/storage/records.js");
const { createMigrationService } = require("./src/main/storage/migration.js");
const { createSyncService } = require("./src/main/storage/sync.js");
const { validateCitations } = require("./src/main/materialContext.js");
const parseProcesses = require("./src/main/parseProcesses.js");
const { parseKnowledgeSummaryTaxonomy, MODULE_LABELS } = require("./src/shared/knowledgeTaxonomy");
const { formatAIResult } = require("./src/shared/textbookFormat.js");

const APP_ICON_PATH = path.join(__dirname, "src", "renderer", "assets", "openexam-app-icon.png");
const APP_ICON = nativeImage.createFromPath(APP_ICON_PATH);

// 测试 / 便携模式：把用户数据目录指到临时副本，避免读写真实用户数据
if (process.env.OPENEXAM_USER_DATA_DIR) {
  app.setPath("userData", path.resolve(process.env.OPENEXAM_USER_DATA_DIR));
} else {
  // 统一存储布局：D:\StudyStudio 下 data（学习资料）与 plugins（插件）同级
  try {
    const prepared = storageLayout.prepareStorageLayout({ app });
    if (prepared.userDataDir) {
      fs.mkdirSync(prepared.userDataDir, { recursive: true });
      app.setPath("userData", prepared.userDataDir);
      app.setPath("sessionData", prepared.userDataDir);
    }
    if (prepared.migrated) console.log(`[Storage] 学习资料目录：${prepared.dataDir}`);
    if (prepared.pluginMigrated) console.log(`[Storage] 插件目录已迁移到：${prepared.pluginDir}`);
    for (const warning of prepared.warnings) console.warn(`[Storage] ${warning}`);
  } catch (error) {
    console.warn("[Storage] 存储布局准备失败，继续使用默认目录：", error?.message || error);
  }
}

// 存储根配置：学习数据根由上面的布局决定，插件根默认 D:\StudyStudio\plugins
const storage = createStorageConfig({ app, database });
const migrationService = createMigrationService({ storage, database });
const syncService = createSyncService({ database, storage });

protocol.registerSchemesAsPrivileged([{
  scheme: questionAssets.ASSET_SCHEME,
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
    corsEnabled: true,
  },
}, {
  // 外置插件页面代码协议：plugin://<pluginId>/web/*，由宿主运行时动态 import()
  scheme: 'plugin',
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    stream: true,
    corsEnabled: true,
  },
}]);

const createWindow = () => {
  const win = new BrowserWindow({
    width: 1200,
    height: 680,
    minWidth: 1000,
    minHeight: 580,
    backgroundColor: "#ffffff",
    show: false,
    icon: APP_ICON_PATH,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 12, y: 22 },
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });

  win.once("ready-to-show", () => win.show());

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    win.loadURL(devServerUrl);
    if (['1', 'true', 'yes'].includes(String(process.env.OPENEXAM_DEVTOOLS || '').toLowerCase())) {
      win.webContents.openDevTools({ mode: "detach" });
    }

    // Forward renderer console errors to terminal
    win.webContents.on('console-message', (event, level, message, line, sourceId) => {
      if (level >= 2) { // warnings and errors
        console.error(`[Renderer] ${message}`);
      }
    });

    // Do not fs.watch + app.exit() here: under `concurrently -k` that kills Vite and leaves a blank Electron window.
    return win;
  }


  win.loadFile(path.join(__dirname, "dist", "index.html"));
  return win;
};

/**
 * 学科分析独立窗口。
 *
 * 主窗口只负责 AI 答疑，分析工作台放到自己的窗口里：可以拖动、缩放、最小化、最大化，
 * 用户能一边看主窗口的答疑，一边在分析窗口里对照电路图和计算步骤。
 * seed（题干 / 图片 / sessionId）体积可能很大，走 URL 传会撑爆命令行长度，
 * 所以留在主进程内存里，窗口通过一次性 token 拉取。
 */
const analysisWindows = new Map();
let analysisWindowSeq = 0;
let mainWindow = null;

const loadRendererEntry = (win, hash) => {
  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    win.loadURL(`${String(devServerUrl).replace(/#.*$/, '')}#${hash}`);
    return;
  }
  win.loadFile(path.join(__dirname, "dist", "index.html"), { hash });
};

const createAnalysisWindow = ({ pluginId, seed } = {}) => {
  // 同一道题（或同一个会话）只留一个分析窗口：再点一次就把已开的窗口抬到前面，
  // 免得用户点两下开出一堆一模一样的窗口。
  const identity = `${pluginId || ''}::${seed?.questionId || seed?.sessionId || ''}`;
  if (identity !== '::') {
    for (const [token, entry] of analysisWindows) {
      if (entry.identity !== identity || entry.win.isDestroyed()) continue;
      if (entry.win.isMinimized()) entry.win.restore();
      entry.win.show();
      entry.win.focus();
      return token;
    }
  }

  const token = `aw_${Date.now().toString(36)}_${++analysisWindowSeq}`;

  // 默认贴着主窗口右下错开摆，用户不用先把它从主窗口底下拖出来；
  // 放不下就退回屏幕居中。
  let bounds = {};
  try {
    const parent = mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null;
    if (parent) {
      const work = screen.getDisplayMatching(parent).workArea;
      const width = Math.min(1280, Math.max(960, work.width - 120));
      const height = Math.min(880, Math.max(620, work.height - 100));
      const x = Math.min(Math.max(parent.x + 72, work.x + 16), work.x + work.width - width - 16);
      const y = Math.min(Math.max(parent.y + 56, work.y + 16), work.y + work.height - height - 16);
      bounds = { width, height, x, y };
    }
  } catch { /* 取屏幕信息失败就用默认尺寸 */ }

  const win = new BrowserWindow({
    width: 1280,
    height: 880,
    ...bounds,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: "#ffffff",
    show: false,
    icon: APP_ICON_PATH,
    title: "AI 工作台",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      additionalArguments: [`--openexam-analysis-token=${token}`],
    },
  });

  analysisWindows.set(token, {
    win,
    identity,
    pluginId: String(pluginId || ''),
    seed: seed || null,
    createdAt: Date.now(),
  });

  win.once("ready-to-show", () => { win.show(); win.focus(); });
  win.on("closed", () => analysisWindows.delete(token));
  loadRendererEntry(win, "analysis");
  return token;
};

app.whenReady().then(() => {
  nativeTheme.themeSource = "light";

  if (!APP_ICON.isEmpty()) {
    app.setName("StudyStudio");
    if (process.platform === "darwin" && app.dock?.setIcon) {
      app.dock.setIcon(APP_ICON);
    }
  }

  questionAssets.registerProtocol();

  // 学科分析插件：插件统一在插件根加载；启用状态存 app_settings / plugin_registry
  analysisPlugins.attach({ app, database, storage });

  // 外置插件页面协议：plugin://<pluginId>/web/* —— 让插件前端代码随目录分发、运行时加载
  require("./src/main/plugins/webProtocol.js").registerPluginProtocol({
    getRoot: () => analysisPlugins.pluginRoot(),
  });

  // 首次运行：确保内置英语学习插件已部署到插件根（web/plugin.js + 离线词典），
  // 之后启动只在缺失且未被删除时补齐，绝不覆盖已有用户数据。
  try {
    const ensured = analysisPlugins.ensureBundledPlugin("english-learning");
    if (ensured && ensured.seeded && ensured.seeded.length) {
      console.log("[Plugins] 已安装内置插件：" + ensured.seeded.map((item) => item.id).join(", "));
    } else if (ensured && ensured.success === false) {
      console.warn("[Plugins] 内置插件自动安装失败：" + (ensured.error || ""));
    }
  } catch (error) {
    console.warn("[Plugins] 内置插件自动安装异常：" + (error && error.message ? error.message : error));
  }

  // 数据回收站：模板 / 旧库空表 / 插件删除记录统一走这里，保留 30 天或同类最近 5 条
  dataTrash.init({
    stateFile: path.join(analysisPlugins.pluginRoot(), ".studystudio", "data-trash.json"),
  });
  dataTrash.register("writing-template", {
    restore: (item) => {
      const db = translationReview.getPracticeDb();
      db.prepare("UPDATE writing_templates SET is_deleted = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), item.payload?.id);
      return { success: true };
    },
    purge: (item) => {
      const db = translationReview.getPracticeDb();
      db.prepare("DELETE FROM writing_templates WHERE id = ?").run(item.payload?.id);
      return { success: true };
    },
  });
  dataTrash.register("legacy-tables", {
    restore: (item) => {
      const mainDb = database.getDatabase();
      if (!mainDb) return { success: false, error: "数据库尚未初始化" };
      return translationMigrate.recreateTables(mainDb, item.payload?.tables || []);
    },
  });
  dataTrash.register("plugin-tombstone", {
    restore: (item) => analysisPlugins.restoreDeletedRecord({
      id: item.payload?.id,
      record: item.payload?.record,
    }),
  });
  dataTrash.register("paper", {
    restore: (item) => {
      const db = translationReview.getPracticeDb();
      db.prepare("UPDATE paper_documents SET is_deleted = 0, updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), item.payload?.id);
      return { success: true };
    },
    purge: (item) => {
      const db = translationReview.getPracticeDb();
      db.prepare("DELETE FROM paper_paragraphs WHERE paper_id = ?").run(item.payload?.id);
      db.prepare("DELETE FROM paper_documents WHERE id = ?").run(item.payload?.id);
      return { success: true };
    },
  });
  dataTrash.register("paper-sentence", {
    restore: (item) => {
      const db = translationReview.getPracticeDb();
      const now = new Date().toISOString();
      db.prepare("UPDATE paper_sentences SET is_deleted = 0, updated_at = ? WHERE id = ?")
        .run(now, item.payload?.id);
      const markIds = Array.isArray(item.payload?.markIds) ? item.payload.markIds : [];
      for (const markId of markIds) {
        db.prepare("UPDATE paper_marks SET is_deleted = 0, updated_at = ? WHERE id = ?").run(now, markId);
      }
      return { success: true };
    },
    purge: (item) => {
      const db = translationReview.getPracticeDb();
      db.prepare("DELETE FROM paper_sentences WHERE id = ?").run(item.payload?.id);
      return { success: true };
    },
  });

  // 英语学习插件：卡片数据落在插件私有库（迁移窗口内仍读主库旧表）
  try {
    translationReview.attach({ pluginDataStore: analysisPlugins.getDataStore() });
    practiceService.attach({
      getDb: () => translationReview.getPracticeDb(),
      listPracticeCards: (options) => translationReview.listPracticeCards(options),
      getPracticeCard: (cardId) => translationReview.getPracticeCard(cardId),
      listQuizPool: (options) => translationReview.listQuizPool(options),
      countOpenCardSessions: () => translationReview.countOpenCardSessions(),
    });
    viewPositionStore.attach({ getDb: () => translationReview.getPracticeDb() });
    templateService.attach({ getDb: () => translationReview.getPracticeDb() });
    ratingService.attach({ getDb: () => translationReview.getPracticeDb() });
    noteService.attach({ getDb: () => translationReview.getPracticeDb() });
    treeService.attach({
      getDb: () => translationReview.getPracticeDb(),
      aiStatus: () => translationReview.aiStatus(),
      aiComplete: async ({ system, messages, maxTokens = 600 }) => {
        const ai = require("./src/main/ai/index.js");
        const settings = database.getAISettings();
        const result = await ai.complete(settings, { system, messages, maxTokens, fast: true });
        return result && result.success ? result.content : "";
      },
    });
    // 词库数据修正：把误写进「可接受答案 / 推荐表达」的同根词与辨析注释迁回词族（幂等）
    try {
      const { fixKinMisfile } = require("./src/main/english/practice/kinMisfileFix.js");
      const fixed = fixKinMisfile({
        db: translationReview.getPracticeDb(),
        insertExtensions: treeService.insertExtensions,
        focusKeyOf: treeService.focusKeyOf,
        clearCache: treeService.clearCache,
      });
      if (fixed && fixed.cleaned) {
        console.log(`[词库] 修正了 ${fixed.cleaned} 张卡片的可接受答案 / 推荐表达，迁移 ${fixed.moved} 个同根拓展词`);
      }
    } catch (error) {
      console.warn("[词库] 同根词误入推荐表达修正失败:", error?.message || error);
    }
    sentenceService.attach({
      getDb: () => translationReview.getPracticeDb(),
      getPracticeCard: (cardId) => translationReview.getPracticeCard(cardId),
      aiStatus: () => translationReview.aiStatus(),
      aiComplete: async ({ system, messages, maxTokens = 800 }) => {
        const ai = require("./src/main/ai/index.js");
        const settings = database.getAISettings();
        const result = await ai.complete(settings, { system, messages, maxTokens, fast: true });
        return result && result.success ? result.content : "";
      },
    });
    englishDataDir.attach({ pluginDataStore: analysisPlugins.getDataStore() });
    englishDoctor.attach({
      pluginDataStore: analysisPlugins.getDataStore(),
      ensureSchema: (db) => translationReview.ensureSchema(db),
      getReadSource: () => translationReview.getReadSource(),
      reloadPlugins: () => analysisPlugins.listPlugins(),
      bundledRoot: analysisPlugins.bundledSourceRoot(),
    });
    aiActionRegistry.register('english-learning', { enabled: () => true, actions: englishAiActions });
  } catch (error) {
    console.warn("[EnglishLearning] 初始化插件数据域失败:", error?.message || error);
  }

  // 初始化数据库
  // 失败时不能让 whenReady 链静默 reject：那样窗口永远不会创建，进程却一直挂着，
  // 用户看到的就是「应用打不开」。
  try {
    database.initDatabase(undefined, {
      onMigrationProgress: (payload) => {
        try {
          BrowserWindow.getAllWindows().forEach((win) => {
            if (!win.isDestroyed()) win.webContents.send("migration:progress", payload);
          });
        } catch { /* 窗口尚未创建时忽略进度推送 */ }
      },
    });
  } catch (error) {
    console.error("[DB] 初始化失败:", error);
    dialog.showErrorBox(
      "StudyStudio 无法启动",
      `本地数据库打不开：${error?.message || error}\n\n`
      + "如果后台还有 StudyStudio 进程没退出，请先在任务管理器里结束它再重试；"
      + "仍然失败时，可以把数据目录下的 openexam.db-wal、openexam.db-shm 改名或删除后再打开。"
    );
    app.quit();
    return;
  }

  // 英语学习插件：启动即确保插件库结构就绪（空库先留存副本再建表）
  try {
    const englishReady = translationReview.initPluginData();
    if (englishReady?.backupPath) {
      console.log("[EnglishLearning] 检测到空库，已留存副本:", englishReady.backupPath);
    }
    if (!englishReady?.ok) {
      console.warn("[EnglishLearning] 插件库初始化未完成:", englishReady?.reason || "未知原因");
    }
  } catch (error) {
    console.warn("[EnglishLearning] 插件库初始化失败:", error?.message || error);
  }

  // 移动端互通：局域网 HTTP 网关（个人使用，按需开启；关闭即停）
  try {
    interop.configure({
      getStaticRoot: () => path.join(__dirname, "dist"),
      getDeviceId: () => {
        try { return storage.ensureDeviceId(); } catch { return ""; }
      },
      getVersion: () => app.getVersion(),
      getBuildTime: () => {
        try {
          return fs.statSync(app.getAppPath()).mtime.toISOString();
        } catch {
          return "";
        }
      },
      getDevicesPath: () => path.join(app.getPath("userData"), "interop-devices.json"),
      log: (message) => console.log(message),
    });
    interop.attach({ ipcMain });
  } catch (error) {
    console.warn("[Interop] 初始化失败:", error?.message || error);
  }

  // WP-07 本地自动备份：启动先检查当天是否已备份，运行中每小时再检查一次（同一天不会重复）
  const runAutoBackup = () => databaseBackup.maybeAutoBackup(database.getDatabase())
    .then((result) => {
      if (result?.backup && !result.skipped) {
        console.log(`[Backup] 已自动备份：${result.backup.name}`);
      }
    })
    .catch((error) => console.error('[Backup] 自动备份失败:', error?.message || error));
  runAutoBackup();
  const autoBackupTimer = setInterval(runAutoBackup, 60 * 60 * 1000);
  if (typeof autoBackupTimer.unref === 'function') autoBackupTimer.unref();

  // 启动对账：把清单笔记正文同步回 subjects.knowledge_summary，
  // 修正历史版本里「笔记改了、答疑/分类仍读旧快照」的分叉
  try {
    const reconciled = database.reconcileKnowledgeSummaries();
    if (reconciled.updated > 0) {
      console.log(`[Knowledge] 已同步 ${reconciled.updated} 个科目的知识清单快照`);
    }
  } catch (error) {
    console.error('[Knowledge] 启动同步知识清单失败:', error?.message || error);
  }

  // 笔记分类迁移：补齐 学科笔记 / 答疑笔记 / 知识清单 三类与章节归属
  // 必须在 Obsidian 同步前跑，否则首轮会按旧分类把笔记推进「未归类」
  try {
    const migratedNotes = database.migrateNoteTree();
    if (migratedNotes.updated > 0) {
      console.log(`[Notes] 已归类 ${migratedNotes.updated} 篇笔记（学科/清单/答疑）`);
    }
  } catch (error) {
    console.error('[Notes] 笔记分类迁移失败:', error?.message || error);
  }

  // Obsidian 联动：接管上下文、迁移旧仓库、跑一次同步、挂上自动拉取
  try {
    obsidianSync.attach({
      app,
      database,
      subjectManager: require("./src/main/subjectManager.js"),
      onNotesPulled: (pulled) => {
        for (const win of BrowserWindow.getAllWindows()) {
          win.webContents.send("obsidian:notesPulled", pulled);
        }
      },
    });
    const ready = obsidianSync.ensureReady();
    if (ready.migration?.migrated) {
      console.log(`[Obsidian] 已从旧位置迁移 ${ready.migration.copied} 个文件 → ${ready.vaultDir}`);
    }
    // 启动先拉后推：应用关着的时候用户在 Obsidian 里改的内容要先收进来，
    // 否则紧接着的推送会把它覆盖掉
    obsidianSync.refresh();
    obsidianSync.startAutoSync();
    console.log(`[Obsidian] 仓库：${ready.vaultDir}`);
  } catch (error) {
    console.error('[Obsidian] 初始化失败:', error?.message || error);
  }

  // 启动即补写上次中断/崩溃时未入库的暂存题目，确保用户传的题不会丢
  try {
    const recovered = database.recoverStagedImports();
    if (recovered.recovered > 0 || recovered.duplicates > 0) {
      console.log(`[Import] 启动恢复：补写 ${recovered.recovered} 道，跳过重复 ${recovered.duplicates} 道`);
    }
  } catch (error) {
    console.error('[Import] 启动恢复暂存题目失败:', error);
  }

  mainWindow = createWindow();
  // 主窗口一关就把分析窗口一起收掉：否则程序会只剩一个没有入口的分析窗口，
  // 用户在任务栏里点关闭也退不干净。
  mainWindow.on("closed", () => {
    for (const entry of analysisWindows.values()) {
      if (!entry.win.isDestroyed()) entry.win.close();
    }
    analysisWindows.clear();
    mainWindow = null;
  });
  updater.initUpdater();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createWindow();
    }
  });
}).catch((error) => {
  // 启动阶段任何未捕获异常都不能让应用「静默不显示」：记录日志并给出可见提示
  console.error("[App] 启动失败:", error);
  dialog.showErrorBox("StudyStudio 启动失败", String(error?.stack || error?.message || error));
  app.quit();
});

// IPC 处理器 - 学科分析独立窗口
ipcMain.handle("analysis:openWindow", (event, payload = {}) => {
  try {
    const token = createAnalysisWindow({
      pluginId: payload?.pluginId,
      seed: payload?.seed || null,
    });
    return { success: true, token };
  } catch (error) {
    return { success: false, error: error?.message || String(error) };
  }
});

// 分析窗口启动时按 token 取回 seed；取完不删，刷新页面还能复原
ipcMain.handle("analysis:launch", (event, token) => {
  const entry = analysisWindows.get(String(token || ''));
  if (!entry) return { success: false, error: "分析窗口已失效，请从主界面重新打开" };
  return {
    success: true,
    pluginId: entry.pluginId,
    seed: entry.seed,
    windowTitle: entry.seed?.questionLabel || entry.seed?.questionTitle || "",
  };
});

// 分析窗口里点「去 AI 答疑」：不自己开新会话，把主窗口切回同一个会话
ipcMain.handle("analysis:returnToChat", (event, payload = {}) => {
  const target = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (!target) return { success: false, error: "主窗口已关闭" };
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
  target.webContents.send("analysis:returnToChat", {
    sessionId: String(payload?.sessionId || ""),
    prompt: String(payload?.prompt || ""),
  });
  return { success: true };
});

ipcMain.handle("analysis:closeWindow", (event) => {
  const win = BrowserWindow.fromWebContents(event.sender);
  if (win && !win.isDestroyed()) win.close();
  return { success: true };
});

// IPC 处理器 - 数据库操作
ipcMain.handle("db:getPapers", () => {
  return database.getPapers();
});

ipcMain.handle("db:getQuestions", (event, paperId, limit) => {
  return database.getQuestionsByPaperId(paperId, limit);
});

ipcMain.handle("db:getQuestionsByIds", (event, ids) => {
  return database.getQuestionsByIds(ids || []);
});

// 题目补答案：文字答案与图片答案分开走，图片先落盘再写引用
ipcMain.handle("question:updateAnswer", (event, input = {}) => {
  return database.updateQuestionAnswer(input.questionId, input);
});

// 人工最小校正：分类（科目/模块/章节/知识点）与题干/选项，AI 判错时使用
ipcMain.handle("question:updateTaxonomy", (event, input = {}) => {
  return database.updateQuestionTaxonomy(input || {});
});
ipcMain.handle("question:updateContent", (event, input = {}) => {
  return database.updateQuestionContent(input || {});
});

// 缺答案题目让 AI 先给参考答案：只返回结果，是否入库由用户在答案面板确认
ipcMain.handle("question:aiAnswer", async (event, input = {}) => {
  const settings = input.settings || null;
  if (!settings?.apiKey) return { success: false, error: "还没配置 AI 模型，请先到「设置 → AI 模型」完成配置" };
  return aiService.solveQuestionAnswer(settings, input.question || {});
});

ipcMain.handle("question:addAnswerImage", (event, input = {}) => {
  const questionId = String(input.questionId || "").trim();
  if (!questionId) return { success: false, error: "题目 ID 不能为空" };
  const saved = questionAssets.saveAnswerImage({ questionId, dataUrl: input.dataUrl });
  if (!saved.success) return saved;
  try {
    const question = database.addQuestionAnswerImage(questionId, saved.url);
    return { ...saved, question };
  } catch (error) {
    // 写库失败时把刚落的文件删掉，避免留下无人引用的图片
    try { questionAssets.removeAnswerImage(saved.url); } catch { /* ignore */ }
    return { success: false, error: error?.message || "保存答案图片失败" };
  }
});

ipcMain.handle("question:removeAnswerImage", (event, input = {}) => {
  const questionId = String(input.questionId || "").trim();
  const url = String(input.url || "").trim();
  if (!questionId || !url) return { success: false, error: "题目 ID 和图片地址不能为空" };
  const removed = questionAssets.removeAnswerImage(url);
  if (!removed.success && removed.error === "不是有效的答案图片地址") return removed;
  try {
    const question = database.removeQuestionAnswerImage(questionId, url);
    return { success: true, question, fileRemoved: Boolean(removed.success) };
  } catch (error) {
    return { success: false, error: error?.message || "删除答案图片失败" };
  }
});

ipcMain.handle("db:savePracticeRecord", (event, record) => {
  database.savePracticeRecord(record);
  return true;
});

ipcMain.handle("db:getPracticeRecords", (event, options) => {
  if (options && typeof options === "object") return database.getPracticeRecordsPage(options);
  return database.getPracticeRecords();
});

ipcMain.handle("db:getPracticeRecordsPage", (event, options) => {
  return database.getPracticeRecordsPage(options || {});
});

ipcMain.handle("db:repairPracticeRecords", (event, input) => {
  return database.repairPracticeRecords(input || {});
});

// 迁移在启动时同步执行；此通道用于渲染层在数据页首屏前确认数据已就绪
ipcMain.handle("migration:waitReady", () => {
  return { ready: Boolean(database.getDatabase()) };
});

ipcMain.handle("db:addWrongQuestion", (event, input) => {
  database.addWrongQuestion(
    input?.questionId,
    input?.paperId,
    input?.userAnswer,
    input?.correctAnswer,
    input?.snapshot || null
  );
  return true;
});

ipcMain.handle("db:getWrongQuestions", (event, options) => {
  return database.getWrongQuestions(options || {});
});

ipcMain.handle("db:getWrongQuestionById", (event, id) => {
  return database.getWrongQuestionById(id);
});

ipcMain.handle("db:saveCustomWrongQuestion", (event, input) => {
  return database.saveCustomWrongQuestion(input || {});
});

ipcMain.handle("db:updateWrongQuestionTaxonomy", (event, input) => {
  return database.updateWrongQuestionTaxonomy(input || {});
});

ipcMain.handle("db:reviewWrongQuestion", (event, input) => {
  return database.reviewWrongQuestion(input?.id || input?.questionId, input?.outcome);
});

ipcMain.handle("db:removeWrongQuestion", (event, input) => {
  return database.removeWrongQuestion(input || "");
});

// 今日复习队列：错题阶梯到期 + 主动加入
ipcMain.handle("review:getTodayQueue", () => {
  return database.getTodayReviewQueue();
});

ipcMain.handle("review:addToday", (event, id) => {
  return database.addWrongQuestionToTodayReview(id);
});

// 每日一练：当天固定题组 / 断点续做 / 完成结果
ipcMain.handle("daily:get", (event, date) => {
  return database.getDailyPractice(date);
});

ipcMain.handle("daily:ensure", (event, input) => {
  return database.ensureDailyPractice(input || {});
});

ipcMain.handle("daily:complete", (event, input) => {
  return database.completeDailyPractice(input || {});
});

// 错题图片：存 userData/wrong-assets/<wrongId>/，返回 openexam-asset:// 引用
ipcMain.handle("wrong:addImage", (event, input) => {
  return wrongAssets.saveImage(input || {});
});

ipcMain.handle("wrong:removeImage", (event, input) => {
  return wrongAssets.removeImage(input || {});
});

ipcMain.handle("db:updatePracticeRecordScore", (event, input) => {
  return database.updatePracticeRecordScore(input || {});
});

ipcMain.handle("db:getCategoryStats", () => {
  return database.getCategoryStats();
});

ipcMain.handle("db:getKnowledgeGraph", () => {
  return database.getKnowledgeGraph();
});

ipcMain.handle("db:getReclassifyBatches", () => {
  return database.getReclassifyBatches();
});

// 知识图谱底层节点 → 该知识点下的题目
ipcMain.handle("db:getQuestionsByKnowledge", (event, options) => {
  return database.getQuestionsByKnowledge(options || {});
});

ipcMain.handle("db:getSmartRecommend", (event, options) => {
  return database.getSmartRecommend(options || {});
});

ipcMain.handle("db:getSubCategoryStats", (event, category) => {
  return database.getSubCategoryStats(category);
});

ipcMain.handle("db:getPracticeStats", () => {
  return database.getPracticeStats();
});

ipcMain.handle("db:resetStudyProgress", (event, category) => {
  return database.resetStudyProgress(category);
});

ipcMain.handle("db:importPaper", (event, { paperData, questions }) => {
  return database.importPaper(paperData, questions);
});

ipcMain.handle("db:appendImportedQuestions", (event, { paperId, questions } = {}) => {
  return database.appendImportedQuestions(paperId, questions);
});

ipcMain.handle("db:stageImportedQuestions", (event, input = {}) => {
  return database.stageImportedQuestions(input);
});

ipcMain.handle("db:updateStagedQuestions", (event, input = {}) => {
  return database.updateStagedQuestions(input);
});

ipcMain.handle("db:getPendingStagedQuestions", (event, input = {}) => {
  return database.getPendingStagedQuestions(input);
});

ipcMain.handle("db:getStagingSummary", (event, input = {}) => {
  return database.getStagingSummary(input);
});

ipcMain.handle("db:recoverStagedImports", (event, input = {}) => {
  return database.recoverStagedImports(input);
});

ipcMain.handle("db:clearStagedQuestions", (event, input = {}) => {
  return database.clearStagedQuestions(input);
});

ipcMain.handle("db:saveAIPaper", (event, { paperData, questions }) => {
  return database.saveAIPaper(paperData, questions);
});

ipcMain.handle("db:getImportedPapers", () => {
  return database.getImportedPapers();
});

ipcMain.handle("db:getSavedAIPapers", () => {
  return database.getSavedAIPapers();
});

ipcMain.handle("db:renameSavedPaper", (event, { paperId, title }) => {
  return database.renameSavedPaper(paperId, title);
});

ipcMain.handle("db:deleteSavedPaper", (event, { paperId }) => {
  return database.deleteSavedPaper(paperId);
});

ipcMain.handle("db:getQuestionsByCategory", (event, { category, subCategory, limit, shuffle } = {}) => {
  return database.getQuestionsByCategory(category, subCategory, limit, shuffle);
});

ipcMain.handle("db:getCategoryMaterialStats", (event, category) => {
  return database.getCategoryMaterialStats(category || "ziliao");
});

ipcMain.handle("db:getDailyStats", (event, days) => {
  return database.getDailyStats(days || 7);
});

ipcMain.handle("db:getStreakDays", () => {
  return database.getStreakDays();
});

ipcMain.handle("db:getTodayStats", () => {
  return database.getTodayStats();
});

// 中译英复习：独立数据域，不写题库 / 错题本 / 笔记
ipcMain.handle("translation:import", async (event, options = {}) => {
  const result = await dialog.showOpenDialog({
    title: "导入中译英词条",
    properties: ["openFile"],
    filters: [
      { name: "词条文件", extensions: ["docx", "csv", "tsv", "txt"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  if (result.canceled || !result.filePaths?.length) return { canceled: true };
  return translationReview.importFile(result.filePaths[0], options);
});

ipcMain.handle("translation:importPath", (event, { filePath, ...options } = {}) => {
  return translationReview.importFile(filePath, options);
});

// W9-b 一键导入内置示例词库（考研高频词 / 词组），供新用户零准备试用
ipcMain.handle("translation:importSamples", () => translationReview.importSampleDeck());

ipcMain.handle("translation:listDecks", () => translationReview.listDecks());
ipcMain.handle("translation:listTags", (event, filters = {}) => translationReview.listTags(filters || {}));
ipcMain.handle("translation:listCards", (event, filters = {}) => translationReview.listCards(filters));
ipcMain.handle("translation:listCardsPage", (event, filters = {}) => translationReview.listCardsPage(filters));
ipcMain.handle("translation:getQueue", (event, options = {}) => translationReview.getQueue(options));
ipcMain.handle("translation:getStats", () => translationReview.getStats());
ipcMain.handle("translation:studyOverview", (event, options = {}) => translationReview.getStudyOverview(options || {}));
ipcMain.handle("translation:submitReview", (event, input = {}) => translationReview.submitReview(input));
ipcMain.handle("translation:getWrongBook", () => translationReview.getWrongBook());
ipcMain.handle("translation:resetWrongCount", (event, payload = {}) => translationReview.resetWrongCount(payload || {}));
ipcMain.handle("translation:resetSubject", (event, subject) => translationReview.resetSubject(subject));
ipcMain.handle("translation:getCategoryStats", () => translationReview.getCategoryStats());
ipcMain.handle("translation:setCategory", (event, payload = {}) => translationReview.setCardCategory(payload || {}));
ipcMain.handle("translation:setStar", (event, payload = {}) => translationReview.setCardStar(payload || {}));
ipcMain.handle("translation:setMastered", (event, payload = {}) => translationReview.setCardMastered(payload || {}));
ipcMain.handle("translation:updateCard", (event, payload = {}) => translationReview.updateCard(payload || {}));
ipcMain.handle("translation:deleteCard", (event, payload = {}) => translationReview.deleteCard(payload || {}));
ipcMain.handle("translation:deleteDeck", (event, payload = {}) => translationReview.deleteDeck(payload || {}));
ipcMain.handle("translation:createDeck", (event, payload = {}) => translationReview.createDeck(payload || {}));
ipcMain.handle("translation:moveCards", (event, payload = {}) => translationReview.moveCardsToDeck(payload || {}));
ipcMain.handle("translation:addCardsToDeck", (event, payload = {}) => translationReview.addCardsToDeck(payload || {}));
ipcMain.handle("translation:cardDecks", (event, payload = {}) => translationReview.cardDecks(payload || {}));
ipcMain.handle("translation:reclassify", () => translationReview.reclassifyCards());
ipcMain.handle("translation:aiStatus", () => translationReview.aiStatus());
ipcMain.handle("translation:aiEnrich", (event, payload = {}) => translationReview.aiEnrichBatch(payload?.batchId));
ipcMain.handle("translation:candidates", (event, payload = {}) => translationReview.listCandidates(payload || {}));
ipcMain.handle("translation:confirmCandidates", (event, payload = {}) => translationReview.confirmCandidates(payload || {}));
ipcMain.handle("translation:rebuild", (event, payload = {}) => translationReview.rebuildLibrary(payload || {}));
// 「观看单词」停留位置：桌面与平板共享同一份记忆（词库 / 卡片进度 / 小测进度）
ipcMain.handle("translation:viewPositionGet", () => viewPositionStore.get());
ipcMain.handle("translation:viewPositionSet", (event, value = {}) => viewPositionStore.set(value));

// 英语学习插件：练习模式（跟打 / 自测，独立记录、不触发 FSRS）
const wrapPractice = (handler) => async (event, payload = {}) => {
  try {
    const data = await handler(payload || {});
    if (data && data.ok === false) {
      return { ok: false, code: data.code || "E-PRAC-008", message: data.message || "" };
    }
    return { ok: true, data };
  } catch (error) {
    return { ok: false, code: error?.code || "E-PRAC-008", message: error?.message || "练习操作失败" };
  }
};
ipcMain.handle("translation:practiceSession", wrapPractice((payload) => practiceService.openPracticeSession(payload)));
ipcMain.handle("translation:practiceQuestion", wrapPractice((payload) => practiceService.getPracticeQuestion(payload)));
ipcMain.handle("translation:practiceSubmit", wrapPractice((payload) => practiceService.submitPractice(payload)));
ipcMain.handle("translation:practiceSkip", wrapPractice((payload) => practiceService.skipPractice(payload)));
ipcMain.handle("translation:practiceClose", wrapPractice((payload) => practiceService.closePractice(payload)));
ipcMain.handle("translation:practiceStats", wrapPractice((payload) => practiceService.getPracticeStats(payload)));
ipcMain.handle("translation:practiceExport", wrapPractice((payload) => practiceService.exportPracticeCsv(payload)));

// 英语学习插件：卡片模板 / 手动改判 / 附注
ipcMain.handle("translation:templateList", (event, payload = {}) => templateService.listTemplates(payload || {}));
ipcMain.handle("translation:templateSave", (event, payload = {}) => templateService.saveTemplate(payload || {}));
ipcMain.handle("translation:templateArchive", (event, payload = {}) => templateService.archiveTemplate(payload || {}));
ipcMain.handle("translation:templatePreview", (event, payload = {}) => templateService.previewApply(payload || {}));
ipcMain.handle("translation:templateApply", (event, payload = {}) => templateService.applyTemplate(payload || {}));
ipcMain.handle("translation:templateRollback", (event, payload = {}) => templateService.rollbackApply(payload || {}));
ipcMain.handle("translation:ratingOverride", (event, payload = {}) => ratingService.overrideRating(payload || {}));
ipcMain.handle("translation:ratingUndo", (event, payload = {}) => ratingService.undoOverride(payload || {}));
ipcMain.handle("translation:ratingStats", (event, payload = {}) => ratingService.getOverrideStats(payload || {}));
ipcMain.handle("translation:noteSet", (event, payload = {}) => noteService.setNote(payload || {}));
ipcMain.handle("translation:noteGet", (event, payload = {}) => noteService.getNote(payload || {}));
ipcMain.handle("translation:noteOrphans", (event, payload = {}) => noteService.listOrphans(payload || {}));
ipcMain.handle("translation:noteClaim", (event, payload = {}) => noteService.claimOrphan(payload || {}));
ipcMain.handle("translation:treeGet", (event, payload = {}) => treeService.getRelations(payload || {}));
ipcMain.handle("translation:treeEnrich", async (event, payload = {}) => treeService.enrich(payload || {}));
ipcMain.handle("translation:cardPromote", (event, payload = {}) => treeService.promoteExtension(payload || {}));
ipcMain.handle("translation:sentenceBreakdown", (event, payload = {}) => sentenceService.breakdown(payload || {}));
ipcMain.handle("translation:sentenceBreakdownText", (event, payload = {}) => sentenceService.breakdownText(payload || {}));

// 英语学习插件：真题卷导入与标记
ipcMain.handle("paper:import", async (event, options = {}) => {
  const result = await dialog.showOpenDialog({
    title: "导入英语真题卷",
    properties: ["openFile"],
    filters: [
      { name: "试卷文件", extensions: ["pdf", "docx", "txt"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  if (result.canceled || !result.filePaths?.length) return { canceled: true };
  return paperService.importPaper({ filePath: result.filePaths[0], ...options });
});

ipcMain.handle("paper:importPath", (event, { filePath, ...options } = {}) => {
  return paperService.importPaper({ filePath, ...options });
});

ipcMain.handle("paper:answerImport", async (event, options = {}) => {
  const result = await dialog.showOpenDialog({
    title: "上传解析试卷",
    properties: ["openFile"],
    filters: [
      { name: "解析卷", extensions: ["pdf", "docx", "txt"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  if (result.canceled || !result.filePaths?.length) return { canceled: true };
  const svc = require("./src/main/english/paper/answerImport.js");
  svc.attach({ getDb: () => translationReview.getPracticeDb() });
  return svc.importAnswerDoc({ filePath: result.filePaths[0], ...options });
});

// 阅读模块 · 外刊文章 AI 出题：选文件 → 识别一篇/多篇 → 每篇出 5 题
ipcMain.handle("paper:aiArticlePick", async (event, options = {}) => {
  const result = await dialog.showOpenDialog({
    title: "导入外刊文章并 AI 出题",
    properties: ["openFile"],
    filters: [
      { name: "外刊文章", extensions: ["pdf", "docx", "txt", "md"] },
      { name: "所有文件", extensions: ["*"] },
    ],
  });
  if (result.canceled || !result.filePaths?.length) return { canceled: true };
  const svc = require("./src/main/english/paper/aiArticles.js");
  svc.attach({
    getDb: () => translationReview.getPracticeDb(),
    getSettings: () => database.getAISettings(),
    aiStatus: (settings) => {
      const hasKey = Boolean(settings && (
        settings.apiKey
        || (settings.aiRoles && Object.values(settings.aiRoles).some((role) => role && role.apiKey))
      ));
      return { available: hasKey, message: hasKey ? "" : "尚未配置 AI" };
    },
    aiComplete: (opts) => englishAiComplete(opts),
  });
  try {
    return await svc.importArticles({ filePath: result.filePaths[0], ...options });
  } catch (error) {
    return { ok: false, code: "E-PAPER-420", message: error?.message || "AI 出题失败" };
  }
});

ipcMain.handle("plugins:listAiActions", () => aiActionRegistry.listActions());
ipcMain.handle("plugins:executeAiAction", async (event, payload = {}) => {
  const action = payload.action || {};
  const type = payload.type || action.type;
  const found = aiActionRegistry.findAction(type);
  if (!found) throw new Error(`插件动作不可用：${type}`);
  return found.execute(action);
});

ipcMain.handle("paper:list", () => paperService.listPapers());
ipcMain.handle("paper:get", (event, payload = {}) => paperService.getPaper(payload || {}));
ipcMain.handle("paper:delete", (event, payload = {}) => paperService.deletePaper(payload || {}));
ipcMain.handle("paper:addMark", (event, payload = {}) => paperService.addMark(payload || {}));
ipcMain.handle("paper:removeMark", (event, payload = {}) => paperService.removeMark(payload || {}));
ipcMain.handle("paper:addToDeck", (event, payload = {}) => paperService.addMarkToDeck(payload || {}));

// paper 阅读新通道（P1）：overview / block / reviewList / reviewUpdate / reExtract
try {
  const paperImportService = require("./src/main/english/paper/importService.js");
  const paperReader = require("./src/main/english/paper/reader.js");
  paperImportService.attach({ getDb: () => translationReview.getPracticeDb() });
  paperReader.attach({ getDb: () => translationReview.getPracticeDb() });
  require("./src/main/english/paper/ipc.js").register({
    ipcMain,
    getDb: () => translationReview.getPracticeDb(),
    getSettings: () => database.getAISettings(),
    aiStatus: (settings) => {
      const hasKey = Boolean(settings && (
        settings.apiKey
        || (settings.aiRoles && Object.values(settings.aiRoles).some((role) => role && role.apiKey))
      ));
      return { available: hasKey, message: hasKey ? "" : "尚未配置 AI" };
    },
    aiComplete: (options) => englishAiComplete(options),
  });
} catch (error) {
  console.warn("[EnglishPaper] 阅读通道装配失败:", error?.message || error);
}

// 写作模块：标记写作词汇 → 词库 / 积累本
try {
  require("./src/main/english/writing/ipc.js").register({
    ipcMain,
    getDb: () => translationReview.getPracticeDb(),
    getSettings: () => database.getAISettings(),
    aiStatus: (settings) => {
      const hasKey = Boolean(settings && (
        settings.apiKey
        || (settings.aiRoles && Object.values(settings.aiRoles).some((role) => role && role.apiKey))
      ));
      return { available: hasKey, message: hasKey ? "" : "尚未配置 AI" };
    },
    aiComplete: (options) => englishAiComplete(options),
    dataTrash,
  });
} catch (error) {
  console.warn("[EnglishWriting] 通道装配失败:", error?.message || error);
}

// W8-M1 学习诊断报告：把现有只读聚合喂给 AI 生成结构化诊断（不写库）
try {
  require("./src/main/english/report/ipc.js").register({
    ipcMain,
    getSnapshot: () => ({
      overview: translationReview.getStudyOverview({ days: 14 }),
      stats: translationReview.getStats(),
      categories: translationReview.getCategoryStats(),
      wrongTop: translationReview.getWrongBook().slice(0, 20).map((card) => ({
        word: card.focus_en || card.display_en || '',
        zh: card.hint_zh || card.prompt_zh || '',
        wrong: card.wrong_count || 0,
      })),
    }),
    getSettings: () => database.getAISettings(),
    aiStatus: (settings) => {
      const hasKey = Boolean(settings && (
        settings.apiKey
        || (settings.aiRoles && Object.values(settings.aiRoles).some((role) => role && role.apiKey))
      ));
      return { available: hasKey, message: hasKey ? "" : "尚未配置 AI" };
    },
    aiComplete: (options) => englishAiComplete(options),
  });
} catch (error) {
  console.warn("[EnglishReport] 诊断通道装配失败:", error?.message || error);
}

// 英语学习插件：数据源与自检/修复
ipcMain.handle("english:readSource", () => translationReview.getReadSource());
ipcMain.handle("english:doctor", () => englishDoctor.selfCheck());
ipcMain.handle("english:doctor:action", (event, payload = {}) => englishDoctor.action(payload || {}));

ipcMain.handle("db:getHeatmapData", (event, days) => {
  return database.getHeatmapData(days || 90);
});

ipcMain.handle("db:getGrowthData", () => {
  return database.getGrowthData();
});

ipcMain.handle("db:getAppSetting", (event, key) => {
  return database.getAppPreference(key);
});

ipcMain.handle("db:setAppSetting", (event, { key, value } = {}) => {
  return database.setAppPreference(key, value);
});

ipcMain.handle("db:getAISettings", () => {
  return database.getAISettings();
});

ipcMain.handle("db:saveAISettings", (event, settings) => {
  return database.saveAISettings(settings);
});

ipcMain.handle("db:getAIConnectionState", () => {
  return database.getAIConnectionState();
});

ipcMain.handle("db:saveAIConnectionState", (event, state) => {
  return database.saveAIConnectionState(state);
});

ipcMain.handle("db:createAIChatSession", (event, input) => {
  return database.createAIChatSession(input || {});
});

ipcMain.handle("db:getAIChatSessions", (event, limit) => {
  return database.getAIChatSessions(limit || 30);
});

ipcMain.handle("db:getAIChatMessages", (event, sessionId, limit) => {
  return database.getAIChatMessages(sessionId, limit || 300);
});

ipcMain.handle("db:addAIChatMessage", (event, input) => {
  const row = database.addAIChatMessage(input || {});
  // 分析窗口和主窗口共用同一条会话：谁写进来都要让另一个窗口重新拉一次，
  // 否则用户会看到「我在分析窗口问的，回到 AI 答疑页却没有」。
  const sessionId = String(row?.session_id || input?.sessionId || '').trim();
  if (sessionId) {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed() || win.webContents.id === event.sender.id) continue;
      try {
        win.webContents.send("aiChat:sessionTouched", { sessionId, messageId: row?.id || '' });
      } catch { /* 窗口正在关闭，忽略 */ }
    }
  }
  return row;
});

ipcMain.handle("db:renameAIChatSession", (event, sessionId, title) => {
  return database.renameAIChatSession(sessionId, title);
});

// 对话体验补充：会话搜索（标题 + 消息正文）与置顶
ipcMain.handle("db:searchAIChatSessions", (event, query, limit) => {
  return database.searchAIChatSessions(query, limit || 100);
});

ipcMain.handle("db:setAIChatSessionPinned", (event, sessionId, pinned) => {
  return database.setAIChatSessionPinned(sessionId, Boolean(pinned));
});

ipcMain.handle("db:deleteAIChatSession", (event, sessionId) => {
  const result = database.deleteAIChatSession(sessionId);
  // 会话删掉后，图片目录也一并清理，避免 userData 越用越大
  try { require("./src/main/aiAssets.js").cleanupSession(sessionId); } catch { /* 忽略 */ }
  return result;
});

ipcMain.handle("db:exportAllData", (event, options) => {
  return database.exportAllData(options || {});
});

ipcMain.handle("db:exportBackupFile", async (event, clientState, options) => {
  const snapshot = database.exportAllData(options || {});
  const payload = {
    ...snapshot,
    kind: "openexam-backup",
    version: snapshot.version,
    app: { name: "OpenExam", version: app.getVersion() },
    client_state: clientState && typeof clientState === "object" ? clientState : {},
  };
  const result = await dataBackup.saveBackupFile(BrowserWindow.fromWebContents(event.sender), payload);
  return result?.canceled
    ? { canceled: true }
    : { ...result, stats: snapshot.stats, containsSecrets: snapshot.containsSecrets };
});

ipcMain.handle("db:importBackupFile", async (event) => {
  const opened = await dataBackup.openBackupFile(BrowserWindow.fromWebContents(event.sender));
  if (opened?.canceled) return { canceled: true };

  try {
    const result = database.importAllData(opened.payload || {});
    return {
      success: true,
      canceled: false,
      filePath: opened.filePath,
      importedAt: result.imported_at,
      version: result.version,
      stats: result.stats,
      counters: result.counters,
      skipped: result.skipped,
      warnings: result.warnings,
      clientState: opened.payload?.client_state && typeof opened.payload.client_state === "object"
        ? opened.payload.client_state
        : {},
    };
  } catch (err) {
    return { success: false, error: String(err?.message || err) };
  }
});

ipcMain.handle("db:resetUserData", (event, options) => {
  return database.resetUserData(options || {});
});

ipcMain.handle("db:clearAllData", () => {
  return database.clearAllData();
});

// 本地数据库备份：在线快照 → userData/backups；恢复前先做完整性与结构校验
ipcMain.handle("db:listLocalBackups", () => {
  return databaseBackup.listBackups();
});

ipcMain.handle("db:createLocalBackup", async () => {
  const result = await databaseBackup.createBackup(database.getDatabase(), "manual");
  try {
    auditLog.append({ action: "backup.create", ok: result?.success !== false, detail: result?.backup?.name || result?.error || "" });
  } catch { /* 忽略 */ }
  return result;
});

// 恢复预览：只读校验备份并返回库内容摘要（不替换、不动当前库）
ipcMain.handle("db:previewLocalBackup", (event, name) => databaseBackup.validateBackup(name));

ipcMain.handle("db:restoreLocalBackup", async (event, name) => {
  const checked = databaseBackup.validateBackup(name);
  if (!checked.success) return checked;

  database.closeDatabase();
  try {
    databaseBackup.replaceDatabaseWithBackup(name);
    database.initDatabase();
    try {
      auditLog.append({ action: "backup.restore", ok: true, detail: name });
    } catch { /* 忽略 */ }
    // 渲染层会先提示结果再刷新页面；这里只负责把主进程连接切到备份数据
    return { success: true, restored: checked, reloaded: false };
  } catch (error) {
    // 换库失败时尽量把旧库重新打开，避免应用处于无数据库状态
    try { database.initDatabase(); } catch (_) { /* 已尽力恢复 */ }
    try { auditLog.append({ action: "backup.restore", ok: false, detail: error?.message || "" }); } catch { /* 忽略 */ }
    return { success: false, error: error?.message || "恢复备份失败" };
  }
});

// IPC 处理器 - 备考待办 / 笔记
ipcMain.handle("todo:getTemplates", () => {
  return database.getTodoTemplates();
});

ipcMain.handle("todo:saveTemplate", (event, input) => {
  return database.saveTodoTemplate(input || {});
});

ipcMain.handle("todo:deleteTemplate", (event, templateId) => {
  return database.deleteTodoTemplate(templateId);
});

ipcMain.handle("todo:reorderTemplates", (event, ids) => {
  return database.reorderTodoTemplates(ids || []);
});

ipcMain.handle("todo:getDaily", (event, date) => {
  return database.getDailyTodos(date);
});

ipcMain.handle("todo:addInstance", (event, input) => {
  return database.addTodoInstance(input || {});
});

ipcMain.handle("todo:updateInstance", (event, input) => {
  return database.updateTodoInstance(input || {});
});

ipcMain.handle("todo:deleteInstance", (event, id) => {
  return database.deleteTodoInstance(id);
});

ipcMain.handle("todo:bumpProgress", (event, { kind, amount, date } = {}) => {
  return database.bumpTodoProgress(kind, amount, date);
});

ipcMain.handle("todo:carryOver", (event, { ids, date } = {}) => {
  return database.carryOverTodos(ids, date);
});

ipcMain.handle("todo:getStreak", (event, days) => {
  return database.getTodoStreak(days);
});

ipcMain.handle("note:save", (event, input) => {
  const saved = database.saveNote(input || {});
  // 保存即同步到 Obsidian（防抖，连续编辑不会反复写盘）
  obsidianSync.schedulePush();
  return saved;
});

ipcMain.handle("note:saveBatch", (event, input) => {
  const result = database.saveBatchNotes(input || {});
  obsidianSync.schedulePush();
  return result;
});

ipcMain.handle("note:list", (event, options) => {
  return database.getNotes(options || {});
});

ipcMain.handle("note:get", (event, id) => {
  return database.getNote(id);
});

ipcMain.handle("note:delete", (event, id) => {
  const result = database.deleteNote(id);
  // 图片跟着笔记一起清掉，避免 userData 里留孤儿文件
  noteAssets.removeNoteAssets(id);
  obsidianSync.schedulePush(200);
  return result;
});

ipcMain.handle("note:search", (event, { keyword, options } = {}) => {
  return database.searchNotes(keyword, options || {});
});

ipcMain.handle("note:tags", () => {
  return database.getNoteTags();
});

// 笔记树：学科 → 知识清单 / 学科笔记 / 答疑笔记 → 模块 → 笔记
ipcMain.handle("note:tree", () => {
  const subjectManager = require("./src/main/subjectManager.js");
  return database.buildNoteTree(subjectManager.getSubjects());
});

// 某科目知识清单里的章节模块：供编辑器「所属章节」下拉手动改分类用
ipcMain.handle("note:modules", (event, subjectId) => {
  try {
    return { success: true, modules: database.inventoryModulesForSubject(String(subjectId || "")) };
  } catch (error) {
    return { success: false, modules: [], error: error?.message || "读取章节模块失败" };
  }
});

/** 笔记候选：按标题/关键词列出，带科目、更新时间、字数 */
ipcMain.handle("note:candidates", (event, options = {}) => {
  try {
    const noteEditor = require("./src/main/noteEditor.js");
    return { success: true, items: noteEditor.listNoteCandidates(database, options || {}) };
  } catch (error) {
    return { success: false, error: error?.message || "读取笔记候选失败", items: [] };
  }
});

/** 修改已有笔记：先出只读计划（目标、小节、差异范围），用户确认后再写 */
ipcMain.handle("note:planEdit", (event, input = {}) => {
  try {
    const noteEditor = require("./src/main/noteEditor.js");
    return { success: true, ...noteEditor.planNoteEdit(database, input || {}) };
  } catch (error) {
    return { success: false, ok: false, message: error?.message || "生成笔记修改计划失败" };
  }
});

ipcMain.handle("note:applyEdit", (event, input = {}) => {
  try {
    const noteEditor = require("./src/main/noteEditor.js");
    const result = noteEditor.applyNoteEdit(database, input || {});
    if (result?.success) obsidianSync.schedulePush();
    return result;
  } catch (error) {
    return { success: false, ok: false, message: error?.message || "笔记修改失败", error: error?.message || "笔记修改失败" };
  }
});

/** 只改章节分类（不改正文）：模块号必须命中本科目知识清单，未命中回候选让用户重选 */
ipcMain.handle("note:classify", (event, input = {}) => {
  try {
    const result = database.classifyNote(input || {});
    if (result?.ok) obsidianSync.schedulePush();
    return result;
  } catch (error) {
    return { ok: false, message: error?.message || "笔记分类失败" };
  }
});

/* --------------------------------------------- 笔记 AI 助教 / Obsidian 桥接 */

ipcMain.handle("note:tutor", (event, input) => {
  return noteTutor.tutorNote(input || {});
});

ipcMain.handle("note:addImage", (event, input) => {
  return noteAssets.saveImage(input || {});
});

ipcMain.handle("note:removeImage", (event, input) => {
  return noteAssets.removeImage(input || {});
});

// 讲义配图：按 IR kind 分派到数学/控制/电路/相量引擎，返回含 diagram 的结果供前端渲染
ipcMain.handle("note:solveFigure", (event, input) => {
  try {
    return require("./src/main/noteFigures.js").solveNoteFigure(input || {});
  } catch (error) {
    return { ok: false, error: error?.message || "生成示图失败" };
  }
});

/* --------------------------------------------- Obsidian 联动（Node 引擎） */

/**
 * 笔记 ↔ Obsidian 主链路已经改由 src/main/obsidian 用 Node 实现：
 * 不依赖 Python、vault 落在 userData、保存笔记即同步。
 * 下面保留 bridge.py 的调用能力，只用于「收件箱识图整理」这类可选增强功能。
 */
const OBSIDIAN_DIR = [
  process.resourcesPath ? path.join(process.resourcesPath, "obsidian") : null,
  path.join(__dirname, "obsidian"),
].filter(Boolean)
  .find((candidate) => fs.existsSync(path.join(candidate, "bridge.py")))
  || path.join(__dirname, "obsidian");

/** 调 obsidian/bridge.py（可选增强，需要本机 Python 3） */
function runBridge(command, args = [], timeoutMs = 180000) {
  return new Promise(async (resolve) => {
    const script = path.join(OBSIDIAN_DIR, "bridge.py");
    if (!fs.existsSync(script)) {
      resolve({ success: false, error: "这台机器上没有 obsidian/ 增强套件，该功能不可用（笔记同步不受影响）" });
      return;
    }
    const detected = await obsidianSync.detectPython();
    if (!detected.available) {
      resolve({ success: false, error: "没检测到 Python 3，装好后再试（笔记同步不受影响）" });
      return;
    }
    const python = process.env.OPENEXAM_PYTHON || detected.command;

    let child;
    try {
      child = spawn(python, [...(detected.baseArgs || []), script, command, ...args], {
        cwd: path.dirname(OBSIDIAN_DIR),
        windowsHide: true,
        env: { ...process.env, OPENEXAM_VAULT: obsidianSync.resolveVaultDir() },
      });
    } catch (error) {
      resolve({ success: false, error: `启动 Python 失败：${error.message}` });
      return;
    }

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (payload) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(payload);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch (_) { /* 进程可能已退出 */ }
      finish({ success: false, error: `${command} 超过 ${Math.round(timeoutMs / 1000)} 秒未结束，已中断` });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
    child.on("error", (error) => finish({ success: false, error: `调用 Python 失败：${error.message}` }));
    child.on("close", (code) => finish({
      success: code === 0,
      code,
      stdout: stdout.slice(-6000),
      stderr: stderr.slice(-3000),
      error: code === 0
        ? ""
        : (stderr.trim().split("\n").filter(Boolean).pop() || `bridge.py ${command} 退出码 ${code}`),
    }));
  });
}

ipcMain.handle("obsidian:status", () => obsidianSync.status());

ipcMain.handle("obsidian:sync", () => {
  try {
    const result = obsidianSync.refresh({ mindmap: true });
    return { success: true, ...result };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:refresh", () => {
  try {
    const result = obsidianSync.refresh();
    return { success: true, ...result };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:mindmap", () => {
  try {
    const result = obsidianSync.refresh({ pull: false });
    return { success: true, ...result };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:setVault", async (event, dir) => {
  try {
    const vaultDir = obsidianSync.setVaultDir(dir);
    const { migration } = obsidianSync.ensureReady();
    const registration = obsidianSync.registerVault();
    const result = obsidianSync.refresh();
    return { success: true, vaultDir, migration, registration, result };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:chooseVault", async () => {
  const result = await dialog.showOpenDialog({
    title: "选择 Obsidian 仓库目录",
    properties: ["openDirectory", "createDirectory"],
    buttonLabel: "用这个目录",
  });
  if (result.canceled || !result.filePaths?.length) return { success: false, canceled: true };
  const dir = result.filePaths[0];
  try {
    const vaultDir = obsidianSync.setVaultDir(dir);
    obsidianSync.ensureReady();
    const registration = obsidianSync.registerVault();
    const refreshed = obsidianSync.refresh();
    return { success: true, vaultDir, registration, result: refreshed };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:setAutoSync", (event, enabled) => {
  try {
    return { success: true, enabled: obsidianSync.setAutoSync(Boolean(enabled)) };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:openMap", async () => {
  const vaultDir = obsidianSync.resolveVaultDir();
  const canvas = path.join(vaultDir, "20-思维导图", "知识地图.canvas");
  if (!fs.existsSync(canvas)) {
    return { success: false, error: "知识地图还没生成，先点一次「同步到 Obsidian」" };
  }
  const obsidianApp = await runtimeEnv.detectObsidian();

  // 没装 Obsidian：先看系统里有没有别的程序能打开 .canvas，否则给可读提示 + 下载入口
  if (!obsidianApp.installed) {
    const opened = await shell.openPath(canvas);
    if (!opened) {
      return { success: true, via: "system", fallback: "obsidian-missing", message: "本机没装 Obsidian，已用系统默认程序打开知识地图文件。" };
    }
    return {
      success: false,
      code: "obsidian-missing",
      error: "知识地图文件已生成，但本机没有能打开 .canvas 的程序。安装 Obsidian 后即可查看；这不影响笔记与题库使用。",
      downloadUrl: obsidianApp.downloadUrl,
    };
  }

  // 优先交给系统默认程序（装了 Obsidian 就会用 Obsidian 打开 .canvas）
  const directError = await shell.openPath(canvas);
  if (!directError) return { success: true, via: "system" };

  // 没有文件关联时退回 obsidian:// 协议
  const uri = `obsidian://open?vault=${encodeURIComponent(obsidianSync.vaultKey())}`
    + `&file=${encodeURIComponent("20-思维导图/知识地图.canvas")}`;
  try {
    await shell.openExternal(uri);
    return { success: true, via: "obsidian-uri" };
  } catch (error) {
    return { success: false, error: directError || error.message };
  }
});

ipcMain.handle("obsidian:openVault", async () => {
  const vaultDir = obsidianSync.resolveVaultDir();
  if (!fs.existsSync(vaultDir)) {
    return { success: false, error: "仓库目录还没建好，先同步一次" };
  }
  const obsidianApp = await runtimeEnv.detectObsidian();

  // 没装 Obsidian：回落到系统默认程序打开仓库文件夹，并明确告诉用户
  if (!obsidianApp.installed) {
    const fallbackError = await shell.openPath(vaultDir);
    return fallbackError
      ? {
        success: false,
        code: "obsidian-missing",
        error: "本机没装 Obsidian，也打不开仓库文件夹。笔记仍保存在应用里，可以从笔记页正常查看。",
        downloadUrl: obsidianApp.downloadUrl,
      }
      : {
        success: true,
        via: "system",
        fallback: "obsidian-missing",
        message: "本机没装 Obsidian，已用系统默认程序打开仓库文件夹。安装后可在 Obsidian 里直接看到这些笔记。",
      };
  }

  const uri = `obsidian://open?vault=${encodeURIComponent(obsidianSync.vaultKey())}`;
  try {
    await shell.openExternal(uri);
    return { success: true };
  } catch (error) {
    const fallbackError = await shell.openPath(vaultDir);
    return fallbackError ? { success: false, error: fallbackError } : { success: true, via: "system" };
  }
});

ipcMain.handle("obsidian:openNote", async (event, noteId) => {
  let info;
  try {
    info = obsidianSync.resolveNoteFile(noteId);
  } catch (error) {
    return { success: false, error: error.message };
  }
  if (!info.ok) return { success: false, error: info.error };

  const obsidianApp = await runtimeEnv.detectObsidian();

  // 仓库已经登记在 Obsidian 里 → 用 obsidian://open 直接定位到这一篇，
  // 而不是开整个仓库再让用户自己找。file 参数用相对路径（不带 .md 也可以）。
  if (obsidianApp.installed && obsidianSync.isVaultRegistered()) {
    const uri = `obsidian://open?vault=${encodeURIComponent(obsidianSync.vaultKey())}`
      + `&file=${encodeURIComponent(info.obsidianFile)}`;
    try {
      await shell.openExternal(uri);
      return { success: true, via: "obsidian-uri", file: info.file, synced: info.synced };
    } catch (error) {
      console.warn('[Obsidian] obsidian:// 打开失败，改用系统默认程序:', error?.message || error);
    }
  }

  // 没装 Obsidian / 协议没注册 → 交给系统默认程序打开这个 .md
  const directError = await shell.openPath(info.absolute);
  if (directError) {
    return {
      success: false,
      code: obsidianApp.installed ? 'open-failed' : 'obsidian-missing',
      error: obsidianApp.installed
        ? `打开笔记文件失败：${directError}`
        : "本机没装 Obsidian，也没有能打开 Markdown 的默认程序。笔记内容仍保存在应用内，可以直接在笔记页阅读。",
      downloadUrl: obsidianApp.installed ? '' : obsidianApp.downloadUrl,
    };
  }
  return {
    success: true,
    via: "system",
    file: info.file,
    synced: info.synced,
    fallback: obsidianApp.installed ? '' : 'obsidian-missing',
    message: obsidianApp.installed ? '' : "本机没装 Obsidian，已用系统默认程序打开这篇笔记。",
  };
});

ipcMain.handle("obsidian:revealNote", (event, noteId) => {
  try {
    const info = obsidianSync.resolveNoteFile(noteId);
    if (!info.ok) return { success: false, error: info.error };
    shell.showItemInFolder(info.absolute);
    return { success: true, file: info.file };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:notePath", (event, noteId) => {
  try {
    const info = obsidianSync.resolveNoteFile(noteId);
    return info.ok
      ? { success: true, file: info.file, absolute: info.absolute }
      : { success: false, error: info.error };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("obsidian:openFolder", async () => {
  const vaultDir = obsidianSync.resolveVaultDir();
  fs.mkdirSync(vaultDir, { recursive: true });
  const error = await shell.openPath(vaultDir);
  return error ? { success: false, error } : { success: true };
});

/** 收件箱识图整理等可选增强（需要 Python） */
ipcMain.handle("obsidian:advanced", (event, command) => {
  // sync / all 会调 Python 的 oe_bank.sync，把整套行测题库镜像重新生成进 90-题库/。
  // 用户当前科目（自动控制原理等）跟行测无关，那 78 篇镜像是噪声，清掉后不能再让它们复活。
  const allowed = new Set(["format", "import", "status"]);
  if (String(command) === "sync" || String(command) === "all") {
    return { success: false, error: "题库镜像同步已停用：当前只保留与科目相关的笔记。需要整套行测题库镜像时再开启。" };
  }
  if (!allowed.has(String(command))) return { success: false, error: "不支持的增强命令" };
  return runBridge(String(command), [], 300000);
});

// IPC 处理器 - 申论
ipcMain.handle("essay:savePrompt", (event, input) => database.saveEssayPrompt(input || {}));
ipcMain.handle("essay:listPrompts", (event, options) => database.getEssayPrompts(options || {}));
ipcMain.handle("essay:getPrompt", (event, id) => database.getEssayPrompt(id));
ipcMain.handle("essay:deletePrompt", (event, id) => database.deleteEssayPrompt(id));
ipcMain.handle("essay:saveAttempt", (event, input) => database.saveEssayAttempt(input || {}));
ipcMain.handle("essay:listAttempts", (event, options) => database.getEssayAttempts(options || {}));
ipcMain.handle("essay:getAttempt", (event, id) => database.getEssayAttempt(id));
ipcMain.handle("essay:deleteAttempt", (event, id) => database.deleteEssayAttempt(id));
ipcMain.handle("essay:recommend", (event, options) => database.getEssayRecommendation(options || {}));

/**
 * 细粒度重新分类：只重跑勾选的题目。
 * 取题方式由「按试卷」换成「按 id」，其余分批 / 并发 / 分类 / 回写逻辑与
 * ai:reclassifyPaper 完全一致，复用 aiService.classifyQuestions 与
 * database.applyQuestionClassifications，不改题干和答案。
 * 进度复用 ai:reclassify:progress，渲染层可共用同一套监听与取消。
 */
ipcMain.handle("ai:reclassifyQuestions", async (event, { settings, questionIds, onlyMissing, requestId } = {}) => {
  const { controller } = getRecognitionController(requestId);
  const signal = controller?.signal;
  const sender = event.sender;
  const send = (payload) => {
    if (!sender || sender.isDestroyed()) return;
    sender.send("ai:reclassify:progress", { requestId, ...payload });
  };

  const ids = Array.from(new Set(
    (Array.isArray(questionIds) ? questionIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean)
  ));
  if (!ids.length) return { total: 0, classified: 0, failed: 0, changed: 0, cancelled: false };

  // 与 getQuestionsForReclassify 相同的精简题干，只把「按试卷取题」换成「按 id 取题」
  const rows = database.getQuestionsByIds(ids);
  const subjectMap = database.getSubjectsForPaperIds(rows.map((row) => row.paper_id));
  const subjectOf = (row) => subjectMap[String(row.paper_id || '')] || null;
  const questions = rows
    .filter((row) => {
      if (!onlyMissing) return true;
      const subject = subjectOf(row);
      const isCustomSubject = Boolean(subject) && !String(subject.categoryKey || '').trim();
      const subCategory = String(row.sub_category || '').trim();
      if (isCustomSubject && (!subCategory || subCategory === 'general' || Boolean(MODULE_LABELS[subCategory]))) {
        return true;
      }
      const tags = Array.isArray(row.tags) ? row.tags : String(row.tags || '').split(',').filter(Boolean);
      return database.isMissingChapter(row.chapter) || tags.length === 0;
    })
    .map((row) => ({
      id: row.id,
      paperId: row.paper_id,
      category: String(row.category || ''),
      subCategory: String(row.sub_category || ''),
      chapter: String(row.chapter || ''),
      content: String(row.content || '').replace(/\s+/g, ' ').slice(0, 240),
      options: (Array.isArray(row.options) ? row.options : [])
        .map((option) => `${option.key}.${String(option.content || '').replace(/\s+/g, ' ').slice(0, 40)}`)
        .join(' ')
        .slice(0, 200),
    }))
    .filter((row) => row.content);

  return subjectClassify.reclassifyQuestions({
    database,
    settings,
    questions,
    resolveSubject: (question) => subjectMap[String(question.paperId || '')] || null,
    signal,
    requestId,
    onProgress: send,
  });
});

ipcMain.handle("app:getInfo", () => {
  return updater.getAppInfo();
});

ipcMain.handle("app:getUpdateState", () => {
  return updater.getUpdateState();
});

ipcMain.handle("app:checkForUpdates", async () => {
  return updater.checkForUpdates();
});

ipcMain.handle("app:quitAndInstallUpdate", () => {
  return updater.quitAndInstallUpdate();
});

ipcMain.handle("app:openReleasePage", async () => {
  return updater.openReleasePage();
});

ipcMain.handle("app:openExternal", async (event, targetUrl) => {
  return updater.openExternal(targetUrl);
});

ipcMain.handle("app:getProfile", () => {
  return database.getUserProfile();
});

ipcMain.handle("app:saveProfile", (event, input) => {
  return database.saveUserProfile(input || {});
});

ipcMain.handle("paper:exportPdf", async (event, payload) => {
  return paperExport.exportPaperPdf(BrowserWindow.fromWebContents(event.sender), payload || {});
});

// 通用报告导出：渲染层传入自包含 HTML，主进程用离屏窗口打印成 PDF 并另存
ipcMain.handle("report:exportPdf", async (event, payload = {}) => {
  const parent = BrowserWindow.fromWebContents(event.sender);
  const html = String(payload?.html || "");
  if (!html) return { success: false, error: "报告内容为空" };
  const defaultFileName = String(payload?.defaultFileName || "学习报告.pdf");
  const save = await dialog.showSaveDialog(parent, {
    title: "导出报告 PDF",
    defaultPath: defaultFileName,
    filters: [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (save.canceled || !save.filePath) return { success: false, canceled: true };
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { offscreen: true } });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await new Promise((resolve) => setTimeout(resolve, 180));
    const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: "A4", margins: { marginType: "default" } });
    fs.writeFileSync(save.filePath, pdf);
    try { auditLog.append({ action: "report.pdf", ok: true, detail: save.filePath }); } catch { /* 忽略 */ }
    return { success: true, path: save.filePath };
  } catch (error) {
    return { success: false, error: error?.message || "导出 PDF 失败" };
  } finally {
    try { win.destroy(); } catch { /* 忽略 */ }
  }
});

// AI 相关 IPC 处理器
const aiService = require("./src/main/ai/index.js");
const { buildSubjectBlock } = require("./src/main/subjectContext.js");
const activeRecognitionTasks = new Map();

function getRecognitionController(requestId) {
  const id = String(requestId || "").trim();
  if (!id) return { id: "", controller: null };
  let controller = activeRecognitionTasks.get(id);
  if (!controller) {
    controller = new AbortController();
    activeRecognitionTasks.set(id, controller);
    const timer = setTimeout(() => {
      if (activeRecognitionTasks.get(id) === controller) activeRecognitionTasks.delete(id);
    }, 10 * 60 * 1000);
    timer.unref?.();
  }
  return { id, controller };
}

ipcMain.handle("ai:testConnection", async (event, settings) => {
  return aiService.testConnection(settings);
});

ipcMain.handle("ai:recognizeQuestions", async (event, { settings, imageBase64, mimeType, requestId }) => {
  const { controller } = getRecognitionController(requestId);
  const startedAt = Date.now();
  console.info(`[AI][Import][${requestId || 'no-request'}] question recognition start`, { provider: settings?.aiProvider || '', model: settings?.model || settings?.customModel || '', mimeType });
  try {
    const result = await aiService.recognizeQuestions(settings, imageBase64, mimeType, { signal: controller?.signal });
    console.info(`[AI][Import][${requestId || 'no-request'}] question recognition done`, { ms: Date.now() - startedAt, questions: result?.questions?.length || 0 });
    // AI 结果返回渲染层之前统一走教材格式层，避免 OCR 半成品直接进暂存 / 预览
    return formatAIResult(result);
  } catch (error) {
    console.warn(`[AI][Import][${requestId || 'no-request'}] question recognition failed`, { ms: Date.now() - startedAt, error: error?.message || String(error) });
    throw error;
  }
});

ipcMain.handle("ai:recognizeAnswers", async (event, { settings, imageBase64, mimeType, requestId }) => {
  const { controller } = getRecognitionController(requestId);
  const startedAt = Date.now();
  console.info(`[AI][Import][${requestId || 'no-request'}] answer recognition start`, { provider: settings?.aiProvider || '', model: settings?.model || settings?.customModel || '', mimeType });
  try {
    const result = await aiService.recognizeAnswers(settings, imageBase64, mimeType, { signal: controller?.signal });
    console.info(`[AI][Import][${requestId || 'no-request'}] answer recognition done`, { ms: Date.now() - startedAt, answers: result?.answers?.length || 0 });
    return formatAIResult(result);
  } catch (error) {
    console.warn(`[AI][Import][${requestId || 'no-request'}] answer recognition failed`, { ms: Date.now() - startedAt, error: error?.message || String(error) });
    throw error;
  }
});

ipcMain.handle("ai:structureQuestionsFromText", async (event, { settings, text, options, requestId }) => {
  const { controller } = getRecognitionController(requestId);
  const startedAt = Date.now();
  console.info(`[AI][Import][${requestId || 'no-request'}] text question recognition start`, { provider: settings?.aiProvider || '', model: settings?.model || settings?.customModel || '', chars: String(text || '').length });
  try {
    const raw = await aiService.structureQuestionsFromText(settings, text, { ...(options || {}), signal: controller?.signal });
    const parsed = aiService.parseAIJson ? aiService.parseAIJson(raw, ['questions']) : raw;
    const result = formatAIResult(parsed);
    console.info(`[AI][Import][${requestId || 'no-request'}] text question recognition done`, { ms: Date.now() - startedAt, questions: result?.questions?.length || 0 });
    return result;
  } catch (error) {
    console.warn(`[AI][Import][${requestId || 'no-request'}] text question recognition failed`, { ms: Date.now() - startedAt, error: error?.message || String(error) });
    return { questions: [], error: error.message || '文本题目解析失败' };
  }
});

ipcMain.handle("ai:structureAnswersFromText", async (event, { settings, text, options, requestId }) => {
  const { controller } = getRecognitionController(requestId);
  const startedAt = Date.now();
  console.info(`[AI][Import][${requestId || 'no-request'}] text answer recognition start`, { provider: settings?.aiProvider || '', model: settings?.model || settings?.customModel || '', chars: String(text || '').length });
  try {
    const raw = await aiService.structureAnswersFromText(settings, text, { ...(options || {}), signal: controller?.signal });
    const parsed = aiService.parseAIJson ? aiService.parseAIJson(raw, ['answers']) : raw;
    const result = formatAIResult(parsed);
    console.info(`[AI][Import][${requestId || 'no-request'}] text answer recognition done`, { ms: Date.now() - startedAt, answers: result?.answers?.length || 0 });
    return result;
  } catch (error) {
    console.warn(`[AI][Import][${requestId || 'no-request'}] text answer recognition failed`, { ms: Date.now() - startedAt, error: error?.message || String(error) });
    return { answers: [], error: error.message || '文本答案解析失败' };
  }
});

ipcMain.handle("ai:matchQuestionAnswers", async (event, { settings, questions, answers, options, requestId }) => {
  const { controller } = getRecognitionController(requestId);
  const startedAt = Date.now();
  console.info(`[AI][Import][${requestId || 'no-request'}] answer matching start`, { questions: questions?.length || 0, answers: answers?.length || 0 });
  try {
    const result = await aiService.matchQuestionAnswers(settings, questions, answers, { ...(options || {}), signal: controller?.signal });
    console.info(`[AI][Import][${requestId || 'no-request'}] answer matching done`, { ms: Date.now() - startedAt, matches: result?.matches?.length || 0 });
    return formatAIResult(result);
  } catch (error) {
    console.warn(`[AI][Import][${requestId || 'no-request'}] answer matching failed`, { ms: Date.now() - startedAt, error: error?.message || String(error) });
    throw error;
  }
});

/**
 * 题库重新分类：按「上传批次」重跑分类，只改分类字段，不动题干/答案。
 *
 * 分批 12 道一轮并发 2 路，进度通过 ai:reclassify:progress 推给渲染层；
 * 单批失败只记错并继续，最后一次性回写，避免半途写入导致分类状态割裂。
 */
ipcMain.handle("ai:reclassifyPaper", async (event, { settings, paperId, options, requestId } = {}) => {
  const { controller } = getRecognitionController(requestId);
  const signal = controller?.signal;
  const sender = event.sender;
  const send = (payload) => {
    if (!sender || sender.isDestroyed()) return;
    sender.send("ai:reclassify:progress", { requestId, ...payload });
  };

  const subject = database.getSubjectsForPaperIds([paperId])[String(paperId || '').trim()] || null;
  const isCustomSubject = Boolean(subject) && !String(subject.categoryKey || '').trim();
  const allQuestions = database.getQuestionsForReclassify(paperId, { ...(options || {}), onlyMissing: false });

  // 自建科目残留旧 key（major 等）时，整批题都还没归到真实子类别，不能按「只补缺失」跳过
  const hasLegacyModule = isCustomSubject && allQuestions.some((row) => (
    !row.subCategory || row.subCategory === 'general' || Boolean(MODULE_LABELS[row.subCategory])
  ));
  const questions = (options?.onlyMissing && !hasLegacyModule)
    ? allQuestions.filter((row) => database.isMissingChapter(row.chapter) || !String(row.tags || '').trim())
    : allQuestions;

  return subjectClassify.reclassifyQuestions({
    database,
    settings,
    questions,
    resolveSubject: () => subject,
    signal,
    requestId,
    onProgress: send,
  });
});

/**
 * 按科目范围重新分类：助教「按知识图谱分类」动作的执行入口。
 *
 * 自建科目用教材知识清单解析出的「子类别 → 章节 → 知识点」目录约束模型，
 * 预置四科沿用共享题库大纲；无法判断的题不回写，结果里单独统计跳过数量。
 * 进度复用 ai:reclassify:progress。
 */
ipcMain.handle("ai:classifySubject", async (event, { settings, subjectId, options, requestId, confirmed } = {}) => {
  // 分类会写库，必须由确认卡片显式带上 confirmed，避免任何自动路径误触发
  if (confirmed !== true) throw new Error("分类需要用户确认后才能执行");
  const { controller } = getRecognitionController(requestId);
  const signal = controller?.signal;
  const sender = event.sender;
  const send = (payload) => {
    if (!sender || sender.isDestroyed()) return;
    sender.send("ai:reclassify:progress", { requestId, ...payload });
  };

  const scope = database.getSubjectQuestionsForClassification(subjectId, options || {});
  const subject = subjectManager.getSubject(scope.subject.id);
  if (!subject) throw new Error("科目不存在");

  const categoryKey = String(subject.categoryKey || "").trim();
  const taxonomy = categoryKey ? null : parseKnowledgeSummaryTaxonomy(database.getSubjectKnowledgeContent(subject.id));
  if (!categoryKey && !taxonomy) {
    return {
      subject: scope.subject,
      total: 0,
      classified: 0,
      changed: 0,
      skipped: 0,
      failed: 0,
      cancelled: false,
      chapterDistribution: [],
      error: "该科目还没有可用的知识清单（教材未解析完成），无法按教材章节分类。",
    };
  }

  if (!scope.rows.length) {
    return {
      subject: scope.subject,
      total: 0,
      classified: 0,
      changed: 0,
      skipped: 0,
      failed: 0,
      cancelled: false,
      chapterDistribution: database.getSubjectChapterDistribution(scope.subject.id),
    };
  }

  const outcome = await subjectClassify.classifySubjectQuestions({
    database,
    settings,
    subject,
    questions: scope.rows,
    taxonomy,
    signal,
    requestId,
    onProgress: send,
  });

  return {
    subject: scope.subject,
    ...outcome,
    chapterDistribution: database.getSubjectChapterDistribution(scope.subject.id),
  };
});

ipcMain.handle("ai:cancelRecognition", async (event, requestId) => {
  const id = String(requestId || "").trim();
  const controller = activeRecognitionTasks.get(id);
  if (!controller) return { success: false };
  controller.abort();
  activeRecognitionTasks.delete(id);
  return { success: true };
});

// W7 - 英语插件取消正在进行的 AI 请求（讲评 / 例句生成 / 干扰项 / 批改）
ipcMain.handle("ai:cancel", async (_event, payload = {}) => {
  const requestId = typeof payload === "string" ? payload : payload?.requestId;
  return { success: aiTaskRegistry.cancel(requestId) };
});

ipcMain.handle("ai:chat", async (event, { settings, messages, subjectId }) => {
  // 绑定科目的对话：AI 老师也加载 Good Learning 方法论与科目现状
  const subjectBlock = buildSubjectBlock(subjectId, { digestOnly: false, messages });
  const options = subjectBlock.text ? { system: `You are a patient, rigorous AI teacher for a Chinese learning platform. 用中文讲解。${subjectBlock.text}` } : {};
  const result = await aiService.chat(settings, messages, options);
  const cited = validateCitations(result?.content || "", subjectBlock.citations);
  return { ...result, content: cited.content, citations: cited.citations };
});

ipcMain.handle("ai:gradeEssay", async (event, { settings, payload }) => {
  return aiService.gradeEssay(settings, payload || {});
});

ipcMain.handle("ai:recognizeEssay", async (event, { settings, imageBase64, mimeType }) => {
  return aiService.recognizeEssay(settings, imageBase64, mimeType);
});

ipcMain.handle("ai:gradeHandwrittenAnswer", async (event, { settings, payload, imageBase64, mimeType } = {}) => {
  const requestId = `ipc_grade_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = Date.now();
  console.info(`[IPC][GradeHandwritten][${requestId}] start`, { mimeType, hasImage: Boolean(imageBase64) });
  try {
    const result = await aiService.gradeHandwrittenAnswer(settings, payload || {}, imageBase64, mimeType);
    console.info(`[IPC][GradeHandwritten][${requestId}] done`, { ms: Date.now() - startedAt, success: result?.success });
    return result;
  } catch (error) {
    console.warn(`[IPC][GradeHandwritten][${requestId}] failed`, { ms: Date.now() - startedAt, error: error?.message || String(error) });
    return { success: false, error: error?.message || '手写答案批改失败' };
  }
});

ipcMain.handle("ai:generatePaper", async (event, { settings, config }) => {
  const requestId = `ipc_gen_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = Date.now();
  console.info(`[IPC][Generate][${requestId}] start`, {
    provider: settings?.aiProvider || "",
    model: settings?.model || settings?.customModel || "",
    apiFormat: settings?.apiFormat || "",
    track: config?.track,
    focus: config?.focus,
    mode: config?.mode,
    count: config?.count,
    category: config?.category,
    mixedCategories: Array.isArray(config?.mixedCategories) ? config.mixedCategories.join(",") : "",
    difficulty: config?.difficulty,
  });

  const result = formatAIResult(await aiService.generatePaper(settings, config));

  console.info(`[IPC][Generate][${requestId}] done`, {
    elapsedMs: Date.now() - startedAt,
    success: Boolean(result?.success),
    questions: Array.isArray(result?.questions) ? result.questions.length : 0,
    debugId: result?.debugId || "",
    error: result?.success ? "" : String(result?.error || ""),
  });

  return result;
});

/* --------------------------------------------- AI 助教 Agent（左侧面板） */

const assistantAgent = require("./src/main/assistantAgent.js");
const subjectManager = require("./src/main/subjectManager.js");
const subjectTextbook = require("./src/main/subjectTextbook.js");
const activeAssistantStreams = new Map();

/* ------------------------------------------------ AI 助教（合并后的统一入口） */

const aiChat = require("./src/main/aiChat.js");
const aiAssets = require("./src/main/aiAssets.js");
const phoneUpload = require("./src/main/phoneUpload.js");
const shareImport = require("./src/main/shareImport.js");

function emitAiChatEvent(sender, payload) {
  if (!sender || sender.isDestroyed()) return;
  sender.send("aiChat:event", payload);
}

ipcMain.handle("aiChat:getContext", () => {
  try { return assistantAgent.buildContextSnapshot(database); } catch { return null; }
});

/** 非流式：外部导入结构化、以及需要一次性结果的场景 */
ipcMain.handle("aiChat:chat", async (event, payload = {}) => {
  try {
    return await aiChat.chat({
      settings: payload.settings,
      database,
      messages: payload.messages,
      images: payload.images,
      subjectId: payload.subjectId,
      sessionId: payload.sessionId,
      questionContext: payload.questionContext,
    });
  } catch (error) {
    return { success: false, error: error?.message || 'AI 请求失败' };
  }
});

/** 外部对话导入：把粘贴文本 / 文件内容 / 截图整理成结构化对话（不落库） */
ipcMain.handle("aiChat:structureChatLog", async (event, payload = {}) => {
  try {
    return await aiChat.structureChatLog({
      settings: payload.settings,
      text: payload.text,
      images: payload.images,
    });
  } catch (error) {
    return { success: false, error: error?.message || "整理对话失败" };
  }
});

/** 预览确认后落库：建「导入」会话并写入消息 */
ipcMain.handle("aiChat:importChatLog", (event, payload = {}) => {
  try {
    return aiChat.importChatLog({
      database,
      title: payload.title,
      subjectId: payload.subjectId,
      messages: payload.messages,
    });
  } catch (error) {
    return { success: false, error: error?.message || "导入失败" };
  }
});

/**
 * 分享链接导入（DeepSeek 未公开接口，脆弱能力）
 * 只负责读取并当场下载附件；确认入库仍走现有预览流程。
 */
ipcMain.handle("aiChat:importShareLink", async (event, payload = {}) => {
  try {
    return await shareImport.fetchAndPrepare({
      url: payload.url,
      includeThinking: Boolean(payload.includeThinking),
    });
  } catch (error) {
    return {
      success: false,
      code: "UNKNOWN",
      error: error?.message || "读取分享失败",
      hint: "请改用复制全文或截图导入。",
    };
  }
});

ipcMain.handle("aiChat:commitShareImport", (event, payload = {}) => {
  try {
    return shareImport.commit({
      database,
      importId: payload.importId,
      title: payload.title,
      subjectId: payload.subjectId,
      messages: payload.messages,
    });
  } catch (error) {
    return { success: false, code: "UNKNOWN", error: error?.message || "导入失败", hint: "" };
  }
});

/**
 * 手机扫码传图：只在用户点开时临时监听局域网端口，关闭 / 超时 / 退出应用即停止。
 * 事件走 phoneUpload:event（opened / images / closed）。
 */
ipcMain.handle("phoneUpload:start", async (event, options = {}) => {
  const sender = event.sender;
  try {
    return await phoneUpload.start({
      ttlMs: options.ttlMs,
      idleMs: options.idleMs,
      title: options.title,
      lead: options.lead,
      onEvent: (payload) => {
        if (sender && !sender.isDestroyed()) sender.send("phoneUpload:event", payload);
      },
    });
  } catch (error) {
    return {
      success: false,
      code: "START_FAILED",
      error: error?.message || "启动手机传图失败",
      hint: "请重试；如果反复失败，检查是否有安全软件拦截本地端口监听。",
    };
  }
});

ipcMain.handle("phoneUpload:stop", () => phoneUpload.stop("user"));

ipcMain.handle("phoneUpload:status", () => phoneUpload.status());

/** 流式：答疑与做事共用；事件走 aiChat:event（delta / done / error / cancelled） */
ipcMain.handle("aiChat:chatStreamStart", async (event, payload = {}) => {
  const requestId = String(payload.requestId || "").trim();
  if (!requestId) return { success: false, error: "requestId 不能为空" };

  const sender = event.sender;
  const previous = activeAssistantStreams.get(requestId);
  if (previous) {
    try { previous.abortController.abort(); } catch { /* 忽略 */ }
    activeAssistantStreams.delete(requestId);
  }

  const abortController = new AbortController();
  activeAssistantStreams.set(requestId, { abortController, senderId: sender.id });

  (async () => {
    try {
      const result = await aiChat.chatStream({
        settings: payload.settings,
        database,
        messages: payload.messages,
        images: payload.images,
        subjectId: payload.subjectId,
        sessionId: payload.sessionId,
        questionContext: payload.questionContext,
        diagramContext: payload.diagramContext,
        signal: abortController.signal,
        onDelta: (delta) => emitAiChatEvent(sender, { requestId, type: "delta", delta }),
      });
      if (abortController.signal.aborted) {
        emitAiChatEvent(sender, { requestId, type: "cancelled" });
        return;
      }
      emitAiChatEvent(sender, { requestId, type: "done", ...result });
    } catch (error) {
      if (abortController.signal.aborted) {
        emitAiChatEvent(sender, { requestId, type: "cancelled" });
      } else {
        emitAiChatEvent(sender, { requestId, type: "error", error: error?.message || "AI 请求失败" });
      }
    } finally {
      activeAssistantStreams.delete(requestId);
    }
  })();

  return { success: true };
});

ipcMain.handle("aiChat:chatStreamCancel", (event, requestId) => {
  const id = String(requestId || "").trim();
  const holder = activeAssistantStreams.get(id);
  if (!holder) return { success: false };
  try { holder.abortController.abort(); } catch { /* 忽略 */ }
  activeAssistantStreams.delete(id);
  return { success: true };
});

ipcMain.handle("aiChat:saveMessageImages", (event, input = {}) => aiAssets.saveImages(input || {}));
ipcMain.handle("aiChat:readImage", (event, relativePath) => aiAssets.readImage(relativePath));
ipcMain.handle("aiChat:imageStats", (event, sessionId) => aiAssets.stats(sessionId));
ipcMain.handle("aiChat:cleanupImages", () => aiAssets.cleanupAll());
ipcMain.handle("aiChat:updateMessageMeta", (event, { messageId, meta } = {}) => database.updateAIChatMessageMeta(messageId, meta));
ipcMain.handle("aiChat:setSessionContext", (event, { sessionId, context } = {}) => {
  // 发新消息时用题目上下文覆盖 context_json，但要保留工作台写入的分析记忆
  try {
    const prev = database.getAIChatSession(sessionId);
    const prevContext = prev?.context_json ? JSON.parse(prev.context_json) : null;
    if (prevContext?.analysis && context && typeof context === 'object' && !Array.isArray(context)) {
      return database.updateAIChatSessionContext(sessionId, { ...context, analysis: prevContext.analysis });
    }
  } catch { /* 解析失败按原逻辑覆盖 */ }
  return database.updateAIChatSessionContext(sessionId, context);
});

/** 学科分析工作台：把结果并入会话上下文，供后续追问引用 */
ipcMain.handle("aiChat:saveSessionAnalysis", (event, { sessionId, analysis } = {}) => {
  try {
    return database.saveAIChatSessionAnalysis(sessionId, analysis);
  } catch (error) {
    return { success: false, error: error?.message || '保存分析结果失败' };
  }
});

/** 题目级分析缓存：同一道题在新会话里重开工作台时直接复用，避免重新读题 / 重新求解 */
ipcMain.handle("analysis:getCache", (event, payload = {}) => {
  const { ANALYSIS_VERSION } = require("./src/main/plugins/manifest.js");
  try {
    const direct = database.getQuestionAnalysisCache(payload || {});
    if (!direct?.success || direct.cache) {
      return direct?.success ? { ...direct, currentAnalysisVersion: ANALYSIS_VERSION } : direct;
    }
    const requested = String(payload?.pluginId || "").trim();
    if (!["circuit-diagram", "electrical-machines-diagram"].includes(requested)) return direct;
    const legacy = database.getQuestionAnalysisCache({
      questionId: payload.questionId,
      pluginId: "electrical-analysis",
    });
    if (!legacy?.success || !legacy.cache) return direct;
    const oldKind = String(legacy.cache.ir?.kind || "").trim();
    const engines = analysisPlugins.pluginEngines(requested);
    if (oldKind && engines.includes(oldKind)) {
      return {
        success: true,
        currentAnalysisVersion: ANALYSIS_VERSION,
        cache: {
          ...legacy.cache,
          fallbackFrom: "electrical-analysis",
          reusedAs: requested,
          kindVerified: true,
        },
      };
    }
    return {
      success: true,
      currentAnalysisVersion: ANALYSIS_VERSION,
      cache: null,
      fallbackRejected: {
        reason: oldKind ? "kind_mismatch" : "kind_missing",
        oldKind,
      },
    };
  } catch (error) {
    return { success: false, cache: null, error: error?.message || '读取分析缓存失败' };
  }
});

ipcMain.handle("analysis:saveCache", (event, payload = {}) => {
  const { ANALYSIS_VERSION } = require("./src/main/plugins/manifest.js");
  try {
    // 顺手做过期/超量清理，避免缓存只增不删越占越大
    database.pruneQuestionAnalysisCache?.({ maxAgeDays: 45, maxRows: 2000 });
    return database.saveQuestionAnalysisCache({ ...(payload || {}), analysisVersion: ANALYSIS_VERSION });
  } catch (error) {
    return { success: false, error: error?.message || '写入分析缓存失败' };
  }
});

ipcMain.handle("analysis:deleteCache", (event, payload = {}) => {
  try {
    return database.deleteQuestionAnalysisCache(payload || {});
  } catch (error) {
    return { success: false, error: error?.message || '删除分析缓存失败' };
  }
});

/* --------------------------------------------- 科目体系（学习平台） */

ipcMain.handle("subject:save", (event, input) => {
  const subject = subjectManager.saveSubject(input || {});
  return subject;
});

ipcMain.handle("subject:list", () => {
  return subjectManager.getSubjects();
});

ipcMain.handle("subject:get", (event, id) => {
  return subjectManager.getSubject(id);
});

/* --------------------------------------------- 存储与同步 */

async function chooseStorageDirectory(payload = {}) {
  const picked = await dialog.showOpenDialog({
    title: payload.title || "选择目录",
    defaultPath: payload.defaultPath || undefined,
    properties: ["openDirectory", "createDirectory"],
  });
  if (picked.canceled || !picked.filePaths?.length) return { success: false, canceled: true };
  return { success: true, path: picked.filePaths[0] };
}

function allowedOpenRoots() {
  return [storage.getStudyRoot(), storage.getPluginRoot(), storage.getSyncRoot()]
    .filter(Boolean)
    .map((item) => pathGuard.normalizePath(item))
    .filter((item) => item.ok)
    .map((item) => item.path);
}

ipcMain.handle("storage:getConfig", () => storage.getConfig());

ipcMain.handle("storage:validateRoot", (event, payload = {}) => storage.validateRoot(payload || {}));

ipcMain.handle("storage:setPluginRoot", (event, payload = {}) => storage.savePluginRoot(payload || {}));

ipcMain.handle("storage:setSyncRoot", (event, payload = {}) => storage.saveSyncRoot(payload || {}));

ipcMain.handle("storage:initPluginRoot", (event, payload = {}) => storage.initPluginRoot(payload || {}));

ipcMain.handle("storage:chooseDirectory", (event, payload = {}) => chooseStorageDirectory(payload || {}));

ipcMain.handle("storage:openRoot", async (event, payload = {}) => {
  const normalized = pathGuard.normalizePath(String(payload?.path || "").trim());
  if (!normalized.ok) return { success: false, error: normalized.message };
  const allowed = allowedOpenRoots().some((item) => item.toLowerCase() === normalized.path.toLowerCase())
    || pathGuard.isInside(storage.getPluginRoot(), normalized.path);
  if (!allowed) return { success: false, error: "只能打开已配置的存储目录或插件子目录" };
  if (!fs.existsSync(normalized.path)) return { success: false, error: "目录不存在" };
  const error = await shell.openPath(normalized.path);
  return error ? { success: false, error } : { success: true, path: normalized.path };
});

/* ---------------------------------------- 英语学习插件数据承接（P2） */

ipcMain.handle("storage:translationStatus", () => {
  const mainDb = database.getDatabase();
  if (!mainDb) return { success: false, error: "数据库尚未初始化" };
  return {
    success: true,
    plan: translationMigrate.planTranslationMigration(mainDb),
    legacyPresent: translationMigrate.legacyTablesPresent(mainDb),
    pluginRoot: storage.getPluginRoot(),
    pluginRootState: storage.validateRoot({ kind: "plugin", path: storage.getPluginRoot() }).state,
  };
});

ipcMain.handle("storage:migrateTranslation", async (event, payload = {}) => {
  const mainDb = database.getDatabase();
  if (!mainDb) return { success: false, error: "数据库尚未初始化" };
  const rootStatus = storage.validateRoot({ kind: "plugin", path: storage.getPluginRoot() });
  if (rootStatus.state !== "ready") {
    return { success: false, error: "插件目录不可用，请先在「设置 → 存储与同步」初始化插件目录" };
  }
  if (!translationMigrate.legacyTablesPresent(mainDb).length) {
    return { success: false, error: "主库已没有 translation_* 旧表，无需再次承接" };
  }

  const backup = await databaseBackup.createBackup(mainDb, "manual");
  const backupValid = backup.success ? databaseBackup.validateBackup(backup.backup.name) : { success: false };

  let migration = null;
  try {
    const store = analysisPlugins.getDataStore();
    const pluginDb = store.openDatabase("english-learning", "english-learning.db");
    translationReview.ensureSchema(pluginDb);
    migration = translationMigrate.migrateTranslationData({ mainDb, pluginDb });
    if (migration.rejects?.length) {
      const dataDir = store.ensureDataDir("english-learning").path;
      fs.writeFileSync(
        path.join(dataDir, "migration-rejects.jsonl"),
        migration.rejects.map((item) => JSON.stringify(item)).join("\n"),
        "utf8",
      );
    }
  } catch (error) {
    return { success: false, error: `承接英语数据失败：${error.message}`, backup: backup.backup || null };
  }

  const deviceId = storage.ensureDeviceId();
  const batchId = `${deviceId}-${Date.now()}`;
  let records = null;
  let retiredRecorded = false;
  try {
    records = createRecords(mainDb);
    records.createBatch({
      id: batchId,
      deviceId,
      stage: "copy",
      backupDir: backup.backup?.name || "",
    });
    (migration.tables || []).forEach((item) => records.createItem({
      batchId,
      pluginId: item.table,
      source: "main",
      target: "english-learning",
      itemCount: item.targetRows,
      stage: "verify",
    }));
    // 先记录待删表清单，满足删表门禁第 3 条
    records.finishBatch({
      id: batchId,
      stage: "done",
      retiredTables: { tables: migration.tables || [], backup: backup.backup?.name || "" },
    });
    retiredRecorded = true;
  } catch (error) {
    console.warn("[Storage] 记录英语数据承接批次失败:", error?.message || error);
  }

  const gates = translationMigrate.verifyGates({
    backupOk: Boolean(backup.success),
    backupValid: Boolean(backupValid.success),
    tables: migration.tables || [],
    retiredRecorded,
  });

  let retired = null;
  if (payload.confirmRetire === true && gates.ok) {
    retired = translationMigrate.retireTranslationTables(mainDb, { gates });
  }

  return {
    success: Boolean(migration.success),
    batchId,
    backup: backup.backup || null,
    backupValid: Boolean(backupValid.success),
    tables: migration.tables || [],
    rejects: migration.rejects || [],
    gates,
    retired,
    legacyPresent: translationMigrate.legacyTablesPresent(mainDb),
  };
});

/* ---------------------------------------- 旧库空表清理（0 行时直接删，进数据回收站） */

ipcMain.handle("storage:cleanupEmptyLegacyTables", () => {
  const mainDb = database.getDatabase();
  if (!mainDb) return { success: false, error: "数据库尚未初始化" };
  const result = translationMigrate.dropEmptyLegacyTables(mainDb);
  if (!result.success) return result;
  if (result.tables.length) {
    dataTrash.pushItem({
      kind: "legacy-tables",
      label: `旧库空表 ${result.tables.length} 张`,
      detail: result.tables.map((item) => item.name).join("、"),
      payload: { tables: result.tables },
    });
  }
  return { ...result, legacyPresent: translationMigrate.legacyTablesPresent(mainDb) };
});

/* ---------------------------------------- 数据回收站 */

function refreshTrashState() {
  dataTrash.init({ stateFile: path.join(analysisPlugins.pluginRoot(), ".studystudio", "data-trash.json") });
}

ipcMain.handle("storage:trashList", () => {
  refreshTrashState();
  return dataTrash.listItems();
});

ipcMain.handle("storage:trashRestore", (event, payload = {}) => {
  refreshTrashState();
  return dataTrash.restoreItem(payload || {});
});

ipcMain.handle("storage:trashRemove", (event, payload = {}) => {
  refreshTrashState();
  return dataTrash.removeItem(payload || {});
});

/* ---------------------------------------- 插件目录迁移（旧目录 → 插件根） */

ipcMain.handle("storage:planMigration", () => migrationService.plan());

ipcMain.handle("storage:runMigration", (event, payload = {}) => migrationService.run(payload || {}));

ipcMain.handle("storage:lastMigration", () => migrationService.lastMigration());

ipcMain.handle("storage:rollbackMigration", (event, payload = {}) => migrationService.rollback(payload || {}));

/* ---------------------------------------- 双端同步（个人云盘 / 局域网共享） */

ipcMain.handle("sync:getStatus", () => syncService.status());

ipcMain.handle("sync:run", (event, payload = {}) => {
  const result = syncService.run(payload || {});
  try {
    auditLog.append({
      action: "sync.run",
      ok: result?.success !== false,
      detail: result?.success === false ? (result?.error || "同步失败") : `导出/导入完成，冲突 ${result?.imported?.conflicts?.length || 0} 项`,
    });
  } catch { /* 审计失败不影响主流程 */ }
  return result;
});

ipcMain.handle("sync:setSessionSync", (event, payload = {}) => syncService.setSessionSync(payload || {}));

ipcMain.handle("audit:list", (event, payload = {}) => auditLog.list(payload || {}));

ipcMain.handle("audit:clear", () => auditLog.clear());

ipcMain.handle("sync:openConflicts", async () => {
  const root = storage.getSyncRoot();
  if (!root) return { success: false, error: "尚未配置同步目录" };
  const dir = path.join(root, "conflicts");
  try {
    fs.mkdirSync(dir, { recursive: true });
    const error = await shell.openPath(dir);
    return error ? { success: false, error } : { success: true };
  } catch (error) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle("sync:listConflicts", () => syncService.listConflicts());

ipcMain.handle("sync:resolveConflict", (event, payload = {}) => {
  const result = syncService.resolveConflict(payload || {});
  try {
    auditLog.append({
      action: "sync.conflict",
      ok: result?.success !== false,
      detail: `${payload?.action || ""} ${result?.table || ""}/${result?.pk || ""}`.trim() || result?.error || "",
    });
  } catch { /* 忽略 */ }
  return result;
});

/* --------------------------------------------- 学科分析插件 */

ipcMain.handle("plugins:list", () => analysisPlugins.listPlugins());

ipcMain.handle("plugins:devMode", () => ({ allowThirdParty: analysisPlugins.allowThirdParty() }));

ipcMain.handle("plugins:detail", (event, id) => analysisPlugins.getDetail(id));

ipcMain.handle("plugins:forSubject", (event, subjectId) => analysisPlugins.forSubject(subjectId));

ipcMain.handle("plugins:setEnabled", (event, { id, enabled } = {}) =>
  analysisPlugins.setEnabled(id, enabled));

ipcMain.handle("plugins:import", async () => {
  const picked = await dialog.showOpenDialog({
    title: "导入学科分析插件",
    properties: ["openFile"],
    filters: [
      { name: "插件清单", extensions: ["json", "ssplugin"] },
    ],
  });
  if (picked.canceled || !picked.filePaths?.length) return { success: false, canceled: true };
  return analysisPlugins.importFromFile(picked.filePaths[0]);
});

ipcMain.handle("plugins:importFile", (event, filePath) => analysisPlugins.importFromFile(filePath));

ipcMain.handle("plugins:rootInfo", () => analysisPlugins.getRootInfo());

ipcMain.handle("plugins:bundledStatus", () => analysisPlugins.bundledStatus());

ipcMain.handle("plugins:seedBundled", (event, payload = {}) => analysisPlugins.seedBundled(payload || {}));

ipcMain.handle("plugins:updateBundled", (event, payload = {}) => analysisPlugins.updateBundled(payload || {}));

ipcMain.handle("plugins:migrationPlan", () => analysisPlugins.migrationPlan());

ipcMain.handle("plugins:migrate", (event, payload = {}) => analysisPlugins.migratePlugins(payload || {}));

ipcMain.handle("plugins:migrationLast", () => analysisPlugins.migrationLast());

ipcMain.handle("plugins:migrationRollback", (event, payload = {}) => analysisPlugins.migrationRollback(payload || {}));

ipcMain.handle("plugins:repoList", () => analysisPlugins.repoList());

ipcMain.handle("plugins:checkUpdates", (event, payload = {}) => analysisPlugins.checkPluginUpdates(payload || {}));

ipcMain.handle("plugins:installFromRepo", (event, payload = {}) => analysisPlugins.installFromRepo(payload || {}));

ipcMain.handle("plugins:installLocalPackage", (event, payload = {}) => analysisPlugins.installLocalPackage(payload || {}));

ipcMain.handle("plugins:autoImport", (event, payload = {}) => analysisPlugins.autoImportPlugins(payload || {}));

ipcMain.handle("plugins:update", (event, payload = {}) => analysisPlugins.installFromRepo(payload || {}));

ipcMain.handle("plugins:inspect", (event, id) => analysisPlugins.inspectRemoval(id));

ipcMain.handle("plugins:deleted", () => analysisPlugins.listDeletedPlugins());

ipcMain.handle("plugins:remove", (event, payload) => analysisPlugins.removePlugin(payload));

ipcMain.handle("plugins:restore", (event, payload) => analysisPlugins.restorePlugin(payload));

// 备份已清理的删除记录：彻底移除时可先放进数据回收站
ipcMain.handle("plugins:purgeDeleted", (event, payload = {}) => {
  const result = analysisPlugins.purgeDeletedRecord(payload || {});
  if (!result.success) return result;
  refreshTrashState();
  dataTrash.pushItem({
    kind: "plugin-tombstone",
    label: String(result.record?.name || result.record?.pluginId || payload?.id || "插件删除记录"),
    detail: "已删除插件记录",
    payload: { id: result.id, record: result.record },
  });
  return result;
});

ipcMain.handle("plugins:extract", (event, payload = {}) => analysisPlugins.extract(payload));

/** 题目资产 → base64：供「问 AI → 学科分析」自动带入原图 */
ipcMain.handle("assets:toBase64", (event, url) => questionAssets.assetToBase64(url));

ipcMain.handle("plugins:solve", (event, payload = {}) => analysisPlugins.solve(payload));

/** 电力系统等量变换：在用户确认原图之后调用 */
ipcMain.handle("plugins:transform", (event, payload = {}) => analysisPlugins.transform(payload));

/** 电力系统：用户确认原图后，AI 按题目要求做等效变换并解题 */
ipcMain.handle("plugins:solvePower", (event, payload = {}) => analysisPlugins.solvePower(payload));

ipcMain.handle("plugins:explain", (event, payload = {}) => analysisPlugins.explain(payload));

/** 工作台左下角答疑：就当前相量图关系追问，可返回补充显示关系 */
ipcMain.handle("plugins:assist", (event, payload = {}) => analysisPlugins.assist(payload || {}));

/**
 * 统一 AI 工作台：自动判题 → 抽取 →（人机 gate）→ 求解。
 * 传 runId 时通过 plugins:orchestrate:event 流式推送进度事件。
 */
ipcMain.handle("plugins:orchestrate", async (event, payload = {}) => {
  const runId = String(payload.runId || "");
  const onEvent = runId
    ? (detail) => {
      try {
        event.sender.send("plugins:orchestrate:event", { runId, event: detail });
      } catch {
        /* 窗口已关闭，忽略 */
      }
    }
    : undefined;
  try {
    return await analysisPlugins.orchestrate({ ...payload, onEvent });
  } catch (error) {
    return { success: false, stage: "orchestrate", error: error?.message || String(error) };
  }
});

/** 科目学习数据统计（题库/错题，含预置科目的分类联动） */
ipcMain.handle("subject:stats", (event, id) => {
  try {
    return subjectManager.getSubjectStats(id);
  } catch (error) {
    console.warn("[Subjects] 统计失败:", error?.message || error);
    return { papers: 0, questions: 0, wrong: 0 };
  }
});

ipcMain.handle("subject:delete", (event, id) => {
  return subjectManager.deleteSubject(id);
});

/** 读取教材某一页原文（引用溯源弹窗用，只读，不写用户数据） */
ipcMain.handle("subject:textbookPage", (event, { subjectId, page } = {}) => {
  const materialContext = require("./src/main/materialContext.js");
  return materialContext.readTextbookPage(subjectId, page);
});

ipcMain.handle("subject:saveTextbook", (event, { subjectId, pages, fileName, totalPages } = {}) => {
  return subjectTextbook.saveTranscription({ subjectId, pages, fileName, totalPages });
});

/** 单页结果即时落盘：中断/关闭应用后可以按页码续传，不必整本重来 */
ipcMain.handle("subject:saveTextbookPage", (event, payload = {}) => {
  try {
    return { success: true, ...subjectTextbook.saveTextbookPage(payload) };
  } catch (error) {
    console.warn("[Subjects] 单页落盘失败:", error?.message || error);
    return { success: false, error: error?.message || "单页落盘失败" };
  }
});

/** 教材页图落盘（整页兜底 + Obsidian 翻页） */
ipcMain.handle("subject:saveTextbookPageImage", (event, payload = {}) => {
  try {
    const textbookFigures = require("./src/main/textbookFigures.js");
    return { success: true, ...textbookFigures.savePageImage(payload) };
  } catch (error) {
    console.warn("[Subjects] 页图落盘失败:", error?.message || error);
    return { success: false, error: error?.message || "页图落盘失败" };
  }
});

/** 页内精确裁出的插图落盘并更新图号索引 */
ipcMain.handle("subject:saveTextbookFigures", (event, payload = {}) => {
  try {
    const textbookFigures = require("./src/main/textbookFigures.js");
    return { success: true, ...textbookFigures.saveFigures(payload) };
  } catch (error) {
    console.warn("[Subjects] 插图落盘失败:", error?.message || error);
    return { success: false, error: error?.message || "插图落盘失败" };
  }
});

/** 本地解析引擎探测（MinerU）：真实执行 Python / import mineru，不再返回假阳性 */
ipcMain.handle("subject:mineruDetect", async () => {
  try {
    return await require("./src/main/textbookMineru.js").detectMineru();
  } catch (error) {
    return { available: false, reason: error?.message || "探测失败" };
  }
});

/* ------------------------------------------------ 运行环境（MinerU / Python / Obsidian） */

/** 分项检测：Python 真执行、mineru 真 import、目录可写、模型字节数、脚本存在 */
ipcMain.handle("runtimeEnv:detect", (event, options = {}) => {
  return runtimeEnv.detectAll({ force: Boolean(options?.force) });
});

/** 一键安装：建 venv → pip install mineru → 下载模型；进度走 mineruEnv:progress */
ipcMain.handle("runtimeEnv:install", (event, input = {}) => {
  return runtimeEnv.installMineru(input || {});
});

ipcMain.handle("runtimeEnv:cancel", () => runtimeEnv.cancelInstall());
ipcMain.handle("runtimeEnv:state", () => runtimeEnv.getInstallState());

/** 手动指定 Python 解释器（已装过 Python 但不在 PATH 时用） */
ipcMain.handle("runtimeEnv:choosePython", async () => {
  try {
    const result = await dialog.showOpenDialog({
      title: "选择 Python 解释器",
      buttonLabel: "使用这个 Python",
      properties: ["openFile"],
      filters: process.platform === "win32"
        ? [{ name: "Python 解释器", extensions: ["exe"] }]
        : [],
    });
    if (result.canceled || !result.filePaths?.[0]) return { success: false, canceled: true };
    return runtimeEnv.choosePython(result.filePaths[0]);
  } catch (error) {
    return { success: false, error: error?.message || "选择失败" };
  }
});

/** 复用本机旧的 D 盘环境（只改配置，不复制模型） */
ipcMain.handle("runtimeEnv:useLegacy", (event, input = {}) => {
  return runtimeEnv.useLegacyEnv(input || {});
});

/** 本地整本解析：MinerU 分批转写 → 逐批落盘 → 教材全文 */
ipcMain.handle("subject:parseTextbookLocal", (event, payload = {}) => {
  const textbookMineru = require("./src/main/textbookMineru.js");
  return textbookMineru.parseTextbookLocal({
    ...payload,
    onProgress: (progress) => {
      // 广播到所有窗口：资料管理页发起解析时，科目卡片也同步显示进度
      broadcastProgress({ subjectId: payload.subjectId, ...progress });
    },
  }).catch((error) => {
    console.error("[Subjects] 本地解析失败:", error?.message || error);
    return { error: error?.message || "本地解析失败" };
  });
});

/** 已完成的页码（断点续传） */
ipcMain.handle("subject:textbookProgress", (event, subjectId) => {
  try {
    return subjectTextbook.getTextbookProgress(subjectId);
  } catch (error) {
    console.warn("[Subjects] 读取解析进度失败:", error?.message || error);
    return { pages: [], fileName: null, total: 0, status: "none" };
  }
});

/** 解析中断：把状态从 parsing 落到 failed，避免卡片一直转圈 */
ipcMain.handle("subject:failTextbook", (event, { subjectId, error } = {}) => {
  return subjectTextbook.markTextbookFailed(subjectId, error);
});

/** 清空教材解析结果 */
ipcMain.handle("subject:resetTextbook", (event, subjectId) => {
  return subjectTextbook.resetTextbook(subjectId);
});

/* --------------------------------------------- 资料管理（主教材 + 补充资料） */

const materialManager = require("./src/main/materialManager.js");
const materialParser = require("./src/main/materialParser.js");
const materialParseQueue = require("./src/main/materialParseQueue.js");

/** 广播给所有渲染窗口（应用内资料管理页与科目卡片都需要同步状态） */
const broadcastToWindows = (channel, payload) => {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(channel, payload);
  }
};
const changed = (subjectId) => broadcastToWindows("materials:changed", { subjectId });
const broadcastProgress = (payload) => broadcastToWindows("subject:mineruProgress", payload);

ipcMain.handle("materials:list", (event, subjectId) => {
  try {
    const data = materialManager.listMaterials(subjectId);
    const active = new Map(materialParseQueue.listTasks(subjectId).map((task) => [task.id, task]));
    data.supplementary = (data.supplementary || []).map((item) => {
      const task = active.get(item.id);
      if (task) return { ...item, parseTask: task };
      // 上次应用退出时中断的任务：队列里已不存在，回到「待解析」而不是永久显示解析中
      if (item.status === "parsing") {
        materialManager.patchSupplementary(subjectId, item.id, { status: "pending", error: null });
        return { ...item, status: "pending", error: null };
      }
      return item;
    });
    return { success: true, ...data };
  } catch (error) {
    return { success: false, error: error?.message || "读取资料清单失败", supplementary: [] };
  }
});

/** 系统文件对话框选学习资料（避免 file.path 在新版 Electron 里为空） */
ipcMain.handle("materials:pickFiles", async (event) => {
  try {
    const result = await dialog.showOpenDialog({
      title: "添加学习资料",
      buttonLabel: "添加",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "学习资料", extensions: ["pdf", "pptx", "ppt", "md", "markdown", "txt", "png", "jpg", "jpeg", "webp"] },
      ],
    });
    if (result.canceled) return { success: true, files: [] };
    return { success: true, files: result.filePaths };
  } catch (error) {
    return { success: false, error: error?.message || "选择文件失败" };
  }
});

ipcMain.handle("materials:add", (event, { subjectId, filePath, name } = {}) => {
  try {
    const entry = materialManager.addSupplementary({ subjectId, filePath, name });
    changed(subjectId);
    return { success: true, entry };
  } catch (error) {
    return { success: false, error: error?.message || "添加资料失败" };
  }
});

ipcMain.handle("materials:remove", (event, { subjectId, id } = {}) => {
  try {
    if (materialParseQueue.hasTask(subjectId, id)) {
      return { success: false, error: "资料正在解析，完成后再移除" };
    }
    const result = materialManager.removeSupplementary({ subjectId, id });
    if (result.success) changed(subjectId);
    return result;
  } catch (error) {
    return { success: false, error: error?.message || "删除资料失败" };
  }
});

/** 解析补充资料：主进程队列执行，页面切走也不中断；最多同时解析 2 份 */
ipcMain.handle("materials:parse", async (event, { subjectId, id } = {}) => {
  try {
    const item = materialManager.listMaterials(subjectId).supplementary.find((entry) => entry.id === id);
    if (!item) return { success: false, error: "资料不存在" };
    if (!["pdf", "pptx"].includes(item.kind)) {
      return { success: false, error: "该格式暂不支持自动转写" };
    }
    // 已解析完成且页数齐全的直接复用；有缺页时允许重新解析补齐
    if (item.status === "ready" && !(item.missingPages || []).length) return { success: true, already: true, chars: item.chars };

    // PDF 入队前先确认解析环境；缺项直接返回可操作提示，不用等任务失败
    if (item.kind === "pdf") {
      const env = await runtimeEnv.detectMineru();
      if (!env.ready) {
        return {
          success: false,
          code: "mineru-not-ready",
          error: env.message || "本地解析环境未就绪",
          missing: env.missing,
        };
      }
    }

    const { task, reused } = materialParseQueue.enqueue({
      subjectId,
      id,
      name: item.name,
      onStateChange: () => changed(subjectId),
      onProgress: (next) => broadcastProgress({
        subjectId, materialId: id, stage: "material", percent: next.percent, detail: next.detail,
      }),
      run: async (report) => {
        materialManager.patchSupplementary(subjectId, id, { status: "parsing", error: null });
        changed(subjectId);
        try {
          return await materialParser.parseSupplementary({
            subjectId,
            id,
            onProgress: (progress) => report(progress.percent, progress.detail),
          });
        } catch (error) {
          try { materialManager.patchSupplementary(subjectId, id, { status: "failed", error: error.message }); } catch { /* 忽略 */ }
          throw error;
        } finally {
          changed(subjectId);
        }
      },
    });
    changed(subjectId);
    return {
      success: true,
      queued: true,
      reused,
      task,
      concurrency: materialParseQueue.MAX_CONCURRENT,
    };
  } catch (error) {
    return { success: false, error: error?.message || "资料解析失败" };
  }
});

/**
 * 上传/更换主教材：纯本地 MinerU，不依赖 AI 配置。
 * 资料管理页里点「上传主教材」走这里，解析完成后知识清单/题目可在设置好 AI 后再补。
 */
ipcMain.handle("materials:uploadPrimary", async (event, { subjectId, pdfPath, fileName } = {}) => {
  if (!pdfPath || !fs.existsSync(pdfPath)) return { success: false, error: "PDF 路径无效" };

  // 预检：缺 Python / MinerU / 模型时直接返回可操作提示，不进入「解析中」，
  // 也不再把「下载模型」当成真正的解析进度先显示一遍。
  const env = await runtimeEnv.detectMineru();
  if (!env.ready) {
    return {
      success: false,
      code: "mineru-not-ready",
      error: env.message || "本地解析环境未就绪",
      missing: env.missing,
      action: { section: "runtime" },
    };
  }

  try {
    subjectManager.saveSubject({ id: subjectId, textbookName: fileName, textbookStatus: 'parsing' });
    changed(subjectId);
  } catch (error) {
    return { success: false, error: error?.message || "更新科目状态失败" };
  }
  // 探测器阶段（缺 Python、D 盘不可写）是同步抛错，必须和异步失败走同一条落盘路径，
  // 否则科目会永久停在「解析中」
  const markFailed = (error) => {
    try { subjectTextbook.markTextbookFailed(subjectId, error?.message || "解析失败"); } catch { /* 忽略 */ }
    changed(subjectId);
    return { success: false, error: error?.message || "主教材解析失败" };
  };

  let pending;
  try {
    pending = require("./src/main/textbookMineru.js").parseTextbookLocal({
      subjectId, pdfPath, fileName,
      onProgress: (progress) => broadcastProgress({ subjectId, ...progress }),
    });
  } catch (error) {
    return markFailed(error);
  }

  return pending.then((result) => {
    changed(subjectId);
    return { success: true, ...result };
  }).catch(markFailed);
});

/** 停止主教材解析：杀掉该科目的 MinerU 子进程，保留已落盘的批次供下次续传 */
ipcMain.handle("materials:cancelPrimary", async (event, subjectId) => {
  try {
    const cancelled = require("./src/main/textbookMineru.js").cancelTextbook(subjectId);
    return { success: true, cancelled };
  } catch (error) {
    return { success: false, error: error?.message || "停止解析失败" };
  }
});

/** 系统文件对话框选主教材 PDF */
ipcMain.handle("materials:pickPrimary", async () => {
  try {
    const result = await dialog.showOpenDialog({
      title: "选择主教材 PDF", buttonLabel: "开始解析",
      properties: ["openFile"],
      filters: [{ name: "PDF 教材", extensions: ["pdf"] }],
    });
    if (result.canceled) return { success: true, path: null };
    return { success: true, path: result.filePaths[0] };
  } catch (error) {
    return { success: false, error: error?.message || "选择文件失败" };
  }
});

/** 章节结构表：读取（没有则现场识别并落盘） */
ipcMain.handle("subject:chapterStructure", (event, { subjectId, source = "auto" } = {}) => {
  try {
    const chapterStructure = require("./src/main/chapterStructure.js");
    const { structure, file, created, refreshed, backupPath } = chapterStructure.getStructure({ subjectId, source });
    return { success: true, structure, file, created, refreshed, backupPath };
  } catch (error) {
    return { success: false, error: error?.message || "读取章节结构失败" };
  }
});

/** 章节结构表：用户手动校正后保存 */
ipcMain.handle("subject:saveChapterStructure", (event, { subjectId, source = "auto", chapters } = {}) => {
  try {
    const chapterStructure = require("./src/main/chapterStructure.js");
    const { structure, file } = chapterStructure.saveStructure({ subjectId, source, chapters });
    return { success: true, structure, file };
  } catch (error) {
    return { success: false, error: error?.message || "保存章节结构失败" };
  }
});

/** 章节结构表：按原文重新识别（覆盖手工校正） */
ipcMain.handle("subject:rebuildChapterStructure", (event, { subjectId, source = "auto" } = {}) => {
  try {
    const chapterStructure = require("./src/main/chapterStructure.js");
    const { structure, file, backupPath } = chapterStructure.rebuildStructure({ subjectId, source });
    return { success: true, structure, file, backupPath };
  } catch (error) {
    return { success: false, error: error?.message || "重新识别章节结构失败" };
  }
});

/** 知识清单计划（只读）：章节范围、保留章节、批次数、续跑复用 */
ipcMain.handle("subject:planInventory", (event, payload = {}) => {
  try {
    const knowledgeInventory = require("./src/main/knowledgeInventory.js");
    const result = knowledgeInventory.planKnowledgeInventory(payload || {});
    return { success: true, ...result };
  } catch (error) {
    return { success: false, error: error?.message || "生成知识清单计划失败" };
  }
});

/** 生成知识清单：按章分批，写进笔记库；支持起始章节 / 已学章节 / 补充资料来源 */
ipcMain.handle("subject:generateInventory", async (event, payload = {}) => {
  const {
    subjectId,
    settings,
    source,
    materialId,
    startChapter,
    learnedChapters,
    fromPage,
    toPage,
    modules,
    keepExisting,
    forceRerun,
    concurrency,
  } = payload;
  const requestId = `subj_inv_${Date.now()}`;
  const startedAt = Date.now();
  const sender = event.sender;
  console.info(`[Subjects][Inventory][${requestId}] start`, { subjectId, source, startChapter, fromPage, toPage });
  try {
    const result = await subjectTextbook.generateKnowledgeInventory({
      subjectId,
      settings,
      source,
      materialId,
      startChapter,
      learnedChapters,
      fromPage,
      toPage,
      modules,
      keepExisting,
      forceRerun,
      concurrency,
      onProgress: (progress) => {
        if (!sender || sender.isDestroyed()) return;
        sender.send("subject:inventory:progress", { requestId, ...progress });
      },
    });
    console.info(`[Subjects][Inventory][${requestId}] done`, {
      ms: Date.now() - startedAt,
      chars: result?.chars,
      chapters: result?.chapterCount,
      batches: result?.batches,
      truncated: result?.truncated,
      failed: result?.failedChapters?.length || 0,
      resumed: result?.resumedChapters?.length || 0,
      concurrency: result?.concurrency,
      elapsedMs: result?.elapsedMs,
    });
    return { success: true, ...result };
  } catch (error) {
    console.warn(`[Subjects][Inventory][${requestId}] failed`, { error: error?.message || String(error) });
    return { success: false, error: error?.message || "知识清单生成失败" };
  }
});

/** 教材例题习题提取进题库（逐块进行，进度推给渲染层） */
ipcMain.handle("subject:generateQuestions", async (event, { subjectId, settings, requestId, pages, title, paperId, source, materialIds, questionNo } = {}) => {
  const { controller } = getRecognitionController(requestId);
  const sender = event.sender;
  const send = (payload) => {
    if (!sender || sender.isDestroyed()) return;
    sender.send("subject:questions:progress", { requestId, ...payload });
  };
  try {
    const result = await subjectTextbook.generateTextbookQuestions({
      subjectId,
      settings,
      signal: controller?.signal,
      onProgress: (progress) => send({ stage: "progress", ...progress }),
      pages: pages || null,
      title: title || "",
      paperId: paperId || null,
      questionNo: questionNo || "",
      // 来源：有主教材时主进程会优先主教材；没有主教材时可用 materialIds 限定补充资料
      source: source || "auto",
      materialIds: Array.isArray(materialIds) ? materialIds : [],
    });
    send({ stage: "done", ...result });
    return { success: true, ...result };
  } catch (error) {
    console.warn("[Subjects][Questions] failed:", error?.message || error);
    return { success: false, error: error?.message || "题目提取失败" };
  }
});

/** API 额度/余额耗尽：必须让整本解析停下来，不能把剩下的几百页写成「转写失败」 */
function isInsufficientBalance(error) {
  const text = String(error?.message || error || '');
  return /insufficient[_\s-]?balance|余额不足|余额不够|out of (?:credits|quota)|quota exceeded|402\b|payment required/i.test(text);
}

ipcMain.handle("ai:transcribePage", async (event, { settings, imageBase64, mimeType, requestId, withFigures } = {}) => {
  const { controller } = getRecognitionController(requestId);
  try {
    const options = { signal: controller?.signal };
    const result = withFigures
      ? await aiService.transcribePageWithFigures(settings, imageBase64, mimeType || "image/jpeg", options)
      : { markdown: await aiService.transcribePage(settings, imageBase64, mimeType, options), figures: [], degraded: false };
    return { success: true, ...result };
  } catch (error) {
    console.warn("[AI][Transcribe] page failed:", error?.message || error);
    return {
      success: false,
      error: error?.message || "教材页转写失败",
      insufficientBalance: isInsufficientBalance(error),
    };
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

// 数据库只在真正退出时关闭：macOS 关掉所有窗口后应用仍存活，
// 从 Dock 重新激活窗口时还要继续用同一个连接
app.on("will-quit", () => {
  phoneUpload.stop("quit");
  try { interop.stop(); } catch (error) { console.warn("[Interop] 关闭失败:", error?.message || error); }
  // 解析中途退出：结束仍在跑的 MinerU 提取器，避免留下孤儿进程
  try { parseProcesses.killAll(); } catch (error) { console.warn("[Parse] 结束解析子进程失败:", error?.message || error); }
  database.closeDatabase();
});

'use strict';
/**
 * 英语学习插件自检与修复动作。
 *
 * 自检只读；三个修复动作均要求显式确认，执行后自动复检并返回新状态：
 * - restoreManifest：从随包模板补全缺失的 plugin.json（目标已存在则拒绝）
 * - rebuild：空库或结构缺失时，留存副本后重建 v1 四表
 * - revalidate：重新扫描插件并复检，不重启应用
 */

const fs = require('fs');
const path = require('path');
const errors = require('./errors.js');
const dataDir = require('./dataDir.js');
const markKindFix = require('./paper/markKindFix.js');
const { detectWordBank } = require('./paper/wordBank.js');
const { cardKindOf } = require('./practice/quizFilters.js');
const cardEnrich = require('./cardEnrich.js');

const PLUGIN_ID = 'english-learning';
const DB_FILE = 'english-learning.db';
const MANIFEST_FILE = 'plugin.json';
const REQUIRED_TABLES = [
  'translation_decks',
  'translation_cards',
  'translation_reviews',
  'translation_wrong_book',
];

let ctx = {
  pluginDataStore: null,
  ensureSchema: null,
  getReadSource: null,
  reloadPlugins: null,
  bundledRoot: '',
};

function attach(options = {}) {
  for (const key of Object.keys(ctx)) {
    if (options[key] !== undefined && options[key] !== null) ctx[key] = options[key];
  }
}

function resolveBundledRoot() {
  if (ctx.bundledRoot) return String(ctx.bundledRoot);
  return path.join(__dirname, '..', '..', '..', 'plugins');
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function safePaths() {
  const result = { pluginDir: '', dataDir: '', dbPath: '', manifestPath: '' };
  try {
    result.pluginDir = dataDir.pluginDir();
    result.dataDir = dataDir.dataDir();
    result.dbPath = dataDir.dbPath();
    result.manifestPath = dataDir.manifestPath();
  } catch { /* 目录不可解析时保持空值 */ }
  return result;
}

/** 只读检查：清单、目录可写、库文件与表结构、数据版本 */
function inspectDatabase() {
  const dbPath = dataDir.dbPath();
  const result = {
    exists: false,
    size: 0,
    tables: [],
    missing: [...REQUIRED_TABLES],
    empty: false,
    userVersion: null,
    error: '',
  };
  if (!dbPath) {
    result.error = '数据目录不可解析';
    return result;
  }
  try {
    result.exists = fs.existsSync(dbPath);
    result.size = result.exists ? fs.statSync(dbPath).size : 0;
  } catch (error) {
    result.error = error.message;
    return result;
  }
  if (!result.exists) return result;
  try {
    const db = ctx.pluginDataStore.openDatabase(PLUGIN_ID, DB_FILE);
    result.tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
    try {
      result.userVersion = db.pragma('user_version', { simple: true });
    } catch { /* 老库没有该 pragma 时忽略 */ }
  } catch (error) {
    result.error = error.message;
    return result;
  }
  result.missing = REQUIRED_TABLES.filter((name) => !result.tables.includes(name));
  result.empty = result.tables.length === 0;
  return result;
}

function checkManifest() {
  const manifestPath = dataDir.manifestPath();
  if (!fs.existsSync(manifestPath)) {
    return {
      code: 'E-PLUGIN-001',
      severity: 'blocked',
      title: '缺少插件清单',
      path: manifestPath,
      actions: ['restoreManifest'],
    };
  }
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8').replace(/^\uFEFF/, ''));
    if (manifest.id !== PLUGIN_ID) {
      return {
        code: 'E-PLUGIN-003',
        severity: 'blocked',
        title: '清单 id 与目录名不一致',
        path: manifestPath,
        actions: ['restoreManifest'],
      };
    }
    return { manifest, item: null };
  } catch (error) {
    return {
      code: 'E-PLUGIN-002',
      severity: 'blocked',
      title: '清单无法解析',
      path: manifestPath,
      detail: error.message,
      actions: ['restoreManifest'],
    };
  }
}

function selfCheck() {
  const paths = safePaths();
  const items = [];
  let manifest = null;

  const manifestResult = checkManifest();
  if (manifestResult.item) items.push(manifestResult.item);
  else manifest = manifestResult.manifest;

  try {
    dataDir.assertWritable();
  } catch (error) {
    items.push({
      code: error.code || 'E-DIR-001',
      severity: 'blocked',
      title: '数据目录不可写',
      path: error.path || paths.dataDir,
      detail: error.message,
      actions: ['revalidate'],
    });
  }

  const db = inspectDatabase();
  if (!db.exists) {
    items.push({
      code: 'E-SCHEMA-001',
      severity: 'blocked',
      title: '插件数据库尚未初始化',
      path: paths.dbPath,
      actions: ['rebuild'],
    });
  } else if (db.error) {
    items.push({
      code: 'E-SCHEMA-003',
      severity: 'blocked',
      title: '插件数据库无法打开',
      path: paths.dbPath,
      detail: db.error,
      actions: ['rebuild'],
    });
  } else if (db.empty) {
    items.push({
      code: 'E-SCHEMA-001',
      severity: 'blocked',
      title: '插件数据库为空',
      path: paths.dbPath,
      detail: `文件 ${db.size} 字节，无任何数据表`,
      actions: ['rebuild'],
    });
  } else if (db.missing.length) {
    items.push({
      code: 'E-SCHEMA-002',
      severity: 'blocked',
      title: '插件数据库结构不完整',
      path: paths.dbPath,
      detail: `缺少表：${db.missing.join('、')}`,
      actions: ['rebuild'],
    });
  }

  const manifestVersion = Number(manifest?.dataSchemaVersion) || 1;
  const dbVersion = Number(db.userVersion) || 1;
  if (manifest && dbVersion !== manifestVersion) {
    items.push({
      code: 'E-SCHEMA-000',
      severity: 'info',
      title: '数据版本与清单不一致',
      detail: `清单 dataSchemaVersion=${manifestVersion}，库 user_version=${dbVersion}`,
      actions: [],
    });
  }

  let source = null;
  try {
    source = ctx.getReadSource?.() || null;
  } catch { /* 读源不可判定时不作为阻断项 */ }
  if (source && source.kind === 'main-legacy') {
    items.push({
      code: 'E-SCHEMA-010',
      severity: 'degraded',
      title: '当前仍在读主库旧数据',
      detail: '主库存在 translation_* 数据，迁移承接后将自动切换到插件库。',
      actions: [],
    });
  }

  if (db.exists && !db.error && !db.empty) {
    try {
      const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
      if (paperDb) {
        const version = Number(paperDb.pragma('user_version', { simple: true })) || 0;
        const paperTables = [
          'paper_sentences', 'paper_examples', 'paper_parse_cache', 'paper_practice_sessions',
          'paper_practice_records', 'paper_split_batches', 'paper_split_items',
          'card_recommendations', 'recommendation_runs', 'paper_migration_runs',
        ];
        if (version >= 4) {
          const missingPaper = paperTables.filter((name) => !db.tables.includes(name));
          if (missingPaper.length) {
            items.push({
              code: 'E-PAPER-011', severity: 'degraded', title: '试卷数据结构不完整',
              detail: `缺少表：${missingPaper.join('、')}`, actions: [],
            });
          }
          const duplicatePrimary = paperDb.prepare(`
            SELECT focus_key FROM paper_examples
            WHERE is_primary = 1 AND is_deleted = 0
            GROUP BY focus_key HAVING COUNT(*) > 1 LIMIT 5
          `).all();
          if (duplicatePrimary.length) {
            items.push({
              code: 'E-PAPER-012', severity: 'degraded', title: '存在重复主例句',
              detail: duplicatePrimary.map((row) => row.focus_key).join('、'), actions: [],
            });
          }
          const badDeck = paperDb.prepare(`
            SELECT id FROM translation_decks
            WHERE deck_kind = 'paper' AND paper_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM paper_documents p WHERE p.id = translation_decks.paper_id)
            LIMIT 5
          `).all();
          if (badDeck.length) {
            items.push({
              code: 'E-PAPER-013', severity: 'degraded', title: '试卷文件夹绑定失效',
              detail: `${badDeck.length} 个文件夹指向不存在的试卷`, actions: [],
            });
          }
          const badDocDeck = paperDb.prepare(`
            SELECT id FROM paper_documents
            WHERE deck_id IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM translation_decks d WHERE d.id = paper_documents.deck_id AND d.deck_kind = 'paper')
            LIMIT 5
          `).all();
          if (badDocDeck.length) {
            items.push({
              code: 'E-PAPER-014', severity: 'degraded', title: '试卷与文件夹绑定不一致',
              detail: `${badDocDeck.length} 份试卷的 deck_id 无效`, actions: [],
            });
          }
          const labels = paperDb.prepare('SELECT source_label FROM paper_examples WHERE source_label IS NOT NULL LIMIT 200').all();
          if (labels.some((row) => /[A-Za-z]:[\\/]|^\/|^\\\\/.test(row.source_label))) {
            items.push({
              code: 'E-PAPER-015', severity: 'blocked', title: '例句出处包含绝对路径',
              detail: '请清理 source_label 中的绝对路径', actions: [],
            });
          }
          const mismatch = paperDb.prepare(`
            SELECT COUNT(*) AS n FROM paper_marks m
            JOIN paper_paragraphs p ON p.id = m.paragraph_id
            WHERE substr(p.text, m.start_offset + 1, length(m.text)) <> m.text
          `).get();
          if (mismatch && mismatch.n > 0) {
            items.push({
              code: 'E-PAPER-016', severity: 'degraded', title: '标记区间与原文不一致',
              detail: `${mismatch.n} 条待修复（不自动修改）`, actions: [],
            });
          }
          let staleMarks = null;
          try { staleMarks = markKindFix.preview(paperDb); } catch { staleMarks = null; }
          if (staleMarks && staleMarks.ok && staleMarks.scanned > 0) {
            items.push({
              code: 'E-PAPER-017', severity: 'degraded', title: '历史长难句被标成生词',
              detail: `${staleMarks.scanned} 条可迁入长难句库`, actions: ['fixMarkKind'],
            });
          }
          let wordBankCount = 0;
          try {
            const exampleRows = paperDb.prepare(
              "SELECT text FROM paper_examples WHERE is_deleted = 0 AND text IS NOT NULL AND text <> ''",
            ).all();
            wordBankCount = exampleRows.filter((row) => detectWordBank(row.text)).length;
          } catch { wordBankCount = 0; }
          if (wordBankCount > 0) {
            items.push({
              code: 'E-PAPER-018', severity: 'degraded', title: '例句取自选词填空选项表',
              detail: `${wordBankCount} 条例句是选项列表而不是正文句子；小测已跳过这类例句，可一键替换为同一试卷正文里的真实原句。`,
              actions: ['fixWordBankExamples'],
            });
          }
        }
        // card_kind 与词条形态不一致：历史批量导入把单词卡（soundtrack / inducing / slept）
        // 也写成了 phrase，导致小测「仅单词」几乎抽不到题。筛选已改为按 focus_en 形态
        // 实时判定，这里额外提供一键回填，把数据本身也修正。
        let kindDrift = 0;
        try {
          const kindRows = paperDb.prepare(`
            SELECT focus_en, card_kind FROM translation_cards
            WHERE COALESCE(deleted_at, '') = ''
          `).all();
          kindDrift = kindRows.filter(
            (row) => cardKindOf({ focus_en: row.focus_en }) !== String(row.card_kind || ''),
          ).length;
        } catch { kindDrift = 0; }
        if (kindDrift > 0) {
          items.push({
            code: 'E-CARD-001', severity: 'degraded', title: '单词/词组类型标记不准',
            detail: `${kindDrift} 张卡的 card_kind 与词条形态不一致；小测筛选已按形态实时判定，可一键回填修正数据。`,
            actions: ['fixCardKind'],
          });
        }
        // 缺例句 / 缺释义：answer_en 直接就是词条本身时，小测只能退化成「看中文默写」，
        // 没法在句子语境里挖空。用内置联网词典 + AI 补例句、释义，顺带补音标。
        let enrichPending = null;
        try { enrichPending = cardEnrich.findPending(paperDb, 1); } catch { enrichPending = null; }
        if (enrichPending && enrichPending.total > 0) {
          const parts = [];
          if (enrichPending.breakdown.noExample) parts.push(`${enrichPending.breakdown.noExample} 张缺例句`);
          if (enrichPending.breakdown.noHint) parts.push(`${enrichPending.breakdown.noHint} 张缺中文释义`);
          items.push({
            code: 'E-CARD-002', severity: 'degraded', title: '词条缺例句或释义',
            detail: `${enrichPending.total} 张卡待补全（${parts.join('、')}）；缺例句的词条不参与小测抽题，补全后即可在句子语境中挖空。`,
            count: enrichPending.total,
            actions: ['enrichAll', 'enrichCards'],
          });
        }
        // 例句是句子、但下面挂的中文是词条释义（历史导入把 hint_zh 抄进了 prompt_zh）
        const zhMismatch = (enrichPending && enrichPending.breakdown && enrichPending.breakdown.zhMismatch) || 0;
        if (zhMismatch > 0) {
          items.push({
            code: 'E-CARD-003', severity: 'degraded', title: '例句中文对不上',
            detail: `${zhMismatch} 张卡的例句下面挂的是词条释义而不是例句翻译，小测里会看到中文和英文对不上；可一次性重译这些例句。`,
            count: zhMismatch,
            actions: ['enrichDeep'],
          });
        }
        // 分类漂移：老规则只看释义里有没有「写作/僻义」几个字，真实库 4259 张全落在生词。
        // 按备注（B尽量会拼写）与词条形态重算后，这里报出「和现有分类不一致」的张数。
        let categoryDrift = 0;
        try {
          const { classifyRow } = require('./category.js');
          const categoryRows = paperDb.prepare(`
            SELECT focus_en, card_kind, hint_zh, trigger_zh, tag, pitfall, note, hint_note,
                   alternatives_en, primary_category
            FROM translation_cards
            WHERE COALESCE(deleted_at, '') = '' AND COALESCE(origin, 'import') <> 'user'
          `).all();
          for (const row of categoryRows) {
            if (classifyRow(row).primary !== row.primary_category) categoryDrift += 1;
          }
        } catch { categoryDrift = 0; }
        if (categoryDrift > 0) {
          items.push({
            code: 'E-CARD-005', severity: 'degraded', title: '词条分类不准',
            detail: `${categoryDrift} 张卡的分类与备注/词条形态不一致（例如备注写了「会拼写」却还挂在生词）；可一键按新规则重算。`,
            count: categoryDrift,
            actions: ['reclassifyCards'],
          });
        }
      }
    } catch { /* 试卷自检失败不阻断主流程 */ }
  }

  const blocked = items.filter((item) => item.severity === 'blocked');
  const degraded = items.filter((item) => item.severity === 'degraded');
  const state = blocked.length ? 'blocked' : degraded.length ? 'degraded' : 'ok';

  return {
    state,
    ok: state === 'ok',
    plugin: {
      id: PLUGIN_ID,
      name: manifest?.name || '英语学习插件',
      version: manifest?.version || '',
      dataSchemaVersion: manifestVersion,
    },
    dirs: {
      pluginRoot: paths.pluginDir ? path.dirname(paths.pluginDir) : '',
      pluginDir: paths.pluginDir,
      dataDir: paths.dataDir,
      dbPath: paths.dbPath,
    },
    source,
    database: {
      exists: db.exists,
      size: db.size,
      tables: db.tables,
      missing: db.missing,
      userVersion: db.userVersion,
    },
    items: items.map((item) => ({ ...errors.describe(item.code), ...item })),
    checkedAt: new Date().toISOString(),
  };
}

function backupBeforeRebuild(dbPath) {
  if (!dbPath || !fs.existsSync(dbPath)) return '';
  try {
    const dir = dataDir.resolve('backups');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `empty-${stamp()}.db`);
    fs.copyFileSync(dbPath, target);
    return target;
  } catch (error) {
    throw errors.makeError('E-DIR-001', {
      message: `留存数据库副本失败：${error.message}`,
      path: dbPath,
    });
  }
}

function closeDatabase() {
  try {
    ctx.pluginDataStore?.closeDatabase?.(PLUGIN_ID, DB_FILE);
  } catch { /* 已关闭 */ }
}

function removeDatabaseFiles(dbPath) {
  for (const file of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) {
    try {
      if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    } catch (error) {
      throw errors.makeError('E-DIR-001', {
        message: `无法重建数据库：${error.message}`,
        path: file,
      });
    }
  }
}

function rebuild({ confirm = false, force = false } = {}) {
  if (confirm !== true) {
    return { success: false, code: 'E-CONFIRM-REQUIRED', message: errors.CODES['E-CONFIRM-REQUIRED'].message };
  }
  const dbPath = dataDir.dbPath();
  const before = inspectDatabase();
  const needsRebuild = !before.exists || before.empty || before.missing.length > 0;
  if (before.exists && !needsRebuild && force !== true) {
    return {
      success: false,
      code: 'E-SCHEMA-002',
      message: '数据库结构完整，无需重建',
      hint: '如确需重建，请使用 force。',
    };
  }
  let backupPath = '';
  if (before.exists) backupPath = backupBeforeRebuild(dbPath);
  closeDatabase();
  removeDatabaseFiles(dbPath);
  try {
    const db = ctx.pluginDataStore.openDatabase(PLUGIN_ID, DB_FILE);
    if (typeof ctx.ensureSchema === 'function') ctx.ensureSchema(db);
    else require('../translationReview.js').ensureSchema(db);
  } catch (error) {
    return { success: false, code: 'E-SCHEMA-003', message: `重建失败：${error.message}` };
  }
  const after = selfCheck();
  return {
    success: after.state !== 'blocked',
    action: 'rebuild',
    backupPath,
    state: after.state,
    check: after,
  };
}

function restoreManifest({ confirm = false } = {}) {
  if (confirm !== true) {
    return { success: false, code: 'E-CONFIRM-REQUIRED', message: errors.CODES['E-CONFIRM-REQUIRED'].message };
  }
  const target = dataDir.manifestPath();
  if (fs.existsSync(target)) {
    return {
      success: false,
      code: 'E-DOCTOR-001',
      message: errors.CODES['E-DOCTOR-001'].message,
      path: target,
    };
  }
  const source = path.join(resolveBundledRoot(), PLUGIN_ID, MANIFEST_FILE);
  if (!fs.existsSync(source)) {
    return { success: false, code: 'E-PLUGIN-001', message: '随包模板中也没有清单文件' };
  }
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  } catch (error) {
    return { success: false, code: 'E-DIR-001', message: `补全清单失败：${error.message}` };
  }
  const after = selfCheck();
  return {
    success: after.state !== 'blocked',
    action: 'restoreManifest',
    path: target,
    state: after.state,
    check: after,
  };
}

function revalidate() {
  try {
    const list = ctx.reloadPlugins?.();
    const entry = Array.isArray(list) ? list.find((item) => item.id === PLUGIN_ID) : null;
    const after = selfCheck();
    return {
      success: after.state !== 'blocked',
      action: 'revalidate',
      state: after.state,
      plugin: entry || null,
      check: after,
    };
  } catch (error) {
    return { success: false, code: 'E-PLUGIN-002', message: `重新校验失败：${error.message}` };
  }
}

function fixMarkKind() {
  const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
  if (!paperDb) {
    return { success: false, code: 'E-SCHEMA-003', message: '无法打开插件数据库' };
  }
  const result = markKindFix.apply(paperDb);
  if (result.ok === false) {
    return { success: false, code: result.code || 'E-DOCTOR-002', message: result.message || '迁移失败' };
  }
  const after = selfCheck();
  return {
    success: true,
    action: 'fixMarkKind',
    result,
    state: after.state,
    check: after,
  };
}

function backupDatabase(tag) {
  const dbPath = dataDir.dbPath();
  if (!dbPath || !fs.existsSync(dbPath)) return '';
  try {
    const dir = dataDir.resolve('backups');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `${tag}-${stamp()}.db`);
    fs.copyFileSync(dbPath, target);
    return target;
  } catch {
    return '';
  }
}

/**
 * 当天只备份一次（按日期命名）。补全词条是分批反复执行的动作，
 * 每批都存一份会把备份目录撑爆，但完全不备份又太冒险。
 */
function backupOncePerDay(tag) {
  const dbPath = dataDir.dbPath();
  if (!dbPath || !fs.existsSync(dbPath)) return '';
  try {
    const dir = dataDir.resolve('backups');
    fs.mkdirSync(dir, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const target = path.join(dir, `${tag}-${day}.db`);
    if (fs.existsSync(target)) return target;
    fs.copyFileSync(dbPath, target);
    return target;
  } catch {
    return '';
  }
}

/**
 * 补全词条：缺例句 / 缺中文释义的卡片用内置联网词典 + AI 补齐，顺带补音标。
 * 分批执行（默认 20 张），返回剩余数量，前端可反复点「再补一批」。
 * 只写 answer_en / prompt_zh / hint_zh / pron，不动复习调度字段。
 */
async function enrichCards(payload = {}) {
  const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
  if (!paperDb) {
    return { success: false, code: 'E-SCHEMA-003', message: '无法打开插件数据库' };
  }
  const dryRun = payload.dryRun === true;
  const limit = Math.min(50, Math.max(1, Number(payload.limit) || cardEnrich.DEFAULT_BATCH));

  let backupPath = '';
  if (!dryRun) {
    try { paperDb.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* 忽略 */ }
    backupPath = backupOncePerDay('card-enrich');
  }

  const result = await cardEnrich.enrichCards({ database: paperDb, limit, dryRun });
  if (!result.ok) {
    return { success: false, code: result.code, message: result.message, backupPath };
  }

  const after = selfCheck();
  return {
    success: true,
    action: 'enrichCards',
    dryRun,
    repaired: result.repaired,
    remaining: result.remaining,
    total: result.total,
    breakdown: result.breakdown || null,
    items: result.items || [],
    backupPath,
    state: after.state,
    check: after,
  };
}

/**
 * 单卡补全：词库列表里的 AI 小图标走这里。
 * 与批量补全共用 buildPatch，补例句 / 释义 / 例句译文 / 音标，不动复习调度。
 */
async function enrichOne(payload = {}) {
  const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
  if (!paperDb) {
    return { success: false, code: 'E-SCHEMA-003', message: '无法打开插件数据库' };
  }
  const result = await cardEnrich.enrichOne({ database: paperDb, cardId: payload.cardId });
  if (!result.ok) {
    return { success: false, code: result.code, message: result.message };
  }
  return {
    success: true,
    action: 'enrichOne',
    repaired: result.repaired,
    message: result.message || '',
    // 降级原因留给前端/排查用：402、429、未配置 AI 长得不一样，别只回一句「失败」
    degraded: result.degraded || '',
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
    patch: result.patch || null,
    before: result.before,
    after: result.after,
    card: result.card,
  };
}

/**
 * 一次性补全的后台任务状态。
 *
 * 1900 张卡按每批 20 张、单批 20 秒算，要跑半小时，不可能让 IPC 一直挂着。
 * 这里只维护一份内存状态：动作立刻返回「已开始」，前端轮询 enrichStatus 看进度。
 */
const enrichTask = {
  running: false,
  stopRequested: false,
  total: 0,
  done: 0,
  repaired: 0,
  failed: 0,
  startedAt: 0,
  finishedAt: 0,
  stopped: false,
  error: '',
  remaining: 0,
};

function enrichTaskSnapshot() {
  const elapsedMs = enrichTask.startedAt ? (enrichTask.finishedAt || Date.now()) - enrichTask.startedAt : 0;
  return {
    running: enrichTask.running,
    total: enrichTask.total,
    done: enrichTask.done,
    repaired: enrichTask.repaired,
    failed: enrichTask.failed,
    remaining: enrichTask.remaining,
    stopped: enrichTask.stopped,
    error: enrichTask.error,
    startedAt: enrichTask.startedAt,
    finishedAt: enrichTask.finishedAt,
    elapsedMs,
    // 前端据此算剩余时间，不必自己猜
    percent: enrichTask.total ? Math.min(100, Math.round((enrichTask.done / enrichTask.total) * 100)) : 0,
  };
}

function enrichStatus() {
  // 刻意不跑 selfCheck：轮询每 1.5 秒一次，而自检要扫全库，
  // 补全本身就在写库，再叠加全量自检会把主进程拖慢。收尾时前端会自己刷一次。
  return {
    success: true,
    action: 'enrichStatus',
    task: enrichTaskSnapshot(),
  };
}

function enrichStop() {
  if (!enrichTask.running) {
    return { success: true, action: 'enrichStop', task: enrichTaskSnapshot(), message: '当前没有进行中的补全任务' };
  }
  enrichTask.stopRequested = true;
  return { success: true, action: 'enrichStop', task: enrichTaskSnapshot(), message: '已请求停止，当前批次跑完就收尾' };
}

/**
 * 一次性补全全部待补词条：拍一次快照、逐批跑完，进度通过 enrichStatus 轮询。
 * 只写 answer_en / prompt_zh / hint_zh / pron，不动复习调度字段。
 */
async function enrichAll(payload = {}) {
  const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
  if (!paperDb) {
    return { success: false, code: 'E-SCHEMA-003', message: '无法打开插件数据库' };
  }
  if (enrichTask.running) {
    return { success: false, code: 'E-CARD-002', message: '已有补全任务在进行中，等它跑完或先点停止', task: enrichTaskSnapshot() };
  }

  const dryRun = payload.dryRun === true;
  const deep = payload.deep === true;
  const batch = Math.min(30, Math.max(1, Number(payload.batch) || cardEnrich.DEFAULT_BATCH));
  const maxCards = Math.max(0, Number(payload.maxCards) || 0);

  const pending = cardEnrich.findPending(paperDb, 1, { deep }).total;
  if (!pending) {
    return {
      success: true,
      action: 'enrichAll',
      started: false,
      total: 0,
      remaining: 0,
      message: '没有需要补全的词条',
      task: enrichTaskSnapshot(),
    };
  }
  if (dryRun) {
    return { success: true, action: 'enrichAll', dryRun: true, started: false, total: pending, task: enrichTaskSnapshot() };
  }

  let backupPath = '';
  try { paperDb.pragma('wal_checkpoint(TRUNCATE)'); } catch { /* 忽略 */ }
  backupPath = backupOncePerDay('card-enrich');

  Object.assign(enrichTask, {
    running: true,
    stopRequested: false,
    total: maxCards > 0 ? Math.min(pending, maxCards) : pending,
    done: 0,
    repaired: 0,
    failed: 0,
    startedAt: Date.now(),
    finishedAt: 0,
    stopped: false,
    error: '',
    remaining: pending,
  });

  // 后台跑，不 await：IPC 立刻返回，前端靠 enrichStatus 轮询进度
  setImmediate(() => {
    cardEnrich.enrichAll({
      database: paperDb,
      batch,
      maxCards,
      deep,
      shouldStop: () => enrichTask.stopRequested,
      onProgress: (progress) => {
        enrichTask.done = progress.done;
        enrichTask.repaired = progress.repaired;
        enrichTask.failed = progress.failed;
        enrichTask.remaining = progress.remaining;
      },
    })
      .then((result) => {
        if (result && result.ok === false) {
          enrichTask.error = result.message || '补全失败';
        } else if (result) {
          enrichTask.remaining = result.remaining;
          enrichTask.stopped = Boolean(result.stopped);
          enrichTask.repaired = result.repaired;
          enrichTask.failed = result.failed;
          enrichTask.done = result.done;
        }
      })
      .catch((error) => {
        enrichTask.error = error?.message || String(error);
      })
      .finally(() => {
        enrichTask.running = false;
        enrichTask.finishedAt = Date.now();
        enrichTask.stopRequested = false;
      });
  });

  return {
    success: true,
    action: 'enrichAll',
    started: true,
    total: enrichTask.total,
    backupPath,
    task: enrichTaskSnapshot(),
  };
}

/**
 * 一次性修正「例句中文对不上」：等同 enrichAll 的 deep 模式，
 * 队列里额外收「例句是句子但 prompt_zh 放的是词条释义」的卡。
 */
function enrichDeep(payload = {}) {
  return enrichAll({ ...payload, deep: true });
}

/**
 * 把「选项表被当成例句」的历史数据换回同一试卷正文里的真实原句。
 * 只处理有 paper_id 的例句；定位不到正文的保留原样（小测已跳过，不会出荒谬题）。
 */
function fixWordBankExamples() {
  const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
  if (!paperDb) {
    return { success: false, code: 'E-SCHEMA-003', message: '无法打开插件数据库' };
  }
  let backupPath = '';
  try {
    paperDb.pragma('wal_checkpoint(TRUNCATE)');
    backupPath = backupDatabase('wordbank-fix');
  } catch { backupPath = ''; }

  const answerImport = require('./paper/answerImport.js');
  let papers = [];
  try {
    papers = paperDb.prepare(`
      SELECT DISTINCT paper_id AS id FROM paper_examples
      WHERE is_deleted = 0 AND text IS NOT NULL AND text <> '' AND paper_id IS NOT NULL AND paper_id <> ''
    `).all();
  } catch {
    return { success: false, code: 'E-SCHEMA-003', message: '读取例句失败' };
  }

  let repaired = 0;
  const failed = [];
  for (const row of papers) {
    try {
      const preview = answerImport.exampleRepair({ paperId: row.id, dryRun: true, database: paperDb });
      if (!preview || preview.ok === false || !preview.count) continue;
      const applied = answerImport.exampleRepair({ paperId: row.id, dryRun: false, database: paperDb });
      if (!applied || applied.ok === false) failed.push(row.id);
      else repaired += Number(applied.repaired) || 0;
    } catch {
      failed.push(row.id);
    }
  }

  const after = selfCheck();
  return {
    success: true,
    action: 'fixWordBankExamples',
    repaired,
    failed,
    backupPath,
    state: after.state,
    check: after,
  };
}

/**
 * 把 card_kind 回填成与 focus_en 形态一致的取值。
 * 只改 card_kind 一列，不碰 FSRS 调度字段；执行前留副本。
 */
function fixCardKind() {
  const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
  if (!paperDb) {
    return { success: false, code: 'E-SCHEMA-003', message: '无法打开插件数据库' };
  }
  let backupPath = '';
  try {
    paperDb.pragma('wal_checkpoint(TRUNCATE)');
    backupPath = backupDatabase('card-kind-fix');
  } catch { backupPath = ''; }

  let rows = [];
  try {
    rows = paperDb.prepare(`
      SELECT id, focus_en, card_kind FROM translation_cards
      WHERE COALESCE(deleted_at, '') = ''
    `).all();
  } catch {
    return { success: false, code: 'E-SCHEMA-003', message: '读取词条失败', backupPath };
  }

  const update = paperDb.prepare('UPDATE translation_cards SET card_kind = ? WHERE id = ?');
  let repaired = 0;
  try {
    paperDb.transaction(() => {
      for (const row of rows) {
        const next = cardKindOf({ focus_en: row.focus_en });
        if (next === String(row.card_kind || '')) continue;
        update.run(next, row.id);
        repaired += 1;
      }
    })();
  } catch (error) {
    return {
      success: false,
      code: 'E-SCHEMA-003',
      message: `回填失败：${error.message || error}`,
      backupPath,
    };
  }

  const after = selfCheck();
  return {
    success: true,
    action: 'fixCardKind',
    repaired,
    backupPath,
    state: after.state,
    check: after,
  };
}

/**
 * 重新分类：按备注（会拼写/写作）、僻义标注与词条形态重算 primary_category。
 * 只改分类字段，不动复习调度；用户在词库里手动改过的卡（origin=user）不覆盖。
 */
function reclassifyCards() {
  const paperDb = ctx.pluginDataStore?.openDatabase?.(PLUGIN_ID, DB_FILE);
  if (!paperDb) {
    return { success: false, code: 'E-SCHEMA-003', message: '无法打开插件数据库' };
  }
  let backupPath = '';
  try {
    paperDb.pragma('wal_checkpoint(TRUNCATE)');
    backupPath = backupDatabase('category-fix');
  } catch { backupPath = ''; }

  let result = null;
  try {
    result = require('../translationReview.js').reclassifyCards();
  } catch (error) {
    return { success: false, code: 'E-SCHEMA-003', message: `重新分类失败：${error.message || error}`, backupPath };
  }

  const after = selfCheck();
  return {
    success: true,
    action: 'reclassifyCards',
    scanned: result.scanned,
    repaired: result.changed,
    stats: result.stats,
    backupPath,
    state: after.state,
    check: after,
  };
}

const ACTIONS = {
  restoreManifest,
  rebuild,
  revalidate,
  fixMarkKind,
  fixWordBankExamples,
  fixCardKind,
  reclassifyCards,
  enrichCards,
  enrichAll,
  enrichOne,
  enrichDeep,
  enrichStatus,
  enrichStop,
};

function action(payload = {}) {
  const name = String(payload.name || payload.action || '').trim();
  const handler = ACTIONS[name];
  if (!handler) {
    return { success: false, code: 'E-DOCTOR-002', message: `未知修复动作：${name || '(空)'}` };
  }
  try {
    return handler(payload);
  } catch (error) {
    return { success: false, code: error.code || 'E-DOCTOR-002', message: error.message };
  }
}

module.exports = {
  PLUGIN_ID,
  attach,
  selfCheck,
  inspectDatabase,
  action,
  restoreManifest,
  rebuild,
  revalidate,
  fixMarkKind,
  fixWordBankExamples,
  fixCardKind,
  reclassifyCards,
  enrichCards,
  enrichAll,
  enrichOne,
  enrichDeep,
  enrichStatus,
  enrichStop,
};
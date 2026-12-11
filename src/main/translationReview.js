/**
 * 英语学习插件数据域：卡片、复习与错题（原「中译英练习」）。
 *
 * 数据位置：`<插件目录>/english-learning/data/english-learning.db`。
 * 迁移窗口内（主库仍存在 translation_* 旧表）继续读主库，迁移完成删表后自动切到插件库。
 *
 * 表名保留 translation_ 前缀（历史数据标识），业务 SQL 无需改写。
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { createEmptyCard, fsrs, Rating, State } = require('ts-fsrs');
const database = require('./database.js');
const phraseMigrate = require('./english/phrase/migrate.js');
const { extractBatch } = require('./english/phrase/extract.js');
const { gradeFocusAnswer, gradePhraseWords } = require('./english/phrase/grade.js');
const { normalizeVariant } = require('./english/phrase/variants.js');
const { cleanText } = require('./english/phrase/clean.js');
const phraseAi = require('./english/phrase/ai.js');
const { matchExample } = require('./english/practice/exampleMatch.js');

const PLUGIN_ID = 'english-learning';
const PLUGIN_DB_FILE = 'english-learning.db';

let ctx = { pluginDataStore: null };

function attach({ pluginDataStore } = {}) {
  if (pluginDataStore) ctx.pluginDataStore = pluginDataStore;
}

function pluginDb() {
  if (!ctx.pluginDataStore) return null;
  try {
    return ctx.pluginDataStore.openDatabase(PLUGIN_ID, PLUGIN_DB_FILE);
  } catch (error) {
    console.warn('[EnglishLearning] 打开插件库失败:', error?.message || error);
    return null;
  }
}

function hasLegacyTables(db) {
  try {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'translation_cards'").get());
  } catch {
    return false;
  }
}

/** 主库旧表存在且确实有数据，才算“仍需读主库”；空表不应挡住插件库 */
function hasLegacyData(db) {
  if (!hasLegacyTables(db)) return false;
  try {
    return Number(db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get()?.n) > 0;
  } catch {
    return false;
  }
}

const SCHEDULER = fsrs({ enable_fuzz: false });
const NEW_CARD_LIMIT = 20;
const PASS_SCORE = 0.9;
const PARTIAL_SCORE = 0.65;

const HEADER_ALIASES = {
  no: ['序号', '编号', 'no', 'index'],
  prompt: ['中文翻译', '中文句子', '题面', 'prompt'],
  answer: ['英文例句', '参考译文', '答案', 'answer', 'example'],
  tag: ['中文信息功能', '功能', '考点', '标签', 'tag'],
  trigger: ['中文触发词/常见说法', '中文触发词', '触发词', '常见说法', 'trigger'],
  pattern: ['推荐句型/核心表达', '推荐句型', '核心表达', '句型', 'pattern'],
  alternatives: ['可替换谓语/表达', '可替换谓语', '可替换表达', '替换表达', 'alternatives', 'alternative'],
  pitfall: ['避坑提醒', '提醒', '易错点', '注意', 'pitfall'],
};

const FIELD_LABELS = {
  no: '序号',
  prompt: '中文翻译',
  answer: '英文例句',
  tag: '中文信息功能',
  trigger: '中文触发词/常见说法',
  pattern: '推荐句型/核心表达',
  alternatives: '可替换谓语/表达',
  pitfall: '避坑提醒',
};

function pluginDbPath() {
  if (!ctx.pluginDataStore) return '';
  try {
    return ctx.pluginDataStore.resolve(PLUGIN_ID, PLUGIN_DB_FILE);
  } catch {
    return '';
  }
}

function getDb() {
  let main = null;
  try {
    main = database.getDatabase();
  } catch {
    main = null;
  }
  const plugin = pluginDb();
  // 迁移窗口内主库仍有“有数据”的旧表：继续读旧表；空表直接走插件库
  if (main && hasLegacyData(main)) return main;
  if (plugin) return plugin;
  if (main) return main;
  throw new Error('英语学习插件数据目录不可用，请检查「设置 → 存储与同步」中的插件目录');
}

/** 当前读写的数据源，供页头展示与诊断使用 */
function getReadSource() {
  const pluginPath = pluginDbPath();
  let main = null;
  try {
    main = database.getDatabase();
  } catch {
    main = null;
  }
  if (main && hasLegacyData(main)) {
    return { kind: 'main-legacy', label: '主库（待承接）', pluginDbPath: pluginPath };
  }
  if (ctx.pluginDataStore) {
    return { kind: 'plugin', label: '插件库', pluginDbPath: pluginPath };
  }
  if (main) return { kind: 'main', label: '主库', pluginDbPath: pluginPath };
  return { kind: 'unavailable', label: '不可用', pluginDbPath: pluginPath };
}

function ensureSchema(targetDb = null) {
  const db = targetDb || getDb();
  db.exec(`
    CREATE TABLE IF NOT EXISTS translation_decks (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '英语',
      source_file TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS translation_cards (
      id TEXT PRIMARY KEY,
      deck_id TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '英语',
      source_no INTEGER,
      prompt_zh TEXT NOT NULL,
      answer_en TEXT NOT NULL,
      tag TEXT,
      trigger_zh TEXT,
      pattern_en TEXT,
      alternatives_en TEXT,
      pitfall TEXT,
      state INTEGER NOT NULL DEFAULT 0,
      due_at TEXT NOT NULL,
      stability REAL NOT NULL DEFAULT 0,
      difficulty REAL NOT NULL DEFAULT 0,
      elapsed_days INTEGER NOT NULL DEFAULT 0,
      scheduled_days INTEGER NOT NULL DEFAULT 0,
      reps INTEGER NOT NULL DEFAULT 0,
      lapses INTEGER NOT NULL DEFAULT 0,
      last_review_at TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
      recommendations_json TEXT,
      starred_at TEXT,
      UNIQUE (deck_id, prompt_zh, answer_en)
    );

    CREATE TABLE IF NOT EXISTS translation_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id TEXT NOT NULL,
      rating INTEGER NOT NULL,
      user_answer TEXT,
      correct INTEGER NOT NULL DEFAULT 0,
      score REAL NOT NULL DEFAULT 0,
      duration_ms INTEGER,
      prev_due_at TEXT,
      next_due_at TEXT,
      reviewed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS translation_wrong_book (
      card_id TEXT PRIMARY KEY,
      wrong_count INTEGER NOT NULL DEFAULT 0,
      last_wrong_at TEXT,
      resolved_at TEXT
    );

    CREATE TABLE IF NOT EXISTS category_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      card_id TEXT NOT NULL,
      from_category TEXT,
      to_category TEXT,
      source TEXT,
      changed_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_translation_cards_due ON translation_cards(state, due_at);
    CREATE INDEX IF NOT EXISTS idx_translation_cards_deck ON translation_cards(deck_id);
    CREATE INDEX IF NOT EXISTS idx_translation_cards_tag ON translation_cards(tag);
    CREATE INDEX IF NOT EXISTS idx_translation_reviews_time ON translation_reviews(reviewed_at);
  `);
  ensureV2(db);
  ensureExtraCardColumns(db);
  // v3 → v4（试卷阅读域）：幂等；异常不吞，交给 doctor 呈现
  require('./english/paper/migrate.js').migrateV4(db);
}

/** 旧库补齐本轮新增列：推荐表达中文注释（recommendations_json）与积累本星标（starred_at） */
function ensureExtraCardColumns(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(translation_cards)').all().map((row) => row.name));
  const additions = [
    ['recommendations_json', 'TEXT'],
    ['starred_at', 'TEXT'],
    ['display_en', 'TEXT'],
    // 拓展词：AI 补的同根词 / 易混词，落在同一词库但不进复习队列
    ['is_extension', 'INTEGER NOT NULL DEFAULT 0'],
    ['ext_kind', 'TEXT'],
    ['ext_parent_key', 'TEXT'],
    ['ext_source', 'TEXT'],
  ];
  for (const [name, ddl] of additions) {
    if (!existing.has(name)) db.exec(`ALTER TABLE translation_cards ADD COLUMN ${name} ${ddl}`);
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_ext_parent ON translation_cards(ext_parent_key)');
  db.exec('CREATE INDEX IF NOT EXISTS idx_cards_is_extension ON translation_cards(is_extension)');
}

/**
 * v2 合并迁移（上一期 22 列 + 本期 15 列 + 13 张新表）。
 * 保留本函数名供 doctor / smoke 间接调用；迁移失败直接抛，不吞异常。
 */
function ensureV2(db) {
  return phraseMigrate.migrateV2(db);
}

const CATEGORY_LABELS = { new: '生词', writing: '写作词汇', phrase: '词组' };
const CATEGORY_PRIORITY = ['writing', 'phrase', 'new'];

function parseCategories(value, fallback = 'new') {
  const raw = String(value || '').trim();
  if (!raw) return [fallback];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const list = parsed.map((item) => String(item)).filter((item) => CATEGORY_LABELS[item]);
      return list.length ? list : [fallback];
    }
  } catch { /* 兼容逗号分隔的旧值 */ }
  const list = raw.split(/[,;，；]/).map((item) => item.trim()).filter((item) => CATEGORY_LABELS[item]);
  return list.length ? list : [fallback];
}

function serializeCategories(list, primary) {
  const merged = new Set([primary, ...(Array.isArray(list) ? list : [])].filter((item) => CATEGORY_LABELS[item]));
  return JSON.stringify([...merged]);
}

const WRITING_HINTS = ['写作', '观点', '建议', '总结', '论证', '例如', '总之', '一方面', '对比', '强调', '提出'];

/** 规则层分类：命中写作线索时为写作词汇，否则生词 */
function classifyCard(card = {}) {
  const text = [card.prompt, card.answer, card.tag, card.trigger, card.pattern, card.alternatives]
    .filter(Boolean).join(' ');
  const categories = [];
  let reason = '未命中写作线索，默认归入生词';
  if (WRITING_HINTS.some((word) => text.includes(word))) categories.push('writing');
  if (!categories.length) categories.push('new');
  else reason = `命中${categories.map((item) => CATEGORY_LABELS[item]).join('、')}线索`;
  const primary = CATEGORY_PRIORITY.find((item) => categories.includes(item)) || 'new';
  return { primary, categories, confidence: categories.length > 1 ? 0.72 : 0.6, reason };
}

function setCardCategory({ cardId, primary, categories, source = 'user' } = {}) {
  ensureSchema();
  const db = getDb();
  const id = String(cardId || '').trim();
  if (!id) throw new Error('缺少卡片 id');
  const target = CATEGORY_LABELS[primary] ? primary : '';
  if (!target) throw new Error('分类必须是 new / writing / phrase');
  const row = db.prepare('SELECT id, primary_category, categories FROM translation_cards WHERE id = ?').get(id);
  if (!row) throw new Error('卡片不存在');
  const list = serializeCategories(categories || parseCategories(row.categories, row.primary_category), target);
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare("UPDATE translation_cards SET primary_category = ?, categories = ?, origin = ?, updated_at = ? WHERE id = ?")
      .run(target, list, source, now, id);
    db.prepare('INSERT INTO category_history (card_id, from_category, to_category, source, changed_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, row.primary_category || 'new', target, source, now);
  })();
  return { success: true, cardId: id, primary: target, categories: parseCategories(list, target) };
}

/**
 * 积累本星标：starred 省略时按当前状态取反。
 * 星标写入 starred_at，重开应用后仍保留。
 */
function setCardStar({ cardId, starred } = {}) {
  ensureSchema();
  const db = getDb();
  const id = String(cardId || '').trim();
  if (!id) throw new Error('缺少卡片 id');
  const row = db.prepare('SELECT id, starred_at FROM translation_cards WHERE id = ?').get(id);
  if (!row) throw new Error('卡片不存在');
  const next = starred === undefined ? !row.starred_at : Boolean(starred);
  const now = new Date().toISOString();
  db.prepare('UPDATE translation_cards SET starred_at = ?, updated_at = ? WHERE id = ?')
    .run(next ? now : null, now, id);
  return { success: true, cardId: id, starred: next };
}

/** 规则重算：只处理未被用户改过的卡片，保证人工覆盖不被覆盖 */
function reclassifyCards() {
  ensureSchema();
  const db = getDb();
  const rows = db.prepare(`
    SELECT id, prompt_zh, answer_en, tag, trigger_zh, pattern_en, alternatives_en
    FROM translation_cards WHERE COALESCE(origin, 'import') <> 'user'
  `).all();
  let changed = 0;
  db.transaction(() => {
    const update = db.prepare('UPDATE translation_cards SET primary_category = ?, categories = ?, updated_at = ? WHERE id = ?');
    const now = new Date().toISOString();
    for (const row of rows) {
      const result = classifyCard({
        prompt: row.prompt_zh,
        answer: row.answer_en,
        tag: row.tag,
        trigger: row.trigger_zh,
        pattern: row.pattern_en,
        alternatives: row.alternatives_en,
      });
      update.run(result.primary, serializeCategories(result.categories, result.primary), now, row.id);
      changed += 1;
    }
  })();
  return { success: true, scanned: rows.length, changed };
}

function getCategoryStats() {
  ensureSchema();
  // 拓展词不计入分类统计：它们默认不进学习队列，混进来会让「生词 1903」这类数字虚高
  const rows = getDb().prepare(`
    SELECT primary_category AS category, COUNT(*) AS count FROM translation_cards
    WHERE COALESCE(deleted_at, '') = '' AND COALESCE(is_extension, 0) = 0
    GROUP BY primary_category
  `).all();
  const stats = { new: 0, rare: 0, writing: 0, phrase: 0 };
  for (const row of rows) {
    if (stats[row.category] !== undefined) stats[row.category] = row.count;
  }
  return stats;
}

function aiStatus() {
  let settings = null;
  try {
    settings = database.getAISettings();
  } catch {
    settings = null;
  }
  return phraseAi.aiStatus(settings);
}

/** 对最近一次导入的 needs_review 行做 AI 二次整理，结果写入候选表（不入队） */
async function aiEnrichBatch(batchId) {
  ensureSchema();
  const db = getDb();
  const batch = batchId
    ? db.prepare('SELECT * FROM import_batches WHERE id = ?').get(String(batchId))
    : db.prepare('SELECT * FROM import_batches ORDER BY created_at DESC LIMIT 1').get();
  if (!batch) return { success: false, code: 'E-AI-301', message: '没有可整理的导入批次' };
  const pending = db.prepare("SELECT source_row FROM import_batch_rows WHERE batch_id = ? AND status = 'needs_review'").all(batch.id);
  if (!pending.length) return { success: true, added: 0, scanned: 0, message: '该批次没有待确认行' };
  if (!batch.source_file || !fs.existsSync(batch.source_file)) {
    return { success: false, code: 'E-AI-302', message: '源文件已不存在，无法重新读取原行' };
  }
  const parsed = parseTranslationFile(batch.source_file);
  const byNo = new Map(parsed.cards.map((card) => [String(card.no), card]));
  const rows = pending.map((item) => byNo.get(String(item.source_row))).filter(Boolean);
  if (!rows.length) return { success: true, added: 0, scanned: 0, message: '待确认行在源文件中已匹配不到' };

  const result = await phraseAi.enrichBatch(rows, { settings: database.getAISettings() });
  if (!result.ok) return { success: false, code: result.code, message: result.message, errors: result.errors };

  let added = 0;
  db.transaction(() => {
    const insert = db.prepare(`
      INSERT OR IGNORE INTO card_candidates (
        id, batch_id, deck_id, source_row, focus_en, focus_blocks, accepted_answers, hint_zh,
        context_zh, example_en, pitfall, tag, tag_list, focus_type, status, confidence, reason, marks, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)
    `);
    for (const item of result.items) {
      const source = item.source || {};
      const focusType = item.focus_blocks.length > 1 || /\+|\.\.\./.test(item.focus) ? 'pattern' : 'phrase';
      const changes = insert.run(
        makeId('trcand'), batch.id, null, item.source_row, item.focus, JSON.stringify(item.focus_blocks),
        JSON.stringify(item.accepted), item.hint, cleanText(source.prompt), cleanText(source.answer),
        item.pitfall, cleanText(source.tag), JSON.stringify(source.tag ? [source.tag] : []),
        focusType, item.confidence, item.reason, JSON.stringify(item.marks || []), new Date().toISOString(),
      ).changes;
      if (changes > 0) added += 1;
    }
  })();
  return { success: true, added, scanned: rows.length, errors: (result.errors || []).slice(0, 10), promptVersion: result.promptVersion };
}

function listCandidates({ status = 'pending', limit = 200 } = {}) {
  ensureSchema();
  return getDb().prepare('SELECT * FROM card_candidates WHERE status = ? ORDER BY created_at DESC LIMIT ?')
    .all(status, Math.min(Math.max(Number(limit) || 200, 1), 500))
    .map((row) => ({
      ...row,
      focus_blocks: parseJsonArray(row.focus_blocks),
      accepted_answers: parseJsonArray(row.accepted_answers),
      tag_list: parseJsonArray(row.tag_list),
      marks: parseJsonArray(row.marks),
    }));
}

function confirmCandidates({ ids = [], deckName = 'AI 整理词组' } = {}) {
  ensureSchema();
  const db = getDb();
  const list = Array.isArray(ids) && ids.length
    ? ids
    : db.prepare("SELECT id FROM card_candidates WHERE status = 'pending'").all().map((row) => row.id);
  if (!list.length) return { success: true, inserted: 0 };
  const now = new Date();
  const empty = createEmptyCard(now);
  const deckId = makeId('trdeck');
  let inserted = 0;
  db.transaction(() => {
    db.prepare('INSERT INTO translation_decks (id, name, subject, source_file, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(deckId, String(deckName), '英语', 'ai:enrich', now.toISOString(), now.toISOString());
    const getCandidate = db.prepare('SELECT * FROM card_candidates WHERE id = ?');
    const insert = db.prepare(`
      INSERT OR IGNORE INTO translation_cards (
        id, deck_id, subject, source_no, prompt_zh, answer_en, tag, trigger_zh, pattern_en,
        alternatives_en, pitfall, state, due_at, stability, difficulty, elapsed_days,
        scheduled_days, reps, lapses, last_review_at, created_at, updated_at,
        primary_category, categories, origin
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const update = db.prepare(`
      UPDATE translation_cards SET
        focus_en = ?, focus_blocks = ?, accepted_answers = ?, hint_zh = ?, focus_type = ?,
        card_kind = 'phrase', extraction_status = 'ready', extract_version = 'ai-v1',
        ai_confidence = ?, ai_reason = ?, lemma = ?, sense_key = 'default', headword = ?,
        source_type = 'ai', source_ref = 'ai:enrich', updated_at = ?
      WHERE id = ?
    `);
    const mark = db.prepare("UPDATE card_candidates SET status = 'accepted', reviewed_at = ? WHERE id = ?");
    for (const id of list) {
      const candidate = getCandidate.get(id);
      if (!candidate || candidate.status !== 'pending') continue;
      const cardId = makeId('trcard');
      const accepted = parseJsonArray(candidate.accepted_answers);
      const category = classifyCard({
        prompt: candidate.context_zh,
        answer: candidate.example_en,
        tag: candidate.tag,
        trigger: candidate.hint_zh,
        pattern: candidate.focus_en,
      });
      const result = insert.run(
        cardId, deckId, '英语', candidate.source_row, candidate.context_zh || '', candidate.example_en || '',
        candidate.tag, candidate.hint_zh, candidate.focus_en, accepted.join(' / '), candidate.pitfall,
        empty.state, empty.due.toISOString(), empty.stability, empty.difficulty,
        empty.elapsed_days, empty.scheduled_days, empty.reps, empty.lapses, null,
        now.toISOString(), now.toISOString(),
        category.primary, serializeCategories(category.categories, category.primary), 'ai',
      );
      if (result.changes === 0) continue;
      update.run(
        candidate.focus_en, candidate.focus_blocks, candidate.accepted_answers, candidate.hint_zh,
        candidate.focus_type, candidate.confidence, candidate.reason,
        normalizeVariant(candidate.focus_en).slice(0, 120), candidate.focus_en, now.toISOString(), cardId,
      );
      mark.run(now.toISOString(), id);
      inserted += 1;
    }
  })();
  return { success: true, inserted };
}

/** 重建词库（D3）：先备份，再清空卡片/复习/错词/候选，并写入审计；不提供静默删除 */
function rebuildLibrary({ confirm = false } = {}) {
  if (confirm !== true) {
    return { success: false, code: 'E-CONFIRM-REQUIRED', message: '重建词库需要二次确认' };
  }
  ensureSchema();
  const db = getDb();
  const dbPath = pluginDbPath();
  const now = new Date();
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  let backupRel = '';
  try {
    if (dbPath && fs.existsSync(dbPath)) {
      const dir = ctx.pluginDataStore.resolve(PLUGIN_ID, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      const target = path.join(dir, `rebuild-${stamp}.db`);
      db.pragma('wal_checkpoint(TRUNCATE)');
      fs.copyFileSync(dbPath, target);
      backupRel = `backups/${path.basename(target)}`;
    }
  } catch (error) {
    return { success: false, code: 'E-BACKUP-001', message: `备份失败，已中止重建：${error.message}` };
  }

  const before = {
    decks: db.prepare('SELECT COUNT(*) AS n FROM translation_decks').get().n,
    cards: db.prepare('SELECT COUNT(*) AS n FROM translation_cards').get().n,
    reviews: db.prepare('SELECT COUNT(*) AS n FROM translation_reviews').get().n,
  };
  const deleted = { cards: 0, decks: 0 };
  try {
    db.transaction(() => {
      db.prepare(`
        INSERT OR IGNORE INTO note_orphans (id, card_id, note, source, created_at, claimed_at)
        SELECT 'orphan-' || id, id, note, note_source, ?, NULL
        FROM translation_cards WHERE note IS NOT NULL AND note <> ''
      `).run(now.toISOString());
      db.prepare('DELETE FROM translation_reviews').run();
      db.prepare('DELETE FROM translation_wrong_book').run();
      db.prepare('DELETE FROM card_sessions').run();
      db.prepare('DELETE FROM card_candidates').run();
      deleted.cards = db.prepare('DELETE FROM translation_cards').run().changes;
      deleted.decks = db.prepare('DELETE FROM translation_decks').run().changes;
      db.prepare(`
        INSERT INTO rebuild_runs (
          id, started_at, finished_at, status, backup_rel, cards_before, cards_after,
          decks_before, decks_after, operator, note
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        makeId('trrebuild'), now.toISOString(), new Date().toISOString(), 'done', backupRel,
        before.cards, 0, before.decks, deleted.decks, 'user', 'rebuild-phrase-library',
      );
    })();
  } catch (error) {
    return { success: false, code: 'E-SCHEMA-003', message: `重建失败：${error.message}`, backupRel };
  }
  return { success: true, backupRel, before, deleted };
}

/** 清理旧整句卡（legacy=1）及其复习/错词/卡次记录；词组卡不受影响 */
function purgeLegacyCards({ confirm = false } = {}) {
  if (confirm !== true) {
    return { success: false, code: 'E-CONFIRM-REQUIRED', message: '清理旧卡需要二次确认' };
  }
  ensureSchema();
  const db = getDb();
  const count = db.prepare('SELECT COUNT(*) AS n FROM translation_cards WHERE COALESCE(legacy, 0) = 1').get().n;
  if (!count) return { success: true, removed: 0 };
  db.transaction(() => {
    db.prepare('DELETE FROM translation_reviews WHERE card_id IN (SELECT id FROM translation_cards WHERE COALESCE(legacy, 0) = 1)').run();
    db.prepare('DELETE FROM translation_wrong_book WHERE card_id IN (SELECT id FROM translation_cards WHERE COALESCE(legacy, 0) = 1)').run();
    db.prepare('DELETE FROM card_sessions WHERE card_id IN (SELECT id FROM translation_cards WHERE COALESCE(legacy, 0) = 1)').run();
    db.prepare('DELETE FROM translation_cards WHERE COALESCE(legacy, 0) = 1').run();
  })();
  return { success: true, removed: count };
}

/** 启动初始化插件库：空库先留存副本，再建 v1 四表；重复执行幂等 */
function initPluginData() {
  const db = pluginDb();
  if (!db) return { ok: false, reason: '插件数据目录不可用' };
  let tables = [];
  try {
    tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name);
  } catch (error) {
    return { ok: false, reason: error.message };
  }
  let backupPath = '';
  if (!tables.length) {
    const file = pluginDbPath();
    if (file && fs.existsSync(file)) {
      try {
        const dir = ctx.pluginDataStore.resolve(PLUGIN_ID, 'backups');
        fs.mkdirSync(dir, { recursive: true });
        backupPath = path.join(dir, `empty-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
        fs.copyFileSync(file, backupPath);
      } catch (error) {
        console.warn('[EnglishLearning] 留存空库副本失败:', error?.message || error);
      }
    }
  }
  try {
    ensureSchema(db);
  } catch (error) {
    const code = error?.code || 'E-SCHEMA-003';
    try {
      db.prepare("INSERT OR REPLACE INTO english_meta (key, value) VALUES ('last_doctor_code', ?)").run(code);
    } catch { /* 结构尚未建立时忽略 */ }
    return { ok: false, reason: error?.message || '迁移失败', code, backupPath };
  }
  const tableCount = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get().n;
  return { ok: true, backupPath, tables: tableCount };
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 9)}`;
}

function decodeXml(value) {
  return String(value || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_m, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}

function normalizeHeader(value) {
  return String(value || '')
    .replace(/\s+/g, '')
    .replace(/[／/\\|｜]/g, '/')
    .replace(/[（）()]/g, '')
    .toLowerCase();
}

function matchHeaderColumns(headerCells) {
  const normalizedCells = headerCells.map(normalizeHeader);
  const map = {};
  // 先做全等匹配，避免「中文信息功能」被「中文翻译」的泛化别名抢走。
  normalizedCells.forEach((normalized, index) => {
    if (!normalized) return;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (map[field] !== undefined) continue;
      if (aliases.some((alias) => normalized === normalizeHeader(alias))) {
        map[field] = index;
        break;
      }
    }
  });
  normalizedCells.forEach((normalized, index) => {
    if (!normalized) return;
    if (Object.values(map).includes(index)) return;
    for (const [field, aliases] of Object.entries(HEADER_ALIASES)) {
      if (map[field] !== undefined) continue;
      if (aliases.some((alias) => {
        const key = normalizeHeader(alias);
        return key.length >= 2 && normalized.includes(key);
      })) {
        map[field] = index;
        break;
      }
    }
  });
  return map;
}

function cellTextFromXml(xml) {
  const paragraphs = [];
  const paragraphRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let paragraphMatch;
  while ((paragraphMatch = paragraphRe.exec(xml))) {
    const runs = [];
    const runRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
    let runMatch;
    while ((runMatch = runRe.exec(paragraphMatch[1]))) {
      runs.push(decodeXml(runMatch[1]));
    }
    const text = runs.join('').trim();
    if (text) paragraphs.push(text);
  }
  if (paragraphs.length) return paragraphs.join('\n');
  // 极少数文档没有 w:p（例如手工拼的 docx），退化为直接抓 w:t。
  const fallback = [];
  const runRe = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let match;
  while ((match = runRe.exec(xml))) fallback.push(decodeXml(match[1]));
  return fallback.join('').trim();
}

function parseDocxRows(filePath) {
  const zip = new AdmZip(filePath);
  const entry = zip.getEntry('word/document.xml');
  if (!entry) throw new Error('docx 中缺少 word/document.xml，可能不是有效的 Word 文件');
  const xml = zip.readAsText(entry, 'utf8');
  const tableMatch = xml.match(/<w:tbl\b[^>]*>([\s\S]*?)<\/w:tbl>/);
  if (!tableMatch) throw new Error('docx 中没有找到表格；请把词条整理成 8 列表格，或改用 CSV/TSV 导入');

  const rows = [];
  const rowRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
  let rowMatch;
  while ((rowMatch = rowRe.exec(tableMatch[1]))) {
    const cells = [];
    const cellRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
    let cellMatch;
    while ((cellMatch = cellRe.exec(rowMatch[1]))) {
      cells.push(cellTextFromXml(cellMatch[1]));
    }
    if (cells.some((cell) => cell.trim())) rows.push(cells);
  }
  return rows;
}

function parseDelimited(text) {
  const clean = String(text || '').replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/).find((line) => line.trim()) || '';
  const delimiter = firstLine.includes('\t') ? '\t' : firstLine.includes(';') && !firstLine.includes(',') ? ';' : ',';
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows
    .map((cells) => cells.map((cell) => String(cell).trim()))
    .filter((cells) => cells.some((cell) => cell));
}

function parseDelimitedFile(filePath) {
  return parseDelimited(fs.readFileSync(filePath, 'utf8'));
}

/** 读取 .xlsx 词表：把「单词表」映射成内部 8 列模板行（单词=推荐句型/焦点，释义=触发词，例句=英文例句）。 */
function parseXlsxRows(filePath) {
  const XLSX = require('xlsx');
  const wb = XLSX.readFile(filePath);
  const rows = [['序号', '中文信息功能', '中文触发词/常见说法', '推荐句型/核心表达', '可替换谓语/表达', '英文例句', '中文翻译', '避坑提醒']];
  const push = (cells) => {
    if (!cells.some((cell) => String(cell).trim())) return;
    rows.push(cells);
  };
  const detail = wb.Sheets['词汇详解'];
  if (detail) {
    const data = XLSX.utils.sheet_to_json(detail, { header: 1, defval: '' });
    for (let i = 1; i < data.length; i += 1) {
      const c = data[i] || [];
      const word = String(c[1] || '').trim();
      if (!word) continue;
      const hint = String(c[6] || '').trim();
      const example = String(c[10] || '').trim() || word;
      const zh = String(c[11] || '').trim() || hint;
      const tag = [c[2], c[3]].map((v) => String(v || '').trim()).filter(Boolean).join(' · ');
      push([String(c[0] || ''), tag, hint, word, String(c[7] || '').trim(), example, zh, String(c[8] || '').trim()]);
    }
  }
  const simple = wb.Sheets['一些你需要掌握的简单词'];
  if (simple) {
    const data = XLSX.utils.sheet_to_json(simple, { header: 1, defval: '' });
    for (let i = 1; i < data.length; i += 1) {
      const c = data[i] || [];
      const word = String(c[0] || '').trim();
      if (!word) continue;
      const hint = String(c[2] || '').trim();
      push([String(i), String(c[1] || '').trim(), hint, word, '', word, hint, '']);
    }
  }
  return rows;
}

function buildCardsFromRows(rows, fileName) {
  if (!rows.length) throw new Error('文件里没有可导入的行');
  const headerMap = matchHeaderColumns(rows[0]);
  const hasHeader = headerMap.prompt !== undefined && headerMap.answer !== undefined;
  const columns = hasHeader ? headerMap : {
    no: 0, tag: 1, trigger: 2, pattern: 3, alternatives: 4, answer: 5, prompt: 6, pitfall: 7,
  };
  if (columns.prompt === undefined || columns.answer === undefined) {
    throw new Error(`无法识别表头。至少需要「${FIELD_LABELS.prompt}」和「${FIELD_LABELS.answer}」两列，或按 8 列固定顺序导入（见导入说明）。`);
  }

  const cards = [];
  const errors = [];
  const startIndex = hasHeader ? 1 : 0;
  for (let i = startIndex; i < rows.length; i += 1) {
    const cells = rows[i];
    const prompt = String(cells[columns.prompt] || '').trim();
    const answer = String(cells[columns.answer] || '').trim();
    const rowNo = i + 1;
    if (!prompt && !answer) continue;
    if (!prompt || !answer) {
      errors.push({ row: rowNo, message: `缺少${!prompt ? '中文题面' : '英文答案'}` });
      continue;
    }
    if (prompt.length > 300 || answer.length > 600) {
      errors.push({ row: rowNo, message: '内容过长，疑似不是单条词条' });
      continue;
    }
    cards.push({
      no: Number.parseInt(String(cells[columns.no] || '').trim(), 10) || null,
      prompt,
      answer,
      tag: String(cells[columns.tag] || '').trim(),
      trigger: String(cells[columns.trigger] || '').trim(),
      pattern: String(cells[columns.pattern] || '').trim(),
      alternatives: String(cells[columns.alternatives] || '').trim(),
      pitfall: String(cells[columns.pitfall] || '').trim(),
      sourceRow: rowNo,
    });
  }
  if (!cards.length) {
    throw new Error(`没有解析到有效词条${errors.length ? `；首个问题：第 ${errors[0].row} 行${errors[0].message}` : ''}`);
  }
  return { cards, errors, headerMap: hasHeader ? headerMap : null, fileName };
}

function parseTranslationFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  let rows;
  if (ext === '.docx') rows = parseDocxRows(filePath);
  else if (ext === '.xlsx') rows = parseXlsxRows(filePath);
  else if (['.csv', '.tsv', '.txt'].includes(ext)) rows = parseDelimitedFile(filePath);
  else throw new Error('仅支持 .docx / .xlsx / .csv / .tsv / .txt');
  return buildCardsFromRows(rows, path.basename(filePath, ext));
}

function itemBlocks(item) {
  try {
    const parsed = JSON.parse(item.focus_blocks || '[]');
    return Array.isArray(parsed) ? parsed.map((block) => String(block)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function phraseText(blocks) {
  return blocks.join(' ').replace(/\s+/g, ' ').trim();
}

function phraseWordCount(blocks) {
  return phraseText(blocks).split(' ').filter(Boolean).length;
}

function isBlockPrefix(shortBlocks, longBlocks) {
  const shortText = phraseText(shortBlocks);
  const longText = phraseText(longBlocks);
  if (!shortText || !longText) return false;
  // 至少 3 个词才作为主词条，避免 “recent years” 这类过短片段吞掉完整句型
  if (phraseWordCount(shortBlocks) < 3) return false;
  if (phraseWordCount(longBlocks) <= phraseWordCount(shortBlocks)) return false;
  return longText.startsWith(`${shortText} `);
}

/**
 * 词库归并：短词块是长词块的前缀时，把长表达并入短词条，作为「推荐表达」。
 * 例：Recent years have witnessed + 名词 / Recent years have witnessed significant progress in
 * 后者是前者的具体用法，只保留前者一张卡，后者写入 alternatives_en。
 * 只处理同一批 ready 行；有更长的前缀时优先并入最长的那条。
 */
function mergeSubsumedItems(items = []) {
  const entries = items
    .filter((item) => item.extraction_status === 'ready')
    .map((item) => ({ item, blocks: itemBlocks(item), merged: false }));
  const sorted = [...entries].sort((a, b) => phraseWordCount(b.blocks) - phraseWordCount(a.blocks)
    || (Number(a.item.source_row) || 0) - (Number(b.item.source_row) || 0));

  for (const entry of sorted) {
    const candidates = entries
      .filter((other) => other !== entry && isBlockPrefix(other.blocks, entry.blocks))
      .sort((a, b) => phraseWordCount(b.blocks) - phraseWordCount(a.blocks)
        || (Number(a.item.source_row) || 0) - (Number(b.item.source_row) || 0));
    const parent = candidates[0];
    if (!parent) continue;

    const bucket = Array.isArray(parent.item.__recommended) ? parent.item.__recommended : [];
    const seen = new Set([parent.item.focus_en, ...bucket.map((rec) => rec.en)].map((text) => normalizeVariant(text)));
    const childItems = [
      {
        en: entry.item.focus_en,
        zh: entry.item.hint_zh || entry.item.trigger_zh || entry.item.context_zh || '',
      },
      ...(entry.item.__recommended || []),
    ];
    for (const rec of childItems) {
      const key = normalizeVariant(rec.en);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      bucket.push({ en: rec.en, zh: rec.zh || '' });
    }
    parent.item.__recommended = bucket;
    entry.merged = true;
  }

  const mergedItems = new Set(entries.filter((entry) => entry.merged).map((entry) => entry.item));
  return {
    items: items.filter((item) => !mergedItems.has(item)),
    merged: mergedItems.size,
  };
}

function importFile(filePath, options = {}) {
  ensureSchema();
  if (!filePath || !fs.existsSync(filePath)) throw new Error('文件不存在');
  const parsed = parseTranslationFile(filePath);
  const extracted = extractBatch(parsed.cards.map((card) => ({
    no: card.no,
    tag: card.tag,
    trigger: card.trigger,
    pattern: card.pattern,
    alternatives: card.alternatives,
    answer: card.answer,
    prompt: card.prompt,
    pitfall: card.pitfall,
  })));
  const mergedResult = mergeSubsumedItems(extracted.items);
  const mergedItems = mergedResult.items;
  const subject = String(options.subject || '英语').trim() || '英语';
  const deckName = String(options.deckName || parsed.fileName || '词组考点').trim() || '词组考点';
  const db = getDb();
  const now = new Date();
  const empty = createEmptyCard(now);
  const existing = db.prepare(`
    SELECT id FROM translation_decks WHERE name = ? AND subject = ? ORDER BY created_at DESC LIMIT 1
  `).get(deckName, subject);
  const deckId = existing?.id || makeId('trdeck');
  let inserted = 0;
  let skipped = 0;

  const readyItems = mergedItems.filter((item) => item.extraction_status === 'ready');
  const needsReview = mergedItems.filter((item) => item.extraction_status === 'needs_review');
  const rejected = mergedItems.filter((item) => item.extraction_status === 'rejected');
  const batchId = makeId('trbatch');

  db.transaction(() => {
    if (!existing) {
      db.prepare(`
        INSERT INTO translation_decks (id, name, subject, source_file, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(deckId, deckName, subject, filePath, now.toISOString(), now.toISOString());
    }

    const insertCard = db.prepare(`
      INSERT OR IGNORE INTO translation_cards (
        id, deck_id, subject, source_no, prompt_zh, answer_en, tag, trigger_zh, pattern_en,
        alternatives_en, pitfall, state, due_at, stability, difficulty, elapsed_days,
        scheduled_days, reps, lapses, last_review_at, created_at, updated_at,
        primary_category, categories, origin, recommendations_json
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateFocus = db.prepare(`
      UPDATE OR IGNORE translation_cards SET
        focus_en = ?, focus_blocks = ?, accepted_answers = ?, hint_zh = ?, hint_note = ?,
        tag_list = ?, focus_type = ?, card_kind = 'phrase', extraction_status = 'ready',
        extract_version = ?, ai_confidence = ?, lemma = ?, sense_key = 'default',
        headword = ?, source_type = 'import', source_ref = ?, updated_at = ?
      WHERE id = ?
    `);

    for (const item of readyItems) {
      const id = makeId('trcard');
      const category = classifyCard({
        prompt: item.context_zh,
        answer: item.example_en,
        tag: item.tag,
        trigger: item.hint_zh,
        pattern: item.focus_en,
      });
      const recommended = (Array.isArray(item.__recommended) ? item.__recommended : [])
        .filter((rec) => rec && rec.en);
      const alternatives = (() => {
        let accepted = [];
        try { accepted = JSON.parse(item.accepted_answers) || []; } catch { accepted = []; }
        return [...accepted, ...recommended.map((rec) => rec.en)].join(' / ');
      })();
      const result = insertCard.run(
        id, deckId, subject, item.source_row, item.context_zh, item.example_en, item.tag,
        item.hint_zh, item.focus_en, alternatives, item.pitfall,
        empty.state, empty.due.toISOString(), empty.stability, empty.difficulty,
        empty.elapsed_days, empty.scheduled_days, empty.reps, empty.lapses, null,
        now.toISOString(), now.toISOString(),
        category.primary, serializeCategories(category.categories, category.primary), 'import',
        recommended.length ? JSON.stringify(recommended) : null,
      );
      if (result.changes === 0) {
        skipped += 1;
        continue;
      }
      const focus = String(item.focus_en || '');
      const lemma = normalizeVariant(focus).slice(0, 120) || normalizeVariant(item.example_en).slice(0, 120);
      const updated = updateFocus.run(
        focus, item.focus_blocks, item.accepted_answers, item.hint_zh, item.hint_note,
        item.tag_list, item.focus_type, item.extract_version, item.confidence,
        lemma, focus, filePath, now.toISOString(), id,
      );
      if (updated.changes === 0) {
        db.prepare('DELETE FROM translation_cards WHERE id = ?').run(id);
        skipped += 1;
      } else {
        inserted += 1;
      }
    }

    db.prepare(`
      INSERT INTO import_batches (id, source_file, deck_name, total_rows, ready_rows, review_rows, rejected_rows, extract_version, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(batchId, filePath, deckName, parsed.cards.length, readyItems.length, needsReview.length, rejected.length, 'extract-v1', now.toISOString());
    const insertRow = db.prepare('INSERT INTO import_batch_rows (batch_id, source_row, status, reason_code, detail) VALUES (?, ?, ?, ?, ?)');
    for (const item of [...needsReview, ...rejected]) {
      insertRow.run(batchId, item.source_row, item.extraction_status, item.reason_code, item.marks);
    }

    db.prepare('UPDATE translation_decks SET updated_at = ? WHERE id = ?').run(now.toISOString(), deckId);
  })();

  try { backfillDisplayForms({ deckId }); } catch { /* 展示形回填失败不阻断导入 */ }

  return {
    success: true,
    deck: { id: deckId, name: deckName, subject },
    batchId,
    parsed: parsed.cards.length,
    ready: readyItems.length,
    inserted,
    skipped,
    merged: mergedResult.merged,
    needsReview: needsReview.length,
    rejected: rejected.length,
    reviewItems: needsReview.slice(0, 20),
    errors: parsed.errors.slice(0, 20),
    errorCount: parsed.errors.length,
    filePath,
  };
}

/**
 * 真题卷标记入词库：按「中文释义」建一张 ready 新卡，直接进入 FSRS 复习队列。
 * prompt_zh 用中文释义、answer_en 用标记所在例句，小测时会挖空 focus_blocks 里的词。
 */
function addCardFromPaper({
  deckName = '真题卷', focusEn, hintZh, exampleEn, sentenceZh = '', category = 'new',
  note = '', tag = '真题卷', sourceRef = '', origin = 'paper', sourceType = 'paper',
} = {}) {
  ensureSchema();
  const db = getDb();
  const focus = cleanText(focusEn);
  if (!focus) throw new Error('缺少要加入词库的单词或短语');
  const meaning = cleanText(hintZh);
  if (!meaning) throw new Error('请先填写中文释义再加入词库');
  const example = cleanText(exampleEn) || focus;
  const promptZh = meaning;
  const cat = CATEGORY_LABELS[category] ? category : 'new';
  const cardOrigin = ['paper', 'user', 'import', 'writing'].includes(origin) ? origin : 'paper';
  const cardSourceType = ['paper', 'writing'].includes(sourceType) ? sourceType : 'paper';
  const name = String(deckName || '真题卷').trim() || '真题卷';
  const subject = '英语';
  const now = new Date();
  const nowIso = now.toISOString();
  const empty = createEmptyCard(now);
  const existingDeck = db.prepare(`
    SELECT id FROM translation_decks WHERE name = ? AND subject = ? ORDER BY created_at DESC LIMIT 1
  `).get(name, subject);
  const deckId = existingDeck?.id || makeId('trdeck');
  const words = focus.split(/\s+/).filter(Boolean);
  const focusType = words.length > 1 ? 'phrase' : 'word';
  const cardId = makeId('trcard');
  const values = {
    id: cardId,
    deck_id: deckId,
    subject,
    source_no: null,
    prompt_zh: promptZh,
    answer_en: example,
    tag: tag || '真题卷',
    trigger_zh: null,
    pattern_en: focus,
    alternatives_en: null,
    pitfall: String(note || '').trim() || null,
    state: empty.state,
    due_at: empty.due.toISOString(),
    stability: empty.stability,
    difficulty: empty.difficulty,
    elapsed_days: empty.elapsed_days,
    scheduled_days: empty.scheduled_days,
    reps: empty.reps,
    lapses: empty.lapses,
    last_review_at: null,
    created_at: nowIso,
    updated_at: nowIso,
    primary_category: cat,
    categories: serializeCategories([cat], cat),
    origin: cardOrigin,
    recommendations_json: null,
    starred_at: null,
    focus_en: focus,
    focus_blocks: JSON.stringify([focus]),
    accepted_answers: '[]',
    hint_zh: meaning,
    hint_note: cleanText(sentenceZh) || String(note || '').trim() || null,
    tag_list: JSON.stringify([tag || '真题卷'].filter(Boolean)),
    focus_type: focusType,
    card_kind: 'phrase',
    legacy: 0,
    extraction_status: 'ready',
    extract_version: 'paper-v1',
    ai_confidence: 1,
    ai_reason: 'paper-mark',
    lemma: normalizeVariant(focus).slice(0, 120) || focus,
    sense_key: 'default',
    headword: focus,
    source_type: cardSourceType,
    source_ref: String(sourceRef || '').slice(0, 300) || null,
  };
  const columns = Object.keys(values);
  const insertCard = db.prepare(`
    INSERT OR IGNORE INTO translation_cards (${columns.join(', ')})
    VALUES (${columns.map(() => '?').join(', ')})
  `);
  const changes = db.transaction(() => {
    if (!existingDeck) {
      db.prepare(`
        INSERT INTO translation_decks (id, name, subject, source_file, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(deckId, name, subject, sourceRef || null, nowIso, nowIso);
    }
    return insertCard.run(...columns.map((column) => values[column])).changes;
  })();
  if (!changes) {
    const row = db.prepare(`
      SELECT id FROM translation_cards WHERE deck_id = ? AND prompt_zh = ? AND answer_en = ?
    `).get(deckId, promptZh, example);
    return { success: true, cardId: row?.id || '', duplicate: true, deck: { id: deckId, name, subject } };
  }
  return { success: true, cardId, duplicate: false, deck: { id: deckId, name, subject } };
}

/**
 * 编辑词库卡片：单词/lemma 只读；允许改释义、例句、来源、分类、避坑。
 * 不改 due_at/复习状态；例句改动同步主例句，冲突时只改卡片快照。
 */
function updateCard({ cardId, hintZh, exampleZh, exampleEn, sourceRef, category, note } = {}) {
  ensureSchema();
  const db = getDb();
  const row = db.prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE id = ? AND COALESCE(deleted_at, '') = ''
  `).get(String(cardId || ''));
  if (!row) return { ok: false, code: 'E-REV-404', message: '卡片不存在' };

  const meaning = cleanText(hintZh) || row.hint_zh || row.prompt_zh || '';
  if (!meaning) return { ok: false, code: 'E-REV-101', message: '释义不能为空' };
  const example = cleanText(exampleEn) || row.answer_en || '';
  // prompt_zh 是「例句译文」，和 hint_zh 的「释义」是两回事：
  // 以前这里把 meaning 同时写进两列，编辑一次卡片例句中文就被释义覆盖了
  const sentenceZh = exampleZh === undefined
    ? String(row.prompt_zh || '')
    : cleanText(exampleZh);
  const cat = CATEGORY_LABELS[category] ? category : row.primary_category;
  const source = sourceRef === undefined
    ? row.source_ref
    : (String(sourceRef || '').slice(0, 300) || null);
  const now = new Date().toISOString();

  db.transaction(() => {
    db.prepare(`
      UPDATE translation_cards SET prompt_zh = ?, hint_zh = ?, answer_en = ?, pitfall = ?,
        primary_category = ?, categories = ?, source_ref = ?, updated_at = ? WHERE id = ?
    `).run(
      sentenceZh, meaning, example,
      note === undefined ? row.pitfall : (String(note || '').trim() || null),
      cat, serializeCategories([cat], cat), source, now, row.id,
    );

    const textChanged = Boolean(example) && example !== row.answer_en;
    const zhChanged = exampleZh !== undefined && sentenceZh !== String(row.prompt_zh || '');
    if (textChanged || zhChanged) {
      const primary = db.prepare(`
        SELECT * FROM paper_examples WHERE card_id = ? AND is_primary = 1 AND is_deleted = 0 LIMIT 1
      `).get(row.id);
      if (primary) {
        try {
          const nextTranslation = exampleZh === undefined
            ? String(primary.translation || '')
            : sentenceZh;
          if (textChanged) {
            const { textHash } = require('./english/paper/normalize.js');
            const hash = textHash(example);
            const conflict = db.prepare(`
              SELECT id FROM paper_examples WHERE focus_key = ? AND text_hash = ? AND id <> ? AND is_deleted = 0
            `).get(primary.focus_key, hash, primary.id);
            if (!conflict) {
              db.prepare('UPDATE paper_examples SET text = ?, text_hash = ?, translation = ?, updated_at = ? WHERE id = ?')
                .run(example.slice(0, 600), hash, nextTranslation, now, primary.id);
            }
          } else {
            db.prepare('UPDATE paper_examples SET translation = ?, updated_at = ? WHERE id = ?')
              .run(nextTranslation, now, primary.id);
          }
        } catch { /* 例句同步失败不阻断卡片编辑 */ }
      }
    }
  })();

  const updated = db.prepare(`SELECT ${CARD_COLUMNS} FROM translation_cards WHERE id = ?`).get(row.id);
  return { ok: true, card: decorateCards([updated])[0] };
}

function listDecks() {
  ensureSchema();
  const now = new Date().toISOString();
  return getDb().prepare(`
    SELECT d.*,
      (SELECT COUNT(*) FROM translation_cards c WHERE c.deck_id = d.id) AS card_count,
      (SELECT COUNT(*) FROM translation_cards c WHERE c.deck_id = d.id AND c.state = 0 AND COALESCE(c.is_extension, 0) = 0) AS new_count,
      (SELECT COUNT(*) FROM translation_cards c WHERE c.deck_id = d.id AND c.state <> 0 AND c.due_at <= ? AND COALESCE(c.is_extension, 0) = 0) AS due_count,
      (SELECT COUNT(*) FROM translation_cards c WHERE c.deck_id = d.id AND COALESCE(c.is_extension, 0) = 1) AS ext_count
    FROM translation_decks d
    ORDER BY d.created_at DESC
  `).all(now);
}

function listTags() {
  ensureSchema();
  return getDb().prepare(`
    SELECT tag, COUNT(*) AS count
    FROM translation_cards
    WHERE tag IS NOT NULL AND tag <> ''
    GROUP BY tag
    ORDER BY count DESC, tag ASC
  `).all();
}

const CARD_COLUMNS = `id, deck_id, subject, source_no, prompt_zh, answer_en, tag, trigger_zh,
  pattern_en, alternatives_en, pitfall, state, due_at, stability, difficulty, elapsed_days,
  scheduled_days, reps, lapses, last_review_at, created_at, updated_at,
  primary_category, categories, origin,
  focus_en, focus_blocks, accepted_answers, hint_zh, hint_note, focus_type, card_kind,
  extraction_status, legacy, extract_version, recommendations_json, starred_at, source_ref, display_en, pron,
  is_extension, ext_kind, ext_parent_key`;

/**
 * 生成展示形：只采纳该词在例句中「非句首」出现时的真实大小写；
 * 若仅在句首出现（语法性大写），不采纳，返回空（展示回退 focus 原样），避免把普通词误大写。
 */
const PROPER_NOUN_HINT = /(?:美国|英国|中国|法国|德国|日本|韩国|俄(?:国|罗斯)|意大利|西班牙|葡萄牙|荷兰|瑞典|瑞士|希腊|罗马|埃及|印度|巴西|墨西哥|加拿大|澳大利亚|欧洲|亚洲|非洲|美洲|北美洲|南美洲|大洋洲|南极洲|英语|法语|德语|日语|汉语|阿拉伯语|西班牙语|星期[一二三四五六日天]|周[一二三四五六日天]|一月|二月|三月|四月|五月|六月|七月|八月|九月|十月|十一月|十二月|圣诞节|感恩节|复活节|元旦|春节|中秋节|端午节|民族|人种)/;

function capitalizeFirst(text) {
  return String(text || '').replace(/^([a-z])/, (match) => match.toUpperCase());
}

/**
 * 展示形默认回退原词（返回空）：不再自动按例句推断大小写。
 * 原因：例句大小写常被语境污染（Michigan Avenue 里的 Avenue、句首/标题里的 Landlady），
 * 自动推断会把普通词误判成专有名词。专有名词请在源数据或卡片里写正确大小写。
 */
function deriveDisplayForm() {
  return '';
}

/** 幂等回填展示形：只处理 display_en 为空的卡（可限定词库）。 */
function backfillDisplayForms({ deckId = '' } = {}) {
  ensureSchema();
  const db = getDb();
  const rows = deckId
    ? db.prepare("SELECT id, focus_en, answer_en, hint_zh FROM translation_cards WHERE deck_id = ? AND COALESCE(display_en, '') = '' AND COALESCE(deleted_at, '') = ''").all(deckId)
    : db.prepare("SELECT id, focus_en, answer_en, hint_zh FROM translation_cards WHERE COALESCE(display_en, '') = '' AND COALESCE(deleted_at, '') = ''").all();
  const now = new Date().toISOString();
  const stmt = db.prepare('UPDATE translation_cards SET display_en = ?, updated_at = ? WHERE id = ?');
  let updated = 0;
  db.transaction(() => {
    for (const row of rows) {
      const display = deriveDisplayForm(row.focus_en, row.answer_en, row.hint_zh);
      if (display && display !== String(row.focus_en || '').trim()) { stmt.run(display, now, row.id); updated += 1; }
    }
  })();
  return { scanned: rows.length, updated };
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseRecommendations(value) {
  return parseJsonArray(value)
    .map((item) => (typeof item === 'string'
      ? { en: item.trim(), zh: '' }
      : { en: String(item?.en || '').trim(), zh: String(item?.zh || '').trim() }))
    .filter((item) => item.en);
}

function decorateCard(row) {
  if (!row) return row;
  const primaryText = row.example_primary_text || '';
  return {
    ...row,
    hint_zh: cleanText(row.hint_zh),
    prompt_zh: cleanText(row.prompt_zh),
    focus_en: cleanText(row.focus_en),
    answer_en: cleanText(row.answer_en),
    tag: cleanText(row.tag),
    example_en: cleanText(primaryText || row.answer_en || ''),
    example_source: row.example_primary_source || '',
    example_source_status: row.example_primary_status || '',
    example_source_id: row.example_primary_id || '',
    example_paper_id: row.example_primary_paper_id || '',
    example_paragraph_id: row.example_primary_paragraph_id || '',
    categories: parseCategories(row.categories, row.primary_category),
    focus_blocks: parseJsonArray(row.focus_blocks),
    accepted_answers: parseJsonArray(row.accepted_answers),
    recommendations: parseRecommendations(row.recommendations_json),
    starred: Boolean(row.starred_at),
    isExtension: Boolean(Number(row.is_extension) || 0),
    extKind: row.ext_kind || '',
    extParentKey: row.ext_parent_key || '',
    example_match: matchExample({
      focusEn: row.focus_en || '',
      focusBlocks: parseJsonArray(row.focus_blocks),
      exampleEn: row.answer_en || '',
    }),
  };
}

function decorateCards(rows) {
  if (!Array.isArray(rows) || !rows.length) return [];
  try {
    const examples = require('./english/paper/examples.js');
    examples.attach({ getDb });
    return examples.attachToCards(rows).map(decorateCard);
  } catch {
    return rows.map(decorateCard);
  }
}

function buildCardFilter(filters = {}) {
  const clauses = [];
  const params = [];
  if (filters.deckId) { clauses.push('deck_id = ?'); params.push(filters.deckId); }
  if (filters.tag) { clauses.push('tag = ?'); params.push(filters.tag); }
  if (filters.category) { clauses.push('primary_category = ?'); params.push(filters.category); }
  if (filters.subject) { clauses.push('subject = ?'); params.push(filters.subject); }
  if (filters.keyword) {
    clauses.push('(focus_en LIKE ? OR hint_zh LIKE ? OR prompt_zh LIKE ? OR tag LIKE ?)');
    const like = `%${String(filters.keyword).trim()}%`;
    params.push(like, like, like, like);
  }
  if (filters.wrongOnly) clauses.push('id IN (SELECT card_id FROM translation_wrong_book WHERE resolved_at IS NULL)');
  if (filters.starred) clauses.push('starred_at IS NOT NULL');
  // 拓展词筛选：'only' 只看 AI 补的同根/易混词，'exclude' 只看正式卡
  if (filters.extensions === 'only') clauses.push('COALESCE(is_extension, 0) = 1');
  else if (filters.extensions === 'exclude') clauses.push('COALESCE(is_extension, 0) = 0');
  clauses.push("COALESCE(deleted_at, '') = ''");
  return { where: `WHERE ${clauses.join(' AND ')}`, params };
}

function listCards(filters = {}) {
  ensureSchema();
  const { where, params } = buildCardFilter(filters);
  const limit = Math.min(Math.max(Number(filters.limit) || 500, 1), 20000);
  const offset = Math.max(0, Number(filters.offset) || 0);
  const rows = getDb().prepare(`SELECT ${CARD_COLUMNS} FROM translation_cards ${where} ORDER BY deck_id, source_no, created_at LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  return decorateCards(rows);
}

/** 词库列表分页用：返回一页卡片与满足条件的总数 */
function listCardsPage(filters = {}) {
  ensureSchema();
  const { where, params } = buildCardFilter(filters);
  const limit = Math.min(Math.max(Number(filters.limit) || 200, 1), 2000);
  const offset = Math.max(0, Number(filters.offset) || 0);
  const rows = getDb().prepare(`SELECT ${CARD_COLUMNS} FROM translation_cards ${where} ORDER BY deck_id, source_no, created_at LIMIT ? OFFSET ?`)
    .all(...params, limit, offset);
  const total = getDb().prepare(`SELECT COUNT(*) AS n FROM translation_cards ${where}`).get(...params).n;
  return { cards: decorateCards(rows), total, offset, limit };
}

function getQueue(options = {}) {
  ensureSchema();
  const db = getDb();
  const now = new Date().toISOString();
  const newLimit = Math.min(Math.max(Number(options.newLimit) || NEW_CARD_LIMIT, 0), 200);
  const due = db.prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE state <> 0 AND due_at <= ? AND COALESCE(legacy, 0) = 0 AND COALESCE(deleted_at, '') = ''
      AND COALESCE(is_extension, 0) = 0
    ORDER BY due_at ASC, source_no ASC
    LIMIT 200
  `).all(now);
  const fresh = db.prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE state = 0 AND COALESCE(legacy, 0) = 0 AND COALESCE(deleted_at, '') = ''
      AND COALESCE(is_extension, 0) = 0
    ORDER BY deck_id ASC, source_no ASC, created_at ASC
    LIMIT ?
  `).all(newLimit);
  const merged = [
    ...due.map((card) => ({ ...card, queueKind: 'due' })),
    ...fresh.map((card) => ({ ...card, queueKind: 'new' })),
  ];
  return {
    cards: decorateCards(merged),
    counts: {
      due: db.prepare("SELECT COUNT(*) AS n FROM translation_cards WHERE state <> 0 AND due_at <= ? AND COALESCE(deleted_at, '') = '' AND COALESCE(is_extension, 0) = 0").get(now).n,
      new: db.prepare("SELECT COUNT(*) AS n FROM translation_cards WHERE state = 0 AND COALESCE(deleted_at, '') = '' AND COALESCE(is_extension, 0) = 0").get().n,
      newLimit,
    },
  };
}

function practiceCardView(row) {
  const focusBlocks = parseJsonArray(row.focus_blocks);
  return {
    id: row.id,
    deckId: row.deck_id,
    subject: row.subject,
    focusEn: row.focus_en || '',
    focusBlocks,
    displayEn: row.display_en || '',
    hintZh: row.hint_zh || row.prompt_zh || '',
    definitionZh: cleanText(row.hint_zh) || cleanText(row.prompt_zh) || '',
    promptZh: row.prompt_zh || '',
    exampleEn: row.example_primary_text || row.answer_en || '',
    exampleZh: row.prompt_zh || '',
    pron: row.pron || '',
    tag: row.tag || '',
    triggerZh: row.trigger_zh || '',
    patternEn: row.pattern_en || '',
    pitfall: row.pitfall || '',
    category: row.primary_category || 'new',
    state: Number(row.state) || 0,
    starred: Boolean(row.starred_at),
    recommendations: parseRecommendations(row.recommendations_json),
    acceptedAnswers: parseJsonArray(row.accepted_answers),
    isExtension: Boolean(Number(row.is_extension) || 0),
    extKind: row.ext_kind || '',
    extParentKey: row.ext_parent_key || '',
    exampleSource: row.example_primary_source || '',
    exampleSourceStatus: row.example_primary_status || '',
    examplePaperId: row.example_primary_paper_id || '',
    exampleParagraphId: row.example_primary_paragraph_id || '',
    legacy: Number(row.legacy) || 0,
    exampleMatch: matchExample({
      focusEn: row.focus_en || '',
      focusBlocks,
      exampleEn: row.example_primary_text || row.answer_en || '',
    }),
  };
}

function getPracticeCard(cardId) {
  ensureSchema();
  const id = String(cardId || '');
  if (!id) return null;
  const row = getDb().prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE id = ? AND COALESCE(legacy, 0) = 0 AND deleted_at IS NULL
  `).get(id);
  if (!row || !row.focus_en) return null;
  try {
    const examples = require('./english/paper/examples.js');
    examples.attach({ getDb });
    return practiceCardView(examples.attachToCards([row])[0]);
  } catch {
    return practiceCardView(row);
  }
}

function listPracticeCards({ deckId = '' } = {}) {
  ensureSchema();
  const clauses = [
    'COALESCE(legacy, 0) = 0', 'deleted_at IS NULL', 'COALESCE(is_extension, 0) = 0',
    'focus_en IS NOT NULL', "focus_en <> ''", "extraction_status = 'ready'",
  ];
  const params = [];
  if (deckId) { clauses.push('deck_id = ?'); params.push(deckId); }
  const rows = getDb().prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE ${clauses.join(' AND ')}
    ORDER BY COALESCE(last_review_at, created_at) ASC LIMIT 60
  `).all(...params);
  return rows.map(practiceCardView);
}

function listQuizPool({ cardId = '', deckId = '', limit = 300 } = {}) {
  ensureSchema();
  const rows = getDb().prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE id <> ? AND COALESCE(legacy, 0) = 0 AND deleted_at IS NULL
      AND focus_en IS NOT NULL AND focus_en <> '' AND extraction_status = 'ready'
      AND COALESCE(is_extension, 0) = 0
    ORDER BY CASE WHEN deck_id = ? THEN 0 ELSE 1 END, id
    LIMIT ?
  `).all(String(cardId || ''), String(deckId || ''), Math.min(Math.max(Number(limit) || 300, 1), 500));
  return rows.map(practiceCardView);
}

function countOpenCardSessions() {
  ensureSchema();
  return getDb().prepare(`
    SELECT COUNT(*) AS n FROM card_sessions
    WHERE COALESCE(session_completed, 0) = 0 AND closed_at IS NULL
  `).get().n;
}

function abandonSession({ cardId, reason = 'user' } = {}) {
  ensureSchema();
  const id = String(cardId || '');
  if (!id) return { changed: 0 };
  const result = getDb().prepare(`
    UPDATE card_sessions SET closed_at = ?, abandon_reason = ?, closed_stage = stage
    WHERE card_id = ? AND COALESCE(session_completed, 0) = 0 AND closed_at IS NULL
  `).run(new Date().toISOString(), String(reason), id);
  return { changed: result.changes };
}

function getStats() {
  ensureSchema();
  const db = getDb();
  const now = new Date().toISOString();
  const cards = db.prepare(`
    SELECT COUNT(*) AS total,
      SUM(CASE WHEN state = 0 THEN 1 ELSE 0 END) AS new_count,
      SUM(CASE WHEN state <> 0 AND due_at <= ? THEN 1 ELSE 0 END) AS due_count,
      SUM(CASE WHEN state <> 0 THEN 1 ELSE 0 END) AS learned_count
    FROM translation_cards
  `).get(now);
  const today = db.prepare(`
    SELECT COUNT(*) AS reviewed,
      SUM(CASE WHEN correct = 1 THEN 1 ELSE 0 END) AS correct
    FROM translation_reviews
    WHERE date(reviewed_at, 'localtime') = date('now', 'localtime')
  `).get();
  // 与错词本列表同口径：卡片已删除的记录不算，避免侧栏数字比列表多
  const wrong = db.prepare(`
    SELECT COUNT(*) AS n FROM translation_wrong_book w
    JOIN translation_cards c ON c.id = w.card_id
    WHERE w.resolved_at IS NULL AND COALESCE(c.deleted_at, '') = ''
  `).get().n;
  const starred = db.prepare('SELECT COUNT(*) AS n FROM translation_cards WHERE starred_at IS NOT NULL').get().n;
  const sessions = db.prepare(`
    SELECT COUNT(*) AS n FROM card_sessions
    WHERE session_completed = 1 AND date(closed_at, 'localtime') = date('now', 'localtime')
  `).get();
  const practice = db.prepare(`
    SELECT COUNT(*) AS actions,
      SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN is_skipped = 1 THEN 1 ELSE 0 END) AS skipped
    FROM practice_records WHERE day = ?
  `).get(new Date().toISOString().slice(0, 10));
  return {
    total: cards.total || 0,
    newCount: cards.new_count || 0,
    dueCount: cards.due_count || 0,
    learnedCount: cards.learned_count || 0,
    reviewedToday: today.reviewed || 0,
    reviewedQuestions: today.reviewed || 0,
    completedSessions: sessions.n || 0,
    practiceActions: practice.actions || 0,
    practiceCompleted: practice.completed || 0,
    practiceSkipped: practice.skipped || 0,
    correctToday: today.correct || 0,
    accuracy: today.reviewed ? Math.round((today.correct / today.reviewed) * 100) : null,
    wrongCount: wrong,
    starredCount: starred || 0,
    deckCount: db.prepare('SELECT COUNT(*) AS n FROM translation_decks').get().n,
  };
}

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const NUMBER_SCALES = { hundred: 100, thousand: 1000, million: 1000000, billion: 1000000000 };

function wordsToNumbers(text) {
  const tokens = String(text || '').split(/\s+/);
  const result = [];
  let current = 0;
  let total = 0;
  let touched = false;

  const flush = () => {
    if (touched) result.push(String(total + current));
    total = 0;
    current = 0;
    touched = false;
  };

  for (const raw of tokens) {
    const token = raw.toLowerCase();
    if (NUMBER_WORDS[token] !== undefined) {
      current += NUMBER_WORDS[token];
      touched = true;
    } else if (NUMBER_SCALES[token] !== undefined) {
      const scale = NUMBER_SCALES[token];
      if (scale === 100) current = (current || 1) * 100;
      else {
        total += (current || 1) * scale;
        current = 0;
      }
      touched = true;
    } else if (/^\d[\d,]*$/.test(token)) {
      const value = Number(token.replace(/,/g, ''));
      if (Number.isFinite(value)) {
        current += value;
        touched = true;
      }
    } else {
      flush();
      result.push(raw);
    }
  }
  flush();
  return result.join(' ');
}

function normalizeAnswer(value) {
  let text = String(value || '').normalize('NFKC').toLowerCase();
  text = text
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, '-')
    .replace(/&/g, ' and ')
    .replace(/-/g, ' ')
    .replace(/[.,!?;:"'()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  text = wordsToNumbers(text);
  return text.replace(/\s+/g, ' ').trim();
}

function levenshtein(a, b) {
  const left = Array.from(a);
  const right = Array.from(b);
  if (!left.length) return right.length;
  if (!right.length) return left.length;
  let prev = Array.from({ length: right.length + 1 }, (_v, i) => i);
  for (let i = 1; i <= left.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= right.length; j += 1) {
      next[j] = Math.min(
        prev[j] + 1,
        next[j - 1] + 1,
        prev[j - 1] + (left[i - 1] === right[j - 1] ? 0 : 1),
      );
    }
    prev = next;
  }
  return prev[right.length];
}

function tokenDiff(userAnswer, answer) {
  const userTokens = String(userAnswer || '').trim().split(/\s+/).filter(Boolean);
  const answerTokens = String(answer || '').trim().split(/\s+/).filter(Boolean);
  const key = (token) => normalizeAnswer(token);
  const a = answerTokens.map(key);
  const b = userTokens.map(key);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    }
  }
  const matched = new Set();
  let i = a.length;
  let j = b.length;
  while (i > 0 && j > 0) {
    if (a[i - 1] === b[j - 1]) {
      matched.add(i - 1);
      i -= 1;
      j -= 1;
    } else if (dp[i - 1][j] >= dp[i][j - 1]) {
      i -= 1;
    } else {
      j -= 1;
    }
  }
  const missing = answerTokens.filter((_token, index) => !matched.has(index));
  const extra = userTokens.filter((token) => !a.includes(key(token)));
  return { missing: missing.slice(0, 20), extra: extra.slice(0, 20) };
}

function gradeAnswer(userAnswer, answer) {
  const normalizedUser = normalizeAnswer(userAnswer);
  const normalizedAnswer = normalizeAnswer(answer);
  if (!normalizedUser) {
    return { score: 0, verdict: 'wrong', normalizedUser, normalizedAnswer, ...tokenDiff(userAnswer, answer) };
  }
  if (normalizedUser === normalizedAnswer) {
    return { score: 1, verdict: 'correct', normalizedUser, normalizedAnswer, missing: [], extra: [] };
  }
  const distance = levenshtein(normalizedUser, normalizedAnswer);
  const score = Math.max(0, 1 - distance / Math.max(normalizedUser.length, normalizedAnswer.length, 1));
  const verdict = score >= PASS_SCORE ? 'correct' : score >= PARTIAL_SCORE ? 'partial' : 'wrong';
  return { score: Number(score.toFixed(4)), verdict, normalizedUser, normalizedAnswer, ...tokenDiff(userAnswer, answer) };
}

function rowToFsrsCard(row) {
  return {
    due: row.due_at ? new Date(row.due_at) : new Date(),
    stability: Number(row.stability) || 0,
    difficulty: Number(row.difficulty) || 0,
    elapsed_days: Number(row.elapsed_days) || 0,
    scheduled_days: Number(row.scheduled_days) || 0,
    reps: Number(row.reps) || 0,
    lapses: Number(row.lapses) || 0,
    state: Number(row.state) || State.New,
    last_review: row.last_review_at ? new Date(row.last_review_at) : undefined,
  };
}

function gradePhraseCard(row, userAnswer) {
  const focusGrade = gradeFocusAnswer(userAnswer || '', row);
  const diff = tokenDiff(userAnswer || '', row.focus_en || '');
  return {
    ...focusGrade,
    missing: diff.missing,
    extra: diff.extra,
    normalizedAnswer: normalizeAnswer(row.focus_en || ''),
  };
}

function getOpenSession(db, cardId) {
  return db.prepare('SELECT * FROM card_sessions WHERE card_id = ? AND session_completed = 0 AND closed_at IS NULL').get(cardId);
}

function createSession(db, cardId, now) {
  const id = makeId('trsess');
  const day = now.toISOString().slice(0, 10);
  db.prepare(`
    INSERT INTO card_sessions (id, card_id, day, session_seq, stage, session_completed, opened_at)
    VALUES (?, ?, ?, 1, 'write', 0, ?)
  `).run(id, cardId, day, now.toISOString());
  return db.prepare('SELECT * FROM card_sessions WHERE id = ?').get(id);
}

/** D5：两题均正确 → Good（总用时 < 12s → Easy）；任一 partial → Hard；任一 wrong → Again */
function mergeSessionRating(writeVerdict, spellVerdict, totalMs) {
  if (writeVerdict === 'wrong' || spellVerdict === 'wrong') return { rating: Rating.Again, label: 'Again' };
  if (writeVerdict === 'partial' || spellVerdict === 'partial') return { rating: Rating.Hard, label: 'Hard' };
  if (Number(totalMs) > 0 && Number(totalMs) < 12000) return { rating: Rating.Easy, label: 'Easy' };
  return { rating: Rating.Good, label: 'Good' };
}

function submitReview(input = {}) {
  ensureSchema();
  const db = getDb();
  const cardId = String(input.cardId || '');
  if (!cardId) throw new Error('缺少卡片 id');
  const row = db.prepare(`SELECT ${CARD_COLUMNS} FROM translation_cards WHERE id = ?`).get(cardId);
  if (!row) throw new Error('卡片不存在');

  const now = new Date();
  const reviewedAt = now.toISOString();
  const phraseMode = String(row.card_kind || '') === 'phrase'
    && Boolean(row.focus_blocks)
    && row.focus_blocks !== '[]';
  const questionType = input.questionType === 'spell' ? 'spell' : 'write';
  // 小测模式：一次作答直接判分并调度，不进入「默写 → 拼写」两段式会话
  const singleStage = input.singleStage === true;
  const hintLevel = Math.min(3, Math.max(0, Number(input.hintLevel) || 0));
  const hintCount = Math.max(0, Number(input.hintCount) || 0);
  const durationMs = Math.max(0, Number(input.durationMs) || 0);
  // 一次单词测试只记 1 次错误：同一轮里重复拼错或提示后再错，不再累加错词本次数
  const countWrong = input.countWrong !== false;
  const expected = cleanText(input.expectedAnswer || '');
  const grade = expected
    ? gradePhraseWords(input.userAnswer || '', expected)
    : (phraseMode
      ? gradePhraseCard(row, input.userAnswer)
      : gradeAnswer(input.userAnswer || '', row.answer_en));

  const reviewInsert = db.prepare(`
    INSERT INTO translation_reviews (
      card_id, rating, user_answer, correct, score, duration_ms, prev_due_at, next_due_at, reviewed_at,
      question_type, hint_level, hint_count, verdict, matched_candidate, missing_blocks, normalized_user,
      session_id, session_seq
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const markWrongBook = (passed, answerCorrect = false) => {
    if (passed) {
      db.prepare('UPDATE translation_wrong_book SET resolved_at = ? WHERE card_id = ?').run(reviewedAt, cardId);
      return;
    }
    if (answerCorrect) {
      // 非首次才拼对：保留/加入错题本，但不额外增加实际写错次数。
      db.prepare(`
        INSERT INTO translation_wrong_book (card_id, wrong_count, last_wrong_at, resolved_at)
        VALUES (?, 0, ?, NULL)
        ON CONFLICT(card_id) DO UPDATE SET resolved_at = NULL
      `).run(cardId, reviewedAt);
      return;
    }
    if (!countWrong) {
      // 同一轮测试里重复拼错：仍视为错词，但不重复累加错误次数。
      db.prepare(`
        INSERT INTO translation_wrong_book (card_id, wrong_count, last_wrong_at, resolved_at)
        VALUES (?, 0, ?, NULL)
        ON CONFLICT(card_id) DO UPDATE SET
          last_wrong_at = excluded.last_wrong_at,
          resolved_at = NULL
      `).run(cardId, reviewedAt);
      return;
    }
    db.prepare(`
      INSERT INTO translation_wrong_book (card_id, wrong_count, last_wrong_at, resolved_at)
      VALUES (?, 1, ?, NULL)
      ON CONFLICT(card_id) DO UPDATE SET
        wrong_count = wrong_count + 1,
        last_wrong_at = excluded.last_wrong_at,
        resolved_at = NULL
    `).run(cardId, reviewedAt);
  };

  // 旧的整句卡：保持单题流程
  if (!phraseMode) {
    let rating = Rating.Again;
    if (grade.score >= PASS_SCORE) rating = Rating.Good;
    else if (grade.score >= PARTIAL_SCORE) rating = Rating.Hard;
    if (Number.isFinite(Number(input.rating)) && Number(input.rating) >= 1 && Number(input.rating) <= 4) {
      rating = Number(input.rating);
    }
    if (input.firstTry === false) rating = Rating.Again;
    const next = SCHEDULER.next(rowToFsrsCard(row), now, rating);
    const card = next.card;
    const dueAt = card.due.toISOString();
    const passed = grade.verdict === 'correct' && input.firstTry !== false;
    db.transaction(() => {
      db.prepare(`
        UPDATE translation_cards SET
          state = ?, due_at = ?, stability = ?, difficulty = ?, elapsed_days = ?,
          scheduled_days = ?, reps = ?, lapses = ?, last_review_at = ?, updated_at = ?
        WHERE id = ?
      `).run(
        card.state, dueAt, card.stability, card.difficulty, card.elapsed_days,
        card.scheduled_days, card.reps, card.lapses, reviewedAt, reviewedAt, cardId,
      );
      reviewInsert.run(
        cardId, rating, String(input.userAnswer || '').slice(0, 2000), passed ? 1 : 0, grade.score,
        durationMs || null, row.due_at, dueAt, reviewedAt, questionType, hintLevel, hintCount,
        grade.verdict, grade.matchedCandidate || '', JSON.stringify(grade.missing || []),
        grade.normalizedAnswer || '', null, null,
      );
      markWrongBook(passed, grade.verdict === 'correct');
    })();
    return {
      cardId, grade, rating, nextDueAt: dueAt, intervalDays: card.scheduled_days,
      state: card.state, reps: card.reps, lapses: card.lapses, reviewedAt, stage: 'done',
    };
  }

  // 小测：单次作答直接调度，复用同一套 FSRS 状态与错词本
  if (singleStage) {
    let rating = grade.score >= PASS_SCORE ? Rating.Good : grade.score >= PARTIAL_SCORE ? Rating.Hard : Rating.Again;
    if (Number.isFinite(Number(input.rating)) && Number(input.rating) >= 1 && Number(input.rating) <= 4) {
      rating = Number(input.rating);
    }
    if (input.firstTry === false) rating = Rating.Again;
    const next = SCHEDULER.next(rowToFsrsCard(row), now, rating);
    const card = next.card;
    const dueAt = card.due.toISOString();
    const passed = grade.verdict === 'correct' && input.firstTry !== false;
    db.transaction(() => {
      db.prepare(`
        UPDATE translation_cards SET
          state = ?, due_at = ?, stability = ?, difficulty = ?, elapsed_days = ?,
          scheduled_days = ?, reps = ?, lapses = ?, last_review_at = ?, updated_at = ?
        WHERE id = ?
      `).run(
        card.state, dueAt, card.stability, card.difficulty, card.elapsed_days,
        card.scheduled_days, card.reps, card.lapses, reviewedAt, reviewedAt, cardId,
      );
      reviewInsert.run(
        cardId, rating, String(input.userAnswer || '').slice(0, 2000), passed ? 1 : 0, grade.score,
        durationMs || null, row.due_at, dueAt, reviewedAt, 'quiz', hintLevel, hintCount,
        grade.verdict, grade.matchedCandidate || '', JSON.stringify(grade.missing || []),
        grade.normalizedAnswer || '', null, null,
      );
      markWrongBook(passed, grade.verdict === 'correct');
    })();
    return {
      cardId, grade, rating, nextDueAt: dueAt, intervalDays: card.scheduled_days,
      state: card.state, reps: card.reps, lapses: card.lapses, reviewedAt,
      stage: 'done', questionType: 'quiz',
    };
  }

  // D5：同卡两题（默写 → 拼写），完成合并后只调度一次
  let session = getOpenSession(db, cardId);
  if (!session && questionType === 'spell') {
    const lastDone = db.prepare('SELECT * FROM card_sessions WHERE card_id = ? AND session_completed = 1 ORDER BY closed_at DESC LIMIT 1').get(cardId);
    if (lastDone) {
      return { cardId, sessionId: lastDone.id, stage: 'done', duplicate: true, questionType: 'spell' };
    }
  }
  if (!session) session = createSession(db, cardId, now);

  if (questionType === 'write') {
    if (session.stage !== 'write') {
      return {
        cardId, sessionId: session.id, stage: 'spell', needSpell: true,
        duplicate: true, questionType: 'write', grade, hintLevel,
      };
    }
    const writeResult = {
      verdict: grade.verdict,
      score: grade.score,
      durationMs,
      userAnswer: String(input.userAnswer || '').slice(0, 2000),
      hintLevel,
      hintCount,
      missing: grade.missing || [],
    };
    db.prepare("UPDATE card_sessions SET stage = 'spell', write_result = ?, hint_level = ?, hint_count = ? WHERE id = ?")
      .run(JSON.stringify(writeResult), hintLevel, hintCount, session.id);
    return {
      cardId, sessionId: session.id, stage: 'spell', needSpell: true,
      questionType: 'write', grade, hintLevel,
    };
  }

  const writeResult = session.write_result ? JSON.parse(session.write_result) : null;
  if (!writeResult) throw new Error('请先完成默写题');
  if (session.session_completed) {
    return { cardId, sessionId: session.id, stage: 'done', duplicate: true, questionType: 'spell' };
  }

  const merged = mergeSessionRating(writeResult.verdict, grade.verdict, (writeResult.durationMs || 0) + durationMs);
  let rating = merged.rating;
  if (Number.isFinite(Number(input.rating)) && Number(input.rating) >= 1 && Number(input.rating) <= 4) {
    rating = Number(input.rating);
  }
  const next = SCHEDULER.next(rowToFsrsCard(row), now, rating);
  const card = next.card;
  const dueAt = card.due.toISOString();
  const passed = writeResult.verdict === 'correct' && grade.verdict === 'correct';

  db.transaction(() => {
    db.prepare(`
      UPDATE translation_cards SET
        state = ?, due_at = ?, stability = ?, difficulty = ?, elapsed_days = ?,
        scheduled_days = ?, reps = ?, lapses = ?, last_review_at = ?, updated_at = ?
      WHERE id = ?
    `).run(
      card.state, dueAt, card.stability, card.difficulty, card.elapsed_days,
      card.scheduled_days, card.reps, card.lapses, reviewedAt, reviewedAt, cardId,
    );
    reviewInsert.run(
      cardId, rating, writeResult.userAnswer || '', passed ? 1 : 0, writeResult.score,
      writeResult.durationMs || null, row.due_at, dueAt, reviewedAt, 'write',
      writeResult.hintLevel || 0, writeResult.hintCount || 0, writeResult.verdict, '',
      JSON.stringify(writeResult.missing || []), '', session.id, 1,
    );
    reviewInsert.run(
      cardId, rating, String(input.userAnswer || '').slice(0, 2000), passed ? 1 : 0, grade.score,
      durationMs || null, row.due_at, dueAt, reviewedAt, 'spell', hintLevel, hintCount,
      grade.verdict, grade.matchedCandidate || '', JSON.stringify(grade.missing || []),
      grade.normalizedAnswer || '', session.id, 2,
    );
    const autoSnapshot = JSON.stringify({
      rating, state: card.state, dueAt,
      stability: card.stability, difficulty: card.difficulty,
      elapsedDays: card.elapsed_days, scheduledDays: card.scheduled_days,
      reps: card.reps, lapses: card.lapses, lastReviewAt: reviewedAt,
    });
    db.prepare("UPDATE card_sessions SET stage = 'done', spell_result = ?, session_completed = 1, closed_at = ?, auto_snapshot = ? WHERE id = ?")
      .run(JSON.stringify({ verdict: grade.verdict, score: grade.score, durationMs }), reviewedAt, autoSnapshot, session.id);
    markWrongBook(passed, grade.verdict === 'correct');
  })();

  return {
    cardId, sessionId: session.id, stage: 'done', questionType: 'spell',
    grade, writeGrade: writeResult, merged, rating, nextDueAt: dueAt,
    intervalDays: card.scheduled_days, state: card.state, reps: card.reps,
    lapses: card.lapses, reviewedAt,
  };
}

/** 从词库删除单词（软删卡片与其例句，并解除试卷标记关联，标记本身保留）。 */
function deleteCard({ cardId } = {}) {
  ensureSchema();
  const db = getDb();
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-CARD-400', message: '缺少卡片' };
  const row = db.prepare("SELECT id FROM translation_cards WHERE id = ? AND COALESCE(deleted_at, '') = ''").get(id);
  if (!row) return { ok: false, code: 'E-CARD-404', message: '卡片不存在' };
  const now = new Date().toISOString();
  db.transaction(() => {
    db.prepare('UPDATE translation_cards SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, id);
    db.prepare('UPDATE paper_examples SET is_deleted = 1, updated_at = ? WHERE card_id = ?').run(now, id);
    db.prepare('UPDATE paper_marks SET card_id = NULL WHERE card_id = ?').run(id);
  })();
  return { ok: true, cardId: id };
}

/** 新建英语词库（已存在则复用）。 */
function createDeck({ name, subject = '英语' } = {}) {
  ensureSchema();
  const db = getDb();
  const clean = String(name || '').trim().slice(0, 60);
  if (!clean) throw new Error('缺少词库名称');
  const existing = db.prepare('SELECT id FROM translation_decks WHERE name = ? AND subject = ? LIMIT 1').get(clean, subject);
  if (existing) return { id: existing.id, name: clean, existed: true };
  const id = `trdeck_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const now = new Date().toISOString();
  db.prepare('INSERT INTO translation_decks (id, name, subject, created_at, updated_at) VALUES (?,?,?,?,?)').run(id, clean, subject, now, now);
  return { id, name: clean, existed: false };
}

/** 批量把卡片移动到指定词库。 */
function moveCardsToDeck({ cardIds, deckId } = {}) {
  ensureSchema();
  const db = getDb();
  const ids = Array.isArray(cardIds) ? cardIds.filter(Boolean) : [];
  if (!ids.length || !deckId) return { moved: 0 };
  const target = db.prepare('SELECT id FROM translation_decks WHERE id = ?').get(String(deckId));
  if (!target) throw new Error('目标词库不存在');
  const now = new Date().toISOString();
  const stmt = db.prepare('UPDATE translation_cards SET deck_id = ?, updated_at = ? WHERE id = ?');
  let moved = 0;
  db.transaction(() => { for (const cardId of ids) moved += stmt.run(String(deckId), now, String(cardId)).changes; })();
  return { moved };
}

function getWrongBook() {
  ensureSchema();
  return getDb().prepare(`
    SELECT c.${CARD_COLUMNS.replace(/\s+/g, ' ').split(', ').join(', c.')}, w.wrong_count, w.last_wrong_at
    FROM translation_wrong_book w
    JOIN translation_cards c ON c.id = w.card_id
    WHERE w.resolved_at IS NULL
    ORDER BY w.wrong_count DESC, w.last_wrong_at DESC
  `).all().map(decorateCard);
}

/** 清零单个错词的累计错误次数；卡片仍留在错词本，排序按新的次数自然回落。 */
function resetWrongCount({ cardId = '' } = {}) {
  ensureSchema();
  const id = String(cardId || '').trim();
  if (!id) return { ok: false, code: 'E-CARD-400', message: '缺少卡片 id' };
  const result = getDb().prepare('UPDATE translation_wrong_book SET wrong_count = 0 WHERE card_id = ?').run(id);
  return { ok: true, cardId: id, changed: result.changes, wrongCount: 0 };
}

function resetSubject(subject) {
  ensureSchema();
  const db = getDb();
  const target = String(subject || '').trim();
  if (!target) throw new Error('缺少科目');
  const decks = db.prepare('SELECT id FROM translation_decks WHERE subject = ?').all(target);
  if (!decks.length) return { success: true, removed: 0 };
  const ids = decks.map((deck) => deck.id);
  const placeholders = ids.map(() => '?').join(',');
  let removed = 0;
  db.transaction(() => {
    db.prepare(`DELETE FROM translation_reviews WHERE card_id IN (SELECT id FROM translation_cards WHERE deck_id IN (${placeholders}))`).run(...ids);
    db.prepare(`DELETE FROM translation_wrong_book WHERE card_id IN (SELECT id FROM translation_cards WHERE deck_id IN (${placeholders}))`).run(...ids);
    removed = db.prepare(`DELETE FROM translation_cards WHERE deck_id IN (${placeholders})`).run(...ids).changes;
    db.prepare(`DELETE FROM translation_decks WHERE id IN (${placeholders})`).run(...ids);
  })();
  return { success: true, removed };
}

module.exports = {
  PLUGIN_ID,
  PLUGIN_DB_FILE,
  attach,
  ensureSchema,
  initPluginData,
  getReadSource,
  parseTranslationFile,
  importFile,
  addCardFromPaper,
  updateCard,
  deleteCard,
  createDeck,
  moveCardsToDeck,
  deriveDisplayForm,
  backfillDisplayForms,
  listDecks,
  listTags,
  listCards,
  listCardsPage,
  getQueue,
  getStats,
  getCategoryStats,
  aiStatus,
  aiEnrichBatch,
  listCandidates,
  confirmCandidates,
  rebuildLibrary,
  purgeLegacyCards,
  getPracticeCard,
  listPracticeCards,
  listQuizPool,
  countOpenCardSessions,
  abandonSession,
  getPracticeDb: () => getDb(),
  classifyCard,
  setCardCategory,
  setCardStar,
  reclassifyCards,
  gradeAnswer,
  submitReview,
  getWrongBook,
  resetWrongCount,
  resetSubject,
};

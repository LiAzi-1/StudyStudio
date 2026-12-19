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
      mastered_at TEXT,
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

    -- 卡片 ↔ 词库 多对多：同一个单词在多本词库里共享同一张卡片（同一份数据、同一份 FSRS 进度）。
    -- source='owner' 是卡片的主词库（卡片归属，决定「全部词库」里排在哪个库后面），
    -- source='import' 表示该词也被其它词库收录。deck_id 列保留作 owner 词库（兼容旧 SQL）。
    CREATE TABLE IF NOT EXISTS translation_card_decks (
      card_id TEXT NOT NULL,
      deck_id TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'import',
      priority INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (card_id, deck_id)
    );

    CREATE INDEX IF NOT EXISTS idx_translation_cards_due ON translation_cards(state, due_at);
    CREATE INDEX IF NOT EXISTS idx_translation_cards_deck ON translation_cards(deck_id);
    CREATE INDEX IF NOT EXISTS idx_translation_cards_tag ON translation_cards(tag);
    CREATE INDEX IF NOT EXISTS idx_translation_card_decks_deck ON translation_card_decks(deck_id);
    CREATE INDEX IF NOT EXISTS idx_translation_reviews_time ON translation_reviews(reviewed_at);

    -- 卡片新增 / 改归属词库 / 软删除 自动同步多对多链接，保证任何代码路径（导入、内置词库、拓展词、合并）
    -- 写入的卡片都在「它自己的词库」里可见，durable 到数据库层面。
    CREATE TRIGGER IF NOT EXISTS trg_trcard_bi AFTER INSERT ON translation_cards
    WHEN COALESCE(NEW.deck_id, '') <> ''
    BEGIN
      INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority, created_at)
      VALUES (NEW.id, NEW.deck_id, 'owner', 0, CURRENT_TIMESTAMP);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_trcard_bu AFTER UPDATE OF deck_id ON translation_cards
    WHEN COALESCE(NEW.deck_id, '') <> '' AND COALESCE(OLD.deck_id, '') <> NEW.deck_id
    BEGIN
      INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority, created_at)
      VALUES (NEW.id, NEW.deck_id, 'owner', 0, CURRENT_TIMESTAMP);
    END;
    CREATE TRIGGER IF NOT EXISTS trg_trcard_bd AFTER UPDATE OF deleted_at ON translation_cards
    WHEN COALESCE(NEW.deleted_at, '') <> COALESCE(OLD.deleted_at, '')
    BEGIN
      DELETE FROM translation_card_decks WHERE card_id = NEW.id;
    END;
  `);
  ensureV2(db);
  ensureExtraCardColumns(db);
  // 卡片 ↔ 词库 多对多：回填 + 一次性合并跨词库重复的同一单词（共享同一张卡片、保留全部例句与复习进度）
  ensureCardDeckLinks(db);
  // v3 → v4（试卷阅读域）：幂等；异常不吞，交给 doctor 呈现
  require('./english/paper/migrate.js').migrateV4(db);
  // C 阶段：词条结构化 + 逐项溯源落库（card_senses / word_relations / verify_status），纯增量幂等
  require('./english/practice/entryStore.js').ensureEntrySchema(db);
  // 预加载内置词典补充缓存（英英释义/例句/短语搭配），避免首次打开记忆树/卡片时的 JSON 解析延迟
  setImmediate(() => { try { require('./english/paper/enrichCache.js').load(); } catch { /* 忽略 */ } });
  // 固定词库（写作词汇 / 阅读词汇）常驻；并把历史「真题卷 · 卷名」分卷词库并入「阅读词汇」
  ensureSystemDecks(db);
  migratePaperDecksToReading(db);
  // 恢复「有写作标记但卡片被软删」的历史数据，让写作标记与词库真正打通
  restoreWritingMarkCards(db);
  // 回填历史写作词汇卡片的「资料标签」（旧数据标签是泛化的「写作」）
  backfillWritingTags(db);
  // 修正历史写作卡片里「人工修改(覆盖内置)」这类错误来源标签 → 真实出处（模板/资料名）
  fixBadWritingTags(db);
  // 内置词库（四六级 / 考研）：首次启动幂等写入，纯数据、不影响既有卡组。
  // 仅在有插件数据域时写入：普通主库 / 测试库没有词典域，避免把内置词库灌进去。
  if (ctx.pluginDataStore) {
    try {
      const dictPath = ctx.pluginDataStore.resolve(PLUGIN_ID, 'dict/ecdict-cet.json');
      require('./english/practice/builtinVocab.js').seedBuiltinDecks(db, { dictPath });
    } catch (error) {
      console.warn('[英语学习] 内置词库写入失败:', error?.message || error);
    }
  }
}

// 两个固定词库：写作板块标记 → 写作词汇；真题卷标记 → 阅读词汇。二者与积累本均不可删除。
const SYSTEM_DECK_WRITING = '写作词汇';
const SYSTEM_DECK_READING = '阅读词汇';
const PROTECTED_DECK_NAMES = new Set([SYSTEM_DECK_WRITING, SYSTEM_DECK_READING, '积累本']);

function parseTagList(value) {
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((item) => String(item)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/** 确保「写作词汇」「阅读词汇」两个固定词库存在（按名+科目查，兼容历史已存在的同名 manual 词库）。 */
function ensureSystemDecks(db) {
  const target = db || getDb();
  const now = new Date().toISOString();
  const ensure = (name) => {
    const row = target.prepare('SELECT id FROM translation_decks WHERE name = ? AND subject = ? ORDER BY created_at ASC LIMIT 1').get(name, '英语');
    if (row && row.id) return row.id;
    const id = makeId('trdeck');
    target.prepare('INSERT INTO translation_decks (id, name, subject, created_at, updated_at) VALUES (?,?,?,?,?)').run(id, name, '英语', now, now);
    return id;
  };
  const writingId = ensure(SYSTEM_DECK_WRITING);
  const readingId = ensure(SYSTEM_DECK_READING);
  return { writingId, readingId };
}

/**
 * 一次性迁移：把历史「真题卷 · 卷名」分卷词库里的卡片并入「阅读词汇」，
 * 卷名写入卡片标签（tag + tag_list，多标签），随后删除旧分卷词库并断开试卷引用。
 * 用 english_settings 标记，只执行一次。
 */
function migratePaperDecksToReading(db) {
  const target = db || getDb();
  try {
    target.exec('CREATE TABLE IF NOT EXISTS english_settings (key TEXT PRIMARY KEY, value TEXT)');
    const flag = target.prepare("SELECT value FROM english_settings WHERE key = 'reading_deck_merged_v1'").get();
    if (flag && String(flag.value) === '1') return;
  } catch {
    return;
  }
  // 已在事务中（如写作服务里 setCardStar 触发的 ensureSchema）：避免嵌套事务，延后到非事务调用再迁移
  if (target.inTransaction) return;
  let readingId = '';
  try {
    readingId = ensureSystemDecks(target).readingId;
  } catch {
    return;
  }
  const legacyDecks = target.prepare(`
    SELECT id, name FROM translation_decks
    WHERE deck_kind = 'paper' OR name = '真题卷' OR name LIKE '真题卷 ·%' OR name LIKE '真题卷·%'
  `).all().filter((deck) => deck.id !== readingId);
  const now = new Date().toISOString();
  try {
    target.transaction(() => {
      for (const deck of legacyDecks) {
        const title = String(deck.name || '').replace(/^\s*真题卷\s*[·.]?\s*/, '').trim() || '真题卷';
        const cards = target.prepare("SELECT id, tag, tag_list FROM translation_cards WHERE deck_id = ? AND COALESCE(deleted_at, '') = ''").all(deck.id);
        for (const card of cards) {
          const tags = new Set(parseTagList(card.tag_list));
          if (card.tag) tags.add(String(card.tag));
          if (title) tags.add(title);
          tags.delete('真题卷');
          const list = [...tags];
          const primary = list[0] || title;
          target.prepare('UPDATE translation_cards SET deck_id = ?, tag = ?, tag_list = ?, updated_at = ? WHERE id = ?')
            .run(readingId, primary, JSON.stringify(list), now, card.id);
        }
        target.prepare('UPDATE paper_documents SET deck_id = NULL, updated_at = ? WHERE deck_id = ?').run(now, deck.id);
        target.prepare('DELETE FROM translation_decks WHERE id = ?').run(deck.id);
      }
    })();
    target.prepare("INSERT OR REPLACE INTO english_settings (key, value) VALUES ('reading_deck_merged_v1', '1')").run();
  } catch (error) {
    console.warn('[英语学习] 合并真题卷词库到阅读词汇失败:', error?.message || error);
  }
}

/**
 * 一次性回填：历史「写作词汇」卡片的标签是泛化的「写作」，这里按其 writing_marks
 * 里记录的出处（essay_ref，即资料/篇目名）重建为多标签，便于按资料筛选复习。
 */
function backfillWritingTags(db) {
  const target = db || getDb();
  try {
    target.exec('CREATE TABLE IF NOT EXISTS english_settings (key TEXT PRIMARY KEY, value TEXT)');
    const flag = target.prepare("SELECT value FROM english_settings WHERE key = 'writing_tag_backfill_v2'").get();
    if (flag && String(flag.value) === '1') return;
  } catch {
    return;
  }
  if (target.inTransaction) return;
  const hasMarks = (() => {
    try {
      return Boolean(target.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'writing_marks'").get());
    } catch {
      return false;
    }
  })();
  // 写作模块尚未建表：不置位，等表生成后再回填
  if (!hasMarks) return;
  let writingDeckId = '';
  try {
    writingDeckId = ensureSystemDecks(target).writingId;
  } catch {
    return;
  }
  // 把标记的出处解析为「资料名」：模板标题 → 其来源资料(source_doc)；资料/无匹配则原样
  const resolveMaterialName = (ref) => {
    try {
      const tpl = target.prepare(
        "SELECT question_type, source_doc FROM writing_templates WHERE title = ? AND COALESCE(is_deleted, 0) = 0 LIMIT 1",
      ).get(ref);
      if (tpl && tpl.question_type !== 'material') {
        const doc = String(tpl.source_doc || '').trim();
        if (doc) return doc;
      }
    } catch {
      /* writing_templates 不存在时退回原值 */
    }
    return ref;
  };
  const now = new Date().toISOString();
  try {
    target.transaction(() => {
      const cards = target.prepare("SELECT id FROM translation_cards WHERE deck_id = ? AND COALESCE(deleted_at, '') = ''").all(writingDeckId);
      for (const card of cards) {
        const refs = target.prepare(
          "SELECT DISTINCT essay_ref FROM writing_marks WHERE card_id = ? AND COALESCE(is_deleted, 0) = 0 AND COALESCE(essay_ref, '') <> ''",
        ).all(card.id).map((row) => String(row.essay_ref || '').trim()).filter(Boolean);
        if (!refs.length) continue;
        const names = [...new Set(refs.map(resolveMaterialName).filter(Boolean))];
        if (!names.length) continue;
        const list = names;
        const primary = names[0] || '写作';
        target.prepare('UPDATE translation_cards SET tag = ?, tag_list = ?, updated_at = ? WHERE id = ?')
          .run(primary, JSON.stringify(list), now, card.id);
      }
    })();
    target.prepare("INSERT OR REPLACE INTO english_settings (key, value) VALUES ('writing_tag_backfill_v2', '1')").run();
  } catch (error) {
    console.warn('[英语学习] 回填写作词汇标签失败:', error?.message || error);
  }
}

/**
 * 一次性修复：历史写作卡片里出现「人工修改(覆盖内置)」这类错误来源标签
 * （来源本应是真实出处，如模板/资料名「二元互促」）。仅针对写作词汇词库内、
 * 标签命中「人工修改 / 覆盖内置」模式的卡片，按 source_ref / writing_marks 还原为真实资料名。
 */
function fixBadWritingTags(db) {
  const target = db || getDb();
  try {
    target.exec('CREATE TABLE IF NOT EXISTS english_settings (key TEXT PRIMARY KEY, value TEXT)');
    const flag = target.prepare("SELECT value FROM english_settings WHERE key = 'writing_bad_tag_fix_v1'").get();
    if (flag && String(flag.value) === '1') return;
  } catch {
    return;
  }
  if (target.inTransaction) return;
  let writingDeckId = '';
  try {
    writingDeckId = ensureSystemDecks(target).writingId;
  } catch {
    return;
  }
  const BAD = /人工修改|覆盖内置/;
  // source_ref 形如「写作·二元互促 · 第3段·金句（…）」，取中间的出处名
  const nameFromSourceRef = (ref) => {
    const parts = String(ref || '').split('·').map((item) => item.trim()).filter(Boolean);
    if (parts.length >= 2 && parts[0] === '写作') return parts[1];
    return '';
  };
  const now = new Date().toISOString();
  try {
    target.transaction(() => {
      const rows = target.prepare(
        "SELECT id, tag, tag_list, source_ref FROM translation_cards WHERE deck_id = ? AND COALESCE(deleted_at, '') = ''",
      ).all(writingDeckId);
      for (const row of rows) {
        const tags = parseTagList(row.tag_list);
        if (row.tag) tags.push(String(row.tag));
        const bad = [...new Set(tags.filter((item) => BAD.test(item)))];
        if (!bad.length) continue;
        let name = nameFromSourceRef(row.source_ref);
        if (!name) {
          try {
            const mark = target.prepare(
              "SELECT essay_ref FROM writing_marks WHERE card_id = ? AND COALESCE(is_deleted, 0) = 0 AND COALESCE(essay_ref, '') <> '' LIMIT 1",
            ).get(row.id);
            name = String(mark?.essay_ref || '').trim();
          } catch { /* writing_marks 不存在时忽略 */ }
        }
        if (!name || BAD.test(name)) continue;
        const next = new Set(parseTagList(row.tag_list));
        bad.forEach((item) => next.delete(item));
        next.add(name);
        target.prepare('UPDATE translation_cards SET tag = ?, tag_list = ?, updated_at = ? WHERE id = ?')
          .run(name, JSON.stringify([...next]), now, row.id);
      }
    })();
    target.prepare("INSERT OR REPLACE INTO english_settings (key, value) VALUES ('writing_bad_tag_fix_v1', '1')").run();
  } catch (error) {
    console.warn('[英语学习] 修复写作卡片错误来源标签失败:', error?.message || error);
  }
}

/**
 * 一次性修复：历史上从词库删写作卡片时只软删了卡、没动 writing_marks，
 * 导致「写作面板仍有标记、词库却查无此卡」。这里把仍有存活写作标记的软删卡片恢复。
 * 仅处理「写作词汇」词库内的卡，避免误复活其它词库的卡。
 */
function restoreWritingMarkCards(db) {
  const target = db || getDb();
  try {
    target.exec('CREATE TABLE IF NOT EXISTS english_settings (key TEXT PRIMARY KEY, value TEXT)');
    const flag = target.prepare("SELECT value FROM english_settings WHERE key = 'writing_mark_card_restore_v1'").get();
    if (flag && String(flag.value) === '1') return;
  } catch {
    return;
  }
  if (target.inTransaction) return;
  const hasMarks = (() => {
    try {
      return Boolean(target.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'writing_marks'").get());
    } catch {
      return false;
    }
  })();
  if (!hasMarks) return;
  let writingDeckId = '';
  try {
    writingDeckId = ensureSystemDecks(target).writingId;
  } catch {
    return;
  }
  const now = new Date().toISOString();
  try {
    target.transaction(() => {
      const rows = target.prepare(`
        SELECT DISTINCT w.card_id AS card_id
        FROM writing_marks w
        JOIN translation_cards c ON c.id = w.card_id
        WHERE w.is_deleted = 0 AND c.deck_id = ? AND COALESCE(c.deleted_at, '') <> ''
      `).all(writingDeckId);
      for (const row of rows) {
        if (!row.card_id) continue;
        target.prepare('UPDATE translation_cards SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(now, row.card_id);
      }
    })();
    target.prepare("INSERT OR REPLACE INTO english_settings (key, value) VALUES ('writing_mark_card_restore_v1', '1')").run();
  } catch (error) {
    console.warn('[英语学习] 恢复写作标记卡片失败:', error?.message || error);
  }
}

/** 给卡片追加一个资料标签（多标签，tag 记首个，tag_list 记全部） */
function appendCardTag({ cardId, tag } = {}) {
  const db = getDb();
  const id = String(cardId || '');
  const value = String(tag || '').trim();
  if (!id || !value) return { ok: false };
  const row = db.prepare('SELECT id, tag, tag_list FROM translation_cards WHERE id = ?').get(id);
  if (!row) return { ok: false };
  const tags = new Set(parseTagList(row.tag_list));
  if (row.tag) tags.add(String(row.tag));
  const existed = tags.has(value);
  tags.add(value);
  const list = [...tags];
  db.prepare('UPDATE translation_cards SET tag = ?, tag_list = ?, updated_at = ? WHERE id = ?')
    .run(row.tag || value, JSON.stringify(list), new Date().toISOString(), id);
  return { ok: true, added: !existed, tags: list };
}

/** 旧库补齐本轮新增列：推荐表达中文注释（recommendations_json）与积累本星标（starred_at） */
function ensureExtraCardColumns(db) {
  const existing = new Set(db.prepare('PRAGMA table_info(translation_cards)').all().map((row) => row.name));
  const additions = [
    ['recommendations_json', 'TEXT'],
    ['starred_at', 'TEXT'],
    ['mastered_at', 'TEXT'],
    ['display_en', 'TEXT'],
  ];
  for (const [name, ddl] of additions) {
    if (!existing.has(name)) db.exec(`ALTER TABLE translation_cards ADD COLUMN ${name} ${ddl}`);
  }
}

/** 去重键：focus_key 优先（导入时已归一化），退回 lemma / focus_en，均转小写。 */
function dedupeKeyOf(row) {
  const key = String(row.focus_key || row.lemma || row.focus_en || '').trim().toLowerCase();
  return key;
}

/**
 * 卡片 ↔ 词库 多对多（同词共享同一张卡）：
 *  1) 幂等建立 translation_card_decks 并回填（每张卡至少有一条 owner 归属）。
 *  2) 一次性（english_settings: card_deck_merge_v1）把「跨词库重复的同一单词」合并到幸存卡：
 *     其它库的同词卡 → 合并例句/推荐/别名、软删除；复习记录/错题/星标/会话改挂幸存卡；
 *     幸存卡补上这些词库的归属（source='import'），因此同词在每本词库里都能看到同一张卡。
 * 合并只在非事务态执行；失败不阻断（下次启动重试）。
 */
function ensureCardDeckLinks(db) {
  const target = db || getDb();
  const run = () => {
    try { target.exec('CREATE TABLE IF NOT EXISTS english_settings (key TEXT PRIMARY KEY, value TEXT)'); } catch { /* ignore */ }
    // 快速路径：一次性合并已完成 → 仅靠触发器维持链接，跳过昂贵的逐卡回填
    try {
      const flag = target.prepare("SELECT value FROM english_settings WHERE key = 'card_deck_merge_v1'").get();
      if (flag && String(flag.value) === '1') return;
    } catch { /* 无标记则继续首次初始化 */ }
    // 首次：回填 + 合并 + 置位
    try {
      target.prepare(`
        INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority)
        SELECT id, deck_id, 'owner', 0 FROM translation_cards
        WHERE COALESCE(deck_id, '') <> ''
      `).run();
    } catch { /* ignore */ }
    try {
      target.transaction(() => mergeDuplicateCards(target))();
    } catch (error) {
      console.warn('[英语学习] 同词跨库合并失败（下次启动重试）:', error?.message || error);
      return;
    }
    try {
      target.prepare("INSERT OR REPLACE INTO english_settings (key, value) VALUES ('card_deck_merge_v1', '1')").run();
    } catch { /* 置位失败下次重试（合并幂等） */ }
  };
  if (target.inTransaction) { setImmediate(() => { try { ensureCardDeckLinks(target); } catch { /* ignore */ } }); return; }
  run();
}

/**
 * 遍历所有词，把「跨词库重复」的分到同一组。选幸存卡（复习进度最完整 → 有例句 → 最早创建），
 * 组内其它卡合并进幸存卡后软删除。整个操作由调用方放在事务里。
 */
function mergeDuplicateCards(db) {
  const rows = db.prepare(`
    SELECT id, deck_id, focus_key, lemma, focus_en, answer_en, hint_zh, prompt_zh,
      recommendations_json, alternatives_en, tag_list, starred_at, mastered_at, primary_category,
      state, reps, stability, source_type, deleted_at, created_at
    FROM translation_cards
    WHERE COALESCE(legacy, 0) = 0
  `).all();
  const groups = new Map();
  for (const row of rows) {
    const key = dedupeKeyOf(row);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const now = new Date().toISOString();
  const linkOwner = db.prepare(`INSERT OR REPLACE INTO translation_card_decks (card_id, deck_id, source, priority, created_at) VALUES (?, ?, ?, ?, ?)`);
  const linkImport = db.prepare(`INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority, created_at) VALUES (?, ?, 'import', 1, ?)`);

  const mergeInto = (survivorId, dupIds, dupDecks, dupRows) => {
    if (!dupIds.length) return;
    // 合并例句（paper_examples / card examples），按 text_hash 去重
    const ensureHash = (() => { try { return require('./english/paper/normalize.js').textHash; } catch { return () => ''; } })();
    const survivorEx = db.prepare('SELECT text, text_hash FROM paper_examples WHERE card_id = ? AND is_deleted = 0').all(survivorId);
    const seenHash = new Set(survivorEx.map((e) => String(e.text_hash || '') || String(ensureHash(e.text || ''))));
    for (const dupId of dupIds) {
      let exs = [];
      try { exs = db.prepare('SELECT * FROM paper_examples WHERE card_id = ? AND is_deleted = 0').all(dupId); } catch { exs = []; }
      for (const ex of exs) {
        const hash = String(ex.text_hash || '') || String(ensureHash(ex.text || ''));
        const hasPrimary = db.prepare('SELECT id FROM paper_examples WHERE card_id = ? AND is_primary = 1 AND is_deleted = 0').get(survivorId);
        if (hash && seenHash.has(hash)) continue;
        seenHash.add(hash);
        try {
          db.prepare('UPDATE paper_examples SET card_id = ?, is_primary = ?, updated_at = ? WHERE id = ?')
            .run(survivorId, hasPrimary ? 0 : (ex.is_primary ? 1 : 0), now, ex.id);
        } catch { /* ignore */ }
      }
      // 复习记录 / 错题本 / 会话 / 分类历史 改挂幸存卡
      try { db.prepare('UPDATE translation_reviews SET card_id = ? WHERE card_id = ?').run(survivorId, dupId); } catch { /* ignore */ }
      try {
        const wb = db.prepare('SELECT wrong_count, last_wrong_at FROM translation_wrong_book WHERE card_id = ?').get(dupId);
        if (wb) {
          const cur = db.prepare('SELECT wrong_count FROM translation_wrong_book WHERE card_id = ?').get(survivorId);
          if (cur) {
            db.prepare('UPDATE translation_wrong_book SET wrong_count = wrong_count + ?, last_wrong_at = COALESCE(last_wrong_at, ?) WHERE card_id = ?')
              .run(Number(wb.wrong_count) || 0, wb.last_wrong_at || now, survivorId);
            db.prepare('DELETE FROM translation_wrong_book WHERE card_id = ?').run(dupId);
          } else {
            db.prepare('UPDATE translation_wrong_book SET card_id = ? WHERE card_id = ?').run(survivorId, dupId);
          }
        }
      } catch { /* ignore */ }
      try { db.prepare('UPDATE card_sessions SET card_id = ? WHERE card_id = ?').run(survivorId, dupId); } catch { /* ignore */ }
      try { db.prepare('UPDATE category_history SET card_id = ? WHERE card_id = ?').run(survivorId, dupId); } catch { /* ignore */ }
      // 软删除重复卡
      try { db.prepare('UPDATE translation_cards SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, dupId); } catch { /* ignore */ }
    }
    // 合并推荐表达到幸存卡
    try {
      const surv = db.prepare('SELECT recommendations_json, alternatives_en, tag_list, starred_at, mastered_at FROM translation_cards WHERE id = ?').get(survivorId);
      let recs = parseRecommendations(surv?.recommendations_json);
      const seen = new Set(recs.map((r) => String(r.en || '').toLowerCase()));
      for (const row of dupRows) {
        for (const r of parseRecommendations(row.recommendations_json)) {
          const k = String(r.en || '').toLowerCase();
          if (k && !seen.has(k)) { seen.add(k); recs.push(r); }
        }
      }
      const starred = surv?.starred_at || dupRows.find((r) => r.starred_at)?.starred_at || null;
      const mastered = surv?.mastered_at || dupRows.find((r) => r.mastered_at)?.mastered_at || null;
      db.prepare('UPDATE translation_cards SET recommendations_json = ?, starred_at = ?, mastered_at = ?, updated_at = ? WHERE id = ?')
        .run(recs.length ? JSON.stringify(recs) : null, starred, mastered, now, survivorId);
    } catch { /* ignore */ }
    // 幸存卡补齐这些重复卡所在词库的归属
    for (const deckId of dupDecks) { try { linkImport.run(survivorId, deckId, now); } catch { /* ignore */ } }
  };

  for (const [key, list] of groups) {
    const live = list.filter((r) => !r.deleted_at);
    // 只有一张活卡也允许（它可能已含多个 deck，走链接补齐即可）；重点是 ≥2 张活卡的合并
    if (live.length === 0) continue;
    const decks = [...new Set(live.map((r) => r.deck_id).filter(Boolean))];
    if (live.length >= 2) {
      const score = (r) => (Number(r.state) !== 0 ? 1000 : 0) + (Number(r.reps) || 0) * 10 + (r.answer_en ? 1 : 0);
      const sorted = [...live].sort((a, b) => score(b) - score(a) || String(a.created_at || '').localeCompare(String(b.created_at || '')));
      const survivor = sorted[0];
      const dups = sorted.slice(1);
      mergeInto(survivor.id, dups.map((r) => r.id), decks, dups);
      try { linkOwner.run(survivor.id, survivor.deck_id, 'owner', 0, now); } catch { /* ignore */ }
      for (const deckId of decks) { if (deckId !== survivor.deck_id) { try { linkImport.run(survivor.id, deckId, now); } catch { /* ignore */ } } }
    } else {
      // 单活卡：确保其在所有历史归属词库里可见（同词曾被软删/移动过的情况）
      for (const deckId of decks) { try { linkImport.run(live[0].id, deckId, now); } catch { /* ignore */ } }
    }
  }
}

/**
 * v2 合并迁移（上一期 22 列 + 本期 15 列 + 13 张新表）。
 * 保留本函数名供 doctor / smoke 间接调用；迁移失败直接抛，不吞异常。
 */
function ensureV2(db) {
  return phraseMigrate.migrateV2(db);
}

const CATEGORY_LABELS = { new: '生词', rare: '熟词僻义', writing: '写作词汇', phrase: '词组', mastered: '熟词' };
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
  if (!target) throw new Error('分类必须是 new / rare / writing / phrase / mastered');
  const row = db.prepare('SELECT id, primary_category, categories, mastered_at FROM translation_cards WHERE id = ?').get(id);
  if (!row) throw new Error('卡片不存在');
  const list = serializeCategories(categories || parseCategories(row.categories, row.primary_category), target);
  const now = new Date().toISOString();
  // 熟词与 mastered_at 保持同步：归入「熟词」写入时间戳，离开则清空
  const masteredAt = target === 'mastered' ? (row.mastered_at || now) : null;
  db.transaction(() => {
    db.prepare("UPDATE translation_cards SET primary_category = ?, categories = ?, origin = ?, mastered_at = ?, updated_at = ? WHERE id = ?")
      .run(target, list, source, masteredAt, now, id);
    db.prepare('INSERT INTO category_history (card_id, from_category, to_category, source, changed_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, row.primary_category || 'new', target, source, now);
  })();
  return { success: true, cardId: id, primary: target, categories: parseCategories(list, target), mastered: target === 'mastered' };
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

/**
 * 标记 / 取消「熟词」：写入 mastered_at，并同步 primary_category（熟词 / 原分类）。
 * 熟词不再进入学习与复习队列（getQueue / practice 均按 mastered_at 过滤）。
 */
function setCardMastered({ cardId, mastered } = {}) {
  ensureSchema();
  const db = getDb();
  const id = String(cardId || '').trim();
  if (!id) throw new Error('缺少卡片 id');
  const row = db.prepare('SELECT id, primary_category, categories, mastered_at FROM translation_cards WHERE id = ?').get(id);
  if (!row) throw new Error('卡片不存在');
  const next = mastered === undefined ? !row.mastered_at : Boolean(mastered);
  const now = new Date().toISOString();
  // 取消熟词时，尽量从历史 categories 里还原一个非「熟词」的原分类
  const restored = parseCategories(row.categories, row.primary_category).filter((item) => item !== 'mastered' && item !== 'rare');
  const target = next ? 'mastered' : (restored[0] || 'new');
  const list = serializeCategories(parseCategories(row.categories, row.primary_category), target);
  db.transaction(() => {
    db.prepare('UPDATE translation_cards SET mastered_at = ?, primary_category = ?, categories = ?, updated_at = ? WHERE id = ?')
      .run(next ? (row.mastered_at || now) : null, target, list, now, id);
    db.prepare('INSERT INTO category_history (card_id, from_category, to_category, source, changed_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, row.primary_category || 'new', target, 'user', now);
  })();
  return { success: true, cardId: id, mastered: next, primary: target, categories: parseCategories(list, target) };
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
  const rows = getDb().prepare("SELECT primary_category AS category, COUNT(*) AS count FROM translation_cards WHERE COALESCE(deleted_at, '') = '' GROUP BY primary_category").all();
  const stats = { new: 0, rare: 0, writing: 0, phrase: 0, mastered: 0 };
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

/** 追加一条例句到例句库（按 focus_key + text_hash 去重），供「同词共享卡片」合并多例句。 */
function addExampleRow(db, cardId, text, translation = '') {
  try {
    const examples = require('./english/paper/examples.js');
    examples.attach({ getDb });
    const card = db.prepare('SELECT focus_en FROM translation_cards WHERE id = ?').get(cardId);
    const focus = card?.focus_en || '';
    if (!focus) return { ok: false };
    return examples.upsert({ cardId, focus, example: text, sourceLabel: translation || '', origin: 'import' });
  } catch { return { ok: false }; }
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
  let mergedContent = 0;
  let linkedContent = 0;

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
    // 同词共享同一张卡：导入时按 focus_key 找既有卡，命中则只补内容 + 补词库归属，不再新建重复卡
    const findExisting = db.prepare(`
      SELECT id FROM translation_cards
      WHERE focus_key = ? AND COALESCE(deleted_at, '') = '' AND COALESCE(legacy, 0) = 0
      ORDER BY (COALESCE(state, 0) <> 0) DESC, COALESCE(reps, 0) DESC, created_at ASC LIMIT 1
    `);
    const linkDeck = db.prepare(`INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority, created_at) VALUES (?, ?, 'import', 1, ?)`);
    const sampleRecs = (card) => parseRecommendations(card.recommendations_json);
    // 把导入内容/短语/例句并进既有卡：只补空、只增不覆盖（保留用户手工编辑）
    const mergeIntoExisting = (cardId, item) => {
      const cur = db.prepare('SELECT prompt_zh, answer_en, hint_zh, hint_note, recommendations_json, alternatives_en, accepted_answers, pitfall FROM translation_cards WHERE id = ?').get(cardId);
      if (!cur) return false;
      const recs = sampleRecs(cur);
      const seen = new Set(recs.map((r) => String(r.en || '').toLowerCase()));
      for (const rec of (Array.isArray(item.__recommended) ? item.__recommended : [])) {
        const k = String(rec?.en || '').toLowerCase();
        if (k && !seen.has(k)) { seen.add(k); recs.push({ en: rec.en, zh: rec.zh || '' }); }
      }
      let changed = false;
      const nextExample = !cur.answer_en && item.example_en ? item.example_en : cur.answer_en;
      if (nextExample !== cur.answer_en) changed = true;
      const nextExampleZh = !cur.prompt_zh && item.context_zh ? item.context_zh : cur.prompt_zh;
      const nextHint = !cur.hint_zh && item.hint_zh ? item.hint_zh : cur.hint_zh;
      const nextRecs = JSON.stringify(recs.map((r) => ({ en: r.en, zh: r.zh || '' })));
      if (nextRecs !== JSON.stringify(sampleRecs(cur))) changed = true;
      if (changed) {
        db.prepare('UPDATE translation_cards SET prompt_zh = ?, answer_en = ?, hint_zh = ?, recommendations_json = ?, updated_at = ? WHERE id = ?')
          .run(nextExampleZh, nextExample, nextHint, recs.length ? nextRecs : cur.recommendations_json, now.toISOString(), cardId);
        // 新例句入库（去重），供「观看单词」多例句列表
        if (nextExample !== cur.answer_en && item.example_en) {
          try { addExampleRow(db, cardId, item.example_en, item.context_zh); } catch { /* ignore */ }
        }
      }
      return changed;
    };

    for (const item of readyItems) {
      const focus = String(item.focus_en || '');
      const lemmaKey = (normalizeVariant(focus).slice(0, 120) || normalizeVariant(item.example_en).slice(0, 120) || focus);
      const focusKey = lemmaKey.toLowerCase();
      // ① 已有同词卡：并入内容 + 补词库归属
      const dup = focusKey ? findExisting.get(focusKey) : null;
      if (dup && dup.id) {
        const didMerge = mergeIntoExisting(dup.id, item);
        linkDeck.run(dup.id, deckId, now.toISOString());
        skipped += 1;
        linkedContent += 1;
        if (didMerge) mergedContent += 1;
        continue;
      }
      // ② 新词：正常插入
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
      const updated = updateFocus.run(
        focus, item.focus_blocks, item.accepted_answers, item.hint_zh, item.hint_note,
        item.tag_list, item.focus_type, item.extract_version, item.confidence,
        lemmaKey, focus, filePath, now.toISOString(), id,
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
    mergedContent,
    linkedContent,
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
      SELECT id, deleted_at FROM translation_cards WHERE deck_id = ? AND prompt_zh = ? AND answer_en = ?
    `).get(deckId, promptZh, example);
    // 命中唯一约束的既可能是「同词不同出处」的去重，也可能是曾被删除的卡：后者要复活，否则词库永远看不到
    if (row?.id && row.deleted_at) {
      db.prepare('UPDATE translation_cards SET deleted_at = NULL, updated_at = ? WHERE id = ?').run(nowIso, row.id);
    }
    return { success: true, cardId: row?.id || '', duplicate: true, deck: { id: deckId, name, subject } };
  }
  return { success: true, cardId, duplicate: false, deck: { id: deckId, name, subject } };
}

/**
 * 编辑词库卡片：单词/lemma 只读；允许改释义、例句、来源、分类、避坑。
 * 不改 due_at/复习状态；例句改动同步主例句，冲突时只改卡片快照。
 */
/**
 * 规范化音标输入：接受 "/ˈwɜːd/ /wɝːd/"、无斜杠、带多余空白等写法。
 * 规则：去首尾空白→把每一段（按空白/中点分隔）各自包成 /…/；空串返回 ''。
 */
function normalizePron(value) {
  const raw = String(value || '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  // 已经带斜杠的多段（英/美）逐段清理空壳斜杠后重组
  const parts = raw.split(/\s*[·/]\s*/).map((item) => item.replace(/[/]/g, '').trim()).filter(Boolean);
  if (!parts.length) return '';
  return parts.map((p) => `/${p}/`).slice(0, 2).join(' ').slice(0, 60);
}

function updateCard({
  cardId, hintZh, exampleZh, exampleEn, sourceRef, category, note,
  pron, tag, acceptedAnswers, hintNote, displayEn,
} = {}) {
  ensureSchema();
  const db = getDb();
  const row = db.prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE id = ? AND COALESCE(deleted_at, '') = ''
  `).get(String(cardId || ''));
  if (!row) return { ok: false, code: 'E-REV-404', message: '卡片不存在' };
  // tag_list 不在 CARD_COLUMNS 里（避免污染卡片列表对象），编辑标签时单独取原值
  const rowTagList = (() => {
    try { return db.prepare('SELECT tag_list FROM translation_cards WHERE id = ?').get(row.id)?.tag_list || null; }
    catch { return null; }
  })();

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
  // —— 新增可编辑字段：undefined = 保持原值（沿用既有「只改显式传入项」的语义，避免误覆盖）——
  // 音标：观看页/小测题面读取 pron，编辑后可即时生效（统一成 /.../ 包裹，空则清空）
  const nextPron = pron === undefined
    ? (row.pron || null)
    : (normalizePron(pron) || null);
  // 标签：tag 是主标签，tag_list 承载多标签（词库第一栏/筛选按 tag_list 展开）
  const nextTag = tag === undefined ? row.tag : (String(tag || '').trim().slice(0, 40) || null);
  // 近义答案 accepted_answers：仅作记忆参考，不参与语音听写小测判分（小测只认听到的原词）。只收短条目
  const nextAccepted = acceptedAnswers === undefined
    ? row.accepted_answers
    : JSON.stringify(
      (Array.isArray(acceptedAnswers) ? acceptedAnswers : String(acceptedAnswers || '').split(/[,，/]/))
        .map((item) => String(item || '').trim())
        .filter((item) => item && item.length <= 60 && item.toLowerCase() !== String(row.focus_en || '').toLowerCase())
        .slice(0, 12),
    );
  // 释义补充 hint_note：记忆树/分类里作为辅助说明
  const nextHintNote = hintNote === undefined
    ? row.hint_note
    : (String(hintNote || '').trim().slice(0, 200) || null);
  // 展示形 display_en：卡片/列表/移动端优先显示这个（大小写、连字符等），空则回退 focus_en
  const nextDisplayEn = displayEn === undefined
    ? row.display_en
    : (String(displayEn || '').trim().slice(0, 80) || null);
  const now = new Date().toISOString();

  db.transaction(() => {
    db.prepare(`
      UPDATE translation_cards SET prompt_zh = ?, hint_zh = ?, answer_en = ?, pitfall = ?,
        primary_category = ?, categories = ?, source_ref = ?,
        pron = ?, tag = ?, tag_list = ?, accepted_answers = ?, hint_note = ?, display_en = ?,
        updated_at = ? WHERE id = ?
    `).run(
      sentenceZh, meaning, example,
      note === undefined ? row.pitfall : (String(note || '').trim() || null),
      cat, serializeCategories([cat], cat), source,
      nextPron, nextTag,
      // tag_list：主标签变了就重建（保留其它旧标签），否则不动
      nextTag === row.tag
        ? rowTagList
        : JSON.stringify([...new Set([String(nextTag || '').trim(), ...parseTagList(rowTagList)].filter(Boolean))]),
      nextAccepted, nextHintNote, nextDisplayEn,
      now, row.id,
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
  // 多对多：某词库的「卡片数」= 归属或收录该库的存活卡（不含拓展词）；
  // 新卡/到期也只统计正式卡（拓展词默认不进复习队列，避免数字虚高）。
  return getDb().prepare(`
    SELECT d.*,
      (SELECT COUNT(*) FROM translation_card_decks l JOIN translation_cards c ON c.id = l.card_id
        WHERE l.deck_id = d.id AND COALESCE(c.deleted_at, '') = '' AND COALESCE(c.is_extension, 0) = 0) AS card_count,
      (SELECT COUNT(*) FROM translation_card_decks l JOIN translation_cards c ON c.id = l.card_id
        WHERE l.deck_id = d.id AND c.state = 0 AND COALESCE(c.deleted_at, '') = '' AND COALESCE(c.is_extension, 0) = 0) AS new_count,
      (SELECT COUNT(*) FROM translation_card_decks l JOIN translation_cards c ON c.id = l.card_id
        WHERE l.deck_id = d.id AND c.state <> 0 AND c.due_at <= ? AND COALESCE(c.deleted_at, '') = '' AND COALESCE(c.is_extension, 0) = 0) AS due_count,
      (SELECT COUNT(*) FROM translation_card_decks l JOIN translation_cards c ON c.id = l.card_id
        WHERE l.deck_id = d.id AND COALESCE(c.is_extension, 0) = 1 AND COALESCE(c.deleted_at, '') = '') AS ext_count
    FROM translation_decks d
    ORDER BY d.created_at DESC
  `).all(now);
}

/**
 * 词库第一栏标签：只统计「指定词库」里实际存在的标签（多标签从 tag_list 展开）。
 * 不传 deckId 时退回全局汇总。
 */
function listTags(filters = {}) {
  ensureSchema();
  const db = getDb();
  const deckId = filters && filters.deckId ? String(filters.deckId) : '';
  let where = "COALESCE(c.deleted_at, '') = ''";
  const params = [];
  if (deckId) {
    where += ' AND EXISTS (SELECT 1 FROM translation_card_decks l WHERE l.card_id = c.id AND l.deck_id = ?)';
    params.push(deckId);
  } else if (filters && filters.starred) {
    where += ' AND starred_at IS NOT NULL';
  }
  const rows = db.prepare(`SELECT c.tag, c.tag_list FROM translation_cards c WHERE ${where}`).all(...params);
  const counts = new Map();
  for (const row of rows) {
    const tags = new Set(parseTagList(row.tag_list));
    if (row.tag) tags.add(String(row.tag));
    for (const item of tags) {
      const key = String(item || '').trim();
      if (!key) continue;
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

const CARD_COLUMNS = `id, deck_id, subject, source_no, prompt_zh, answer_en, tag, trigger_zh,
  pattern_en, alternatives_en, pitfall, state, due_at, stability, difficulty, elapsed_days,
  scheduled_days, reps, lapses, last_review_at, created_at, updated_at,
  primary_category, categories, origin, source_type,
  focus_en, focus_blocks, accepted_answers, hint_zh, hint_note, focus_type, card_kind,
  extraction_status, legacy, extract_version, recommendations_json, starred_at, mastered_at, source_ref, display_en, pron,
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
    mastered: Boolean(row.mastered_at) || row.primary_category === 'mastered',
    isExtension: Boolean(row.is_extension),
    is_extension: Boolean(row.is_extension),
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
  if (filters.deckId) {
    // 多对多：卡片归属（owner）或任一收录（import）该词的词库都算「在本词库」；
    // 兜底 deck_id = ? 覆盖尚未补链接的极少数卡（如扩展词运行期直接插入）。
    clauses.push('(deck_id = ? OR EXISTS (SELECT 1 FROM translation_card_decks l WHERE l.card_id = translation_cards.id AND l.deck_id = ?))');
    params.push(filters.deckId, filters.deckId);
  }
  if (filters.tag) {
    // 多标签：tag 主标签命中，或 tag_list（JSON 数组）包含该标签
    clauses.push('(tag = ? OR (tag_list IS NOT NULL AND tag_list LIKE ?))');
    params.push(filters.tag, `%${JSON.stringify(String(filters.tag))}%`);
  }
  if (filters.category) { clauses.push('primary_category = ?'); params.push(filters.category); }
  if (filters.subject) { clauses.push('subject = ?'); params.push(filters.subject); }
  if (filters.extensions === 'exclude') clauses.push('COALESCE(is_extension, 0) = 0');
  else if (filters.extensions === 'only') clauses.push('COALESCE(is_extension, 0) = 1');
  if (filters.keyword) {
    clauses.push('(focus_en LIKE ? OR hint_zh LIKE ? OR prompt_zh LIKE ? OR tag LIKE ?)');
    const like = `%${String(filters.keyword).trim()}%`;
    params.push(like, like, like, like);
  }
  if (filters.wrongOnly) clauses.push('id IN (SELECT card_id FROM translation_wrong_book WHERE resolved_at IS NULL)');
  if (filters.starred) clauses.push('starred_at IS NOT NULL');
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
  const baseWhere = "COALESCE(legacy, 0) = 0 AND COALESCE(deleted_at, '') = '' AND COALESCE(mastered_at, '') = '' AND COALESCE(primary_category, '') <> 'mastered' AND COALESCE(is_extension, 0) = 0";
  const due = db.prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE state <> 0 AND due_at <= ? AND ${baseWhere}
    ORDER BY due_at ASC, source_no ASC
    LIMIT 200
  `).all(now);
  const fresh = db.prepare(`
    SELECT ${CARD_COLUMNS} FROM translation_cards
    WHERE state = 0 AND ${baseWhere}
    ORDER BY deck_id ASC, source_no ASC, created_at ASC
    LIMIT ?
  `).all(newLimit);
  const merged = [
    ...due.map((card) => ({ ...card, queueKind: 'due' })),
    ...fresh.map((card) => ({ ...card, queueKind: 'new' })),
  ];

  // 分类复习池：写作词（词组 + 写作词汇，默写）与阅读词（生词，中英匹配）。
  // 各自「到期优先、再补新词」，并分别限额，供两段式复习按数量取用。
  const writingLimit = Math.min(Math.max(Number(options.writingLimit) || 0, 0), 200);
  const readingLimit = Math.min(Math.max(Number(options.readingLimit) || 0, 0), 200);
  const buildPool = (categories, limit) => {
    if (!limit || !categories.length) return [];
    const marks = categories.map(() => '?').join(',');
    const dueRows = db.prepare(`
      SELECT ${CARD_COLUMNS} FROM translation_cards
      WHERE state <> 0 AND due_at <= ? AND ${baseWhere} AND primary_category IN (${marks})
      ORDER BY due_at ASC, source_no ASC
      LIMIT ?
    `).all(now, ...categories, limit);
    const remain = limit - dueRows.length;
    const freshRows = remain > 0 ? db.prepare(`
      SELECT ${CARD_COLUMNS} FROM translation_cards
      WHERE state = 0 AND ${baseWhere} AND primary_category IN (${marks})
      ORDER BY deck_id ASC, source_no ASC, created_at ASC
      LIMIT ?
    `).all(...categories, remain) : [];
    return [
      ...dueRows.map((card) => ({ ...card, queueKind: 'due' })),
      ...freshRows.map((card) => ({ ...card, queueKind: 'new' })),
    ];
  };
  const writingCards = writingLimit ? decorateCards(buildPool(['writing', 'phrase'], writingLimit)) : [];
  const readingCards = readingLimit ? decorateCards(buildPool(['new'], readingLimit)) : [];
  const categoryAvailable = (categories) => {
    const marks = categories.map(() => '?').join(',');
    return db.prepare(`
      SELECT COUNT(*) AS n FROM translation_cards
      WHERE ${baseWhere} AND primary_category IN (${marks})
    `).get(...categories).n;
  };

  return {
    cards: decorateCards(merged),
    writingCards,
    readingCards,
    counts: {
      due: db.prepare(`SELECT COUNT(*) AS n FROM translation_cards WHERE state <> 0 AND due_at <= ? AND ${baseWhere}`).get(now).n,
      new: db.prepare(`SELECT COUNT(*) AS n FROM translation_cards WHERE state = 0 AND ${baseWhere}`).get().n,
      newLimit,
      writingAvailable: categoryAvailable(['writing', 'phrase']),
      readingAvailable: categoryAvailable(['new']),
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
    'COALESCE(legacy, 0) = 0', 'deleted_at IS NULL',
    'focus_en IS NOT NULL', "focus_en <> ''", "extraction_status = 'ready'",
  ];
  const params = [];
  if (deckId) {
    clauses.push('(deck_id = ? OR EXISTS (SELECT 1 FROM translation_card_decks l WHERE l.card_id = translation_cards.id AND l.deck_id = ?))');
    params.push(deckId, deckId);
  }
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
    ORDER BY CASE WHEN deck_id = ? OR EXISTS (SELECT 1 FROM translation_card_decks l WHERE l.card_id = translation_cards.id AND l.deck_id = ?) THEN 0 ELSE 1 END, id
    LIMIT ?
  `).all(String(cardId || ''), String(deckId || ''), String(deckId || ''), Math.min(Math.max(Number(limit) || 300, 1), 500));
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
    WHERE COALESCE(deleted_at, '') = ''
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
  const starred = db.prepare("SELECT COUNT(*) AS n FROM translation_cards WHERE starred_at IS NOT NULL AND COALESCE(deleted_at, '') = ''").get().n;
  const mastered = db.prepare("SELECT COUNT(*) AS n FROM translation_cards WHERE COALESCE(mastered_at, '') <> '' AND COALESCE(deleted_at, '') = ''").get().n;
  const sessions = db.prepare(`
    SELECT COUNT(*) AS n FROM card_sessions
    WHERE session_completed = 1 AND date(closed_at, 'localtime') = date('now', 'localtime')
  `).get();
  // 练习记录表在不同功能线下结构不同（英语练习版含 is_completed/is_skipped/day，试卷版没有）；
  // 老库结构不匹配时练习统计降级为 0，避免整个「学习看板」因单条统计报错而加载失败。
  let practice = { actions: 0, completed: 0, skipped: 0 };
  try {
    practice = db.prepare(`
      SELECT COUNT(*) AS actions,
        SUM(CASE WHEN is_completed = 1 THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN is_skipped = 1 THEN 1 ELSE 0 END) AS skipped
      FROM practice_records WHERE day = ?
    `).get(new Date().toISOString().slice(0, 10)) || practice;
  } catch { /* 结构不匹配则保持 0 */ }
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
    masteredCount: mastered || 0,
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

  // 同一轮小测里，只有首次真实写错才累加错词本次数；之后的补答（无论对错）不再累加。
  const countWrong = input.countWrong !== false;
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
      // 本轮已记过一次真实错误：保留错题记录（未解决），但不重复累加错误次数。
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
    // 删词即解除标记：把该卡在真题卷/写作里留下的标记一并软删除（阅读↔写作互不越界，只删本卡关联的）
    try {
      db.prepare('UPDATE paper_marks SET is_deleted = 1, card_id = NULL, updated_at = ? WHERE card_id = ?').run(now, id);
    } catch {
      db.prepare('UPDATE paper_marks SET card_id = NULL WHERE card_id = ?').run(id);
    }
    try {
      db.prepare('UPDATE writing_marks SET is_deleted = 1, updated_at = ? WHERE card_id = ?').run(now, id);
    } catch {
      /* 旧库无 writing_marks 时忽略 */
    }
  })();
  return { ok: true, cardId: id };
}

/** 右键删除词库：写作词汇 / 阅读词汇 / 积累本受保护不可删。
 *  多对多下：只把卡片从本词库解除关联；仅当某词不再属于任何词库时才真正软删除该卡（连同例句/标记）。 */
function deleteDeck({ deckId } = {}) {
  ensureSchema();
  const db = getDb();
  const id = String(deckId || '');
  const deck = db.prepare('SELECT id, name FROM translation_decks WHERE id = ?').get(id);
  if (!deck) return { ok: false, code: 'E-DECK-404', message: '词库不存在' };
  if (PROTECTED_DECK_NAMES.has(deck.name)) {
    return { ok: false, code: 'E-DECK-403', message: `「${deck.name}」为固定词库，不可删除` };
  }
  const now = new Date().toISOString();
  let removed = 0;   // 彻底删除（不再属于任何词库）的卡
  let detached = 0;  // 仅从本词库移除、仍属其它词库的卡
  db.transaction(() => {
    const linked = db.prepare('SELECT DISTINCT card_id AS id FROM translation_card_decks WHERE deck_id = ?').all(id);
    const ids = new Set(linked.map((row) => row.id));
    // 兜底：deck_id 指向本库但尚未建链接的卡
    for (const row of db.prepare('SELECT id FROM translation_cards WHERE deck_id = ?').all(id)) ids.add(row.id);
    for (const cardId of ids) {
      const other = db.prepare('SELECT COUNT(*) AS n FROM translation_card_decks WHERE card_id = ? AND deck_id <> ?').get(cardId, id).n;
      if (other > 0) {
        db.prepare('DELETE FROM translation_card_decks WHERE card_id = ? AND deck_id = ?').run(cardId, id);
        // 若卡片归属（owner deck_id）就是本库，改指向它仍在的另一个词库
        const owner = db.prepare('SELECT deck_id FROM translation_cards WHERE id = ?').get(cardId);
        if (owner && owner.deck_id === id) {
          const otherDeck = db.prepare('SELECT deck_id FROM translation_card_decks WHERE card_id = ? AND deck_id <> ? LIMIT 1').get(cardId, id);
          if (otherDeck) db.prepare('UPDATE translation_cards SET deck_id = ?, updated_at = ? WHERE id = ?').run(otherDeck.deck_id, now, cardId);
        }
        detached += 1;
      } else {
        db.prepare('UPDATE translation_cards SET deleted_at = ?, updated_at = ? WHERE id = ?').run(now, now, cardId);
        try { db.prepare('UPDATE paper_examples SET is_deleted = 1, updated_at = ? WHERE card_id = ?').run(now, cardId); } catch { /* ignore */ }
        try { db.prepare('UPDATE paper_marks SET is_deleted = 1, card_id = NULL, updated_at = ? WHERE card_id = ?').run(now, cardId); } catch { /* ignore */ }
        try { db.prepare('UPDATE writing_marks SET is_deleted = 1, updated_at = ? WHERE card_id = ?').run(now, cardId); } catch { /* ignore */ }
        removed += 1;
      }
    }
    db.prepare('DELETE FROM translation_card_decks WHERE deck_id = ?').run(id);
    try { db.prepare('UPDATE paper_documents SET deck_id = NULL, updated_at = ? WHERE deck_id = ?').run(now, id); } catch { /* ignore */ }
    db.prepare('DELETE FROM translation_decks WHERE id = ?').run(id);
  })();
  return { ok: true, deckId: id, name: deck.name, removed, detached };
}

/** 一键导入内置示例词库（新用户零准备试用）：混合单词/短语/例句，自动按同词共享并入既有卡。 */
const SAMPLE_DECK_NAME = '示例词库';
const SAMPLE_ENTRIES = [
  { en: 'abandon', zh: '放弃；抛弃', example: 'They had to abandon the plan due to lack of funds.', exampleZh: '由于资金不足，他们不得不放弃这个计划。', recs: [{ en: 'give up', zh: '放弃' }, { en: 'desert', zh: '遗弃' }] },
  { en: 'accomplish', zh: '完成；实现', example: 'She accomplished all her goals this year.', exampleZh: '她今年实现了所有目标。', recs: [{ en: 'achieve', zh: '达到' }, { en: 'fulfill', zh: '履行；实现' }] },
  { en: 'beneficial', zh: '有益的；有利的', example: 'Regular exercise is beneficial to your health.', exampleZh: '规律锻炼对你的健康有益。', recs: [{ en: 'advantageous', zh: '有利的' }] },
  { en: 'contribute to', zh: '有助于；促成', example: 'Hard work contributes to success.', exampleZh: '努力有助于成功。', recs: [{ en: 'lead to', zh: '导致' }, { en: 'result in', zh: '导致' }] },
  { en: 'in terms of', zh: '就……而言', example: 'In terms of cost, this option is better.', exampleZh: '就成本而言，这个选择更好。', recs: [{ en: 'as for', zh: '至于' }] },
  { en: 'take into account', zh: '考虑到；顾及', example: 'We must take into account the weather.', exampleZh: '我们必须考虑到天气。', recs: [{ en: 'consider', zh: '考虑' }] },
  { en: 'inevitable', zh: '不可避免的', example: 'Change is inevitable in life.', exampleZh: '变化在生活中是不可避免的。', recs: [{ en: 'unavoidable', zh: '不可避免的' }] },
  { en: 'substantial', zh: '大量的；实质的', example: 'They made a substantial profit last quarter.', exampleZh: '他们上季度获得了可观的利润。', recs: [{ en: 'considerable', zh: '相当大的' }] },
];

function importSampleDeck() {
  ensureSchema();
  const db = getDb();
  const subject = '英语';
  const now = new Date();
  const nowIso = now.toISOString();
  const empty = createEmptyCard(now);
  const existing = db.prepare('SELECT id FROM translation_decks WHERE name = ? AND subject = ? ORDER BY created_at DESC LIMIT 1').get(SAMPLE_DECK_NAME, subject);
  const deckId = existing?.id || makeId('trdeck');
  let inserted = 0;
  let duplicate = 0;
  db.transaction(() => {
    if (!existing) {
      db.prepare('INSERT INTO translation_decks (id, name, subject, source_file, created_at, updated_at) VALUES (?,?,?,?,?,?)')
        .run(deckId, SAMPLE_DECK_NAME, subject, 'builtin:sample', nowIso, nowIso);
    }
    const findExisting = db.prepare(`SELECT id FROM translation_cards WHERE focus_key = ? AND COALESCE(deleted_at, '') = '' AND COALESCE(legacy, 0) = 0 LIMIT 1`);
    const linkDeck = db.prepare(`INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority, created_at) VALUES (?, ?, 'import', 1, ?)`);
    for (const entry of SAMPLE_ENTRIES) {
      const focus = entry.en;
      const focusKey = normalizeVariant(focus).toLowerCase();
      const dup = findExisting.get(focusKey);
      if (dup) { linkDeck.run(dup.id, deckId, nowIso); duplicate += 1; continue; }
      const id = makeId('trcard');
      const words = focus.split(/\s+/).filter(Boolean);
      db.prepare(`INSERT INTO translation_cards (
        id, deck_id, subject, source_no, prompt_zh, answer_en, tag, trigger_zh, pattern_en,
        alternatives_en, pitfall, state, due_at, stability, difficulty, elapsed_days, scheduled_days,
        reps, lapses, last_review_at, created_at, updated_at, primary_category, categories, origin,
        recommendations_json, focus_en, focus_blocks, accepted_answers, hint_zh, hint_note, focus_key,
        focus_type, card_kind, legacy, extraction_status, extract_version, ai_confidence, lemma, sense_key,
        headword, source_type, source_ref, tag_list
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,'ready','sample-v1',1,?, 'default',?, 'builtin',?, ?)`)
        .run(
          id, deckId, subject, null, entry.exampleZh || '', entry.example, '示例', null, focus,
          (entry.recs || []).map((r) => r.en).join(' / '), null, empty.state, empty.due.toISOString(),
          empty.stability, empty.difficulty, empty.elapsed_days, empty.scheduled_days, empty.reps, empty.lapses, null,
          nowIso, nowIso, words.length > 1 ? 'phrase' : 'new', JSON.stringify([words.length > 1 ? 'phrase' : 'new']), 'import',
          entry.recs && entry.recs.length ? JSON.stringify(entry.recs) : null,
          focus, JSON.stringify([focus]), '[]', entry.zh, entry.exampleZh || null, focusKey,
          words.length > 1 ? 'phrase' : 'word', words.length > 1 ? 'phrase' : 'word',
          normalizeVariant(focus).slice(0, 120), focus, 'builtin:sample', JSON.stringify(['示例']),
        );
      inserted += 1;
    }
    db.prepare('UPDATE translation_decks SET updated_at = ? WHERE id = ?').run(nowIso, deckId);
  })();
  return { success: true, inserted, duplicate, deck: { id: deckId, name: SAMPLE_DECK_NAME, subject } };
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

/** 批量把卡片「移动到」指定词库：多对多下=把主归属改到目标库（其它库的收录保留）。
 *  若希望「多库同时收录」可另行补充链接；此处保持与旧语义一致（移动=换主库）。 */
function moveCardsToDeck({ cardIds, deckId } = {}) {
  ensureSchema();
  const db = getDb();
  const ids = Array.isArray(cardIds) ? cardIds.filter(Boolean) : [];
  if (!ids.length || !deckId) return { moved: 0 };
  const target = db.prepare('SELECT id FROM translation_decks WHERE id = ?').get(String(deckId));
  if (!target) throw new Error('目标词库不存在');
  const now = new Date().toISOString();
  const stmt = db.prepare('UPDATE translation_cards SET deck_id = ?, updated_at = ? WHERE id = ?');
  const link = db.prepare(`INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority, created_at) VALUES (?, ?, 'owner', 0, ?)`);
  let moved = 0;
  db.transaction(() => {
    for (const cardId of ids) {
      moved += stmt.run(String(deckId), now, String(cardId)).changes;
      link.run(String(cardId), String(deckId), now);
    }
  })();
  return { moved };
}

/** 把一批卡片**追加收录**到某个词库（不动主归属，多库共享同一张卡）。 */
function addCardsToDeck({ cardIds, deckId } = {}) {
  ensureSchema();
  const db = getDb();
  const ids = Array.isArray(cardIds) ? cardIds.filter(Boolean) : [];
  if (!ids.length || !deckId) return { linked: 0 };
  const target = db.prepare('SELECT id FROM translation_decks WHERE id = ?').get(String(deckId));
  if (!target) throw new Error('目标词库不存在');
  const now = new Date().toISOString();
  const link = db.prepare(`INSERT OR IGNORE INTO translation_card_decks (card_id, deck_id, source, priority, created_at) VALUES (?, ?, 'import', 1, ?)`);
  let linked = 0;
  db.transaction(() => {
    for (const cardId of ids) {
      const exists = db.prepare('SELECT 1 FROM translation_card_decks WHERE card_id = ? AND deck_id = ?').get(String(cardId), String(deckId));
      if (!exists) { link.run(String(cardId), String(deckId), now); linked += 1; }
    }
  })();
  return { linked };
}

/** 获取卡片所属的全部词库（供「观看单词」显示归属，及各库筛选）。 */
function cardDecks({ cardId } = {}) {
  ensureSchema();
  const db = getDb();
  const id = String(cardId || '');
  if (!id) return { decks: [] };
  const rows = db.prepare(`
    SELECT d.id, d.name, l.source FROM translation_card_decks l
    JOIN translation_decks d ON d.id = l.deck_id
    WHERE l.card_id = ? ORDER BY CASE l.source WHEN 'owner' THEN 0 ELSE 1 END, d.name
  `).all(id);
  return { decks: rows };
}

/** 重置某张卡的累计错误次数（清零但保留在错词本）。 */
function resetWrongCount({ cardId } = {}) {
  ensureSchema();
  const db = getDb();
  const id = String(cardId || '');
  if (!id) return { ok: false, code: 'E-CARD-400', message: '缺少卡片 id' };
  const row = db.prepare('SELECT card_id FROM translation_wrong_book WHERE card_id = ?').get(id);
  if (!row) return { ok: false, code: 'E-CARD-404', message: '该卡不在错词本中' };
  db.prepare('UPDATE translation_wrong_book SET wrong_count = 0, last_wrong_at = ? WHERE card_id = ?').run(new Date().toISOString(), id);
  return { ok: true, cardId: id, wrongCount: 0 };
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
    const cardIds = db.prepare(`SELECT DISTINCT card_id AS id FROM translation_card_decks WHERE deck_id IN (${placeholders})`).all(...ids).map((r) => r.id);
    for (const cid of cardIds) {
      const other = db.prepare(`SELECT COUNT(*) AS n FROM translation_card_decks WHERE card_id = ? AND deck_id NOT IN (${placeholders})`).get(cid, ...ids).n;
      if (other > 0) continue; // 仍属其它科目词库，保留
      db.prepare('DELETE FROM translation_reviews WHERE card_id = ?').run(cid);
      db.prepare('DELETE FROM translation_wrong_book WHERE card_id = ?').run(cid);
      try { db.prepare('DELETE FROM paper_examples WHERE card_id = ?').run(cid); } catch { /* ignore */ }
      removed += db.prepare('DELETE FROM translation_cards WHERE id = ?').run(cid).changes;
    }
    db.prepare(`DELETE FROM translation_card_decks WHERE deck_id IN (${placeholders})`).run(...ids);
    db.prepare(`DELETE FROM translation_decks WHERE id IN (${placeholders})`).run(...ids);
  })();
  return { success: true, removed };
}

/**
 * 学习看板聚合：近 N 天的复习、评级、掌握度、间隔正确率与打卡情况一次算好喂给前端。
 * 前端 StudyStats（TranslationReview.jsx）依赖该结构；此前缺少该实现导致「学习看板」整体报错。
 */
function getStudyOverview({ days = 14 } = {}) {
  ensureSchema();
  const db = getDb();
  const span = Math.max(1, Math.min(90, Number(days) || 14));

  const pad = (n) => String(n).padStart(2, '0');
  const dayStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = new Date();
  const dayList = [];
  for (let i = span - 1; i >= 0; i -= 1) {
    dayList.push(dayStr(new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)));
  }
  const startDay = dayList[0];

  // 每日复习：次数 + 答对次数
  const reviewRows = db.prepare(`
    SELECT date(reviewed_at, 'localtime') AS day,
      COUNT(*) AS reviewed,
      SUM(CASE WHEN correct = 1 THEN 1 ELSE 0 END) AS correct
    FROM translation_reviews
    WHERE date(reviewed_at, 'localtime') >= ?
    GROUP BY day
  `).all(startDay);
  const reviewMap = new Map(reviewRows.map((row) => [row.day, row]));

  // 每日错词：新增（用 last_wrong_at 近似进本时间）/ 解决
  const wrongNewMap = new Map(db.prepare(`
    SELECT date(last_wrong_at, 'localtime') AS day, COUNT(*) AS n
    FROM translation_wrong_book
    WHERE last_wrong_at IS NOT NULL AND date(last_wrong_at, 'localtime') >= ?
    GROUP BY day
  `).all(startDay).map((row) => [row.day, row.n]));
  const wrongResolvedMap = new Map(db.prepare(`
    SELECT date(resolved_at, 'localtime') AS day, COUNT(*) AS n
    FROM translation_wrong_book
    WHERE resolved_at IS NOT NULL AND date(resolved_at, 'localtime') >= ?
    GROUP BY day
  `).all(startDay).map((row) => [row.day, row.n]));

  const daily = dayList.map((day) => {
    const r = reviewMap.get(day);
    return {
      day,
      reviewed: Number(r?.reviewed) || 0,
      correct: Number(r?.correct) || 0,
      wrongNew: wrongNewMap.get(day) || 0,
      wrongResolved: wrongResolvedMap.get(day) || 0,
    };
  });

  const totalReviewed = daily.reduce((sum, item) => sum + item.reviewed, 0);
  const totalCorrect = daily.reduce((sum, item) => sum + item.correct, 0);
  const totals = {
    reviewed: totalReviewed,
    accuracy: totalReviewed ? Math.round((totalCorrect / totalReviewed) * 100) : null,
  };
  const activeDays = daily.filter((item) => item.reviewed > 0).length;
  let longestStreak = 0;
  let run = 0;
  for (const item of daily) {
    if (item.reviewed > 0) { run += 1; longestStreak = Math.max(longestStreak, run); } else run = 0;
  }

  // 掌握度分布（FSRS state 0..3：新卡 / 学习中 / 复习中 / 重学）
  const stateMap = new Map(db.prepare(`
    SELECT state, COUNT(*) AS count FROM translation_cards
    WHERE COALESCE(deleted_at, '') = '' GROUP BY state
  `).all().map((row) => [Number(row.state) || 0, row.count]));
  const states = [0, 1, 2, 3].map((state) => ({ state, count: Number(stateMap.get(state)) || 0 }));

  // 评级分布（近 N 天，rating 1..4）
  const ratingMap = new Map(db.prepare(`
    SELECT rating, COUNT(*) AS count FROM translation_reviews
    WHERE date(reviewed_at, 'localtime') >= ? GROUP BY rating
  `).all(startDay).map((row) => [Number(row.rating), row.count]));
  const ratings = [1, 2, 3, 4].map((rating) => ({ rating, count: Number(ratingMap.get(rating)) || 0 }));

  // 间隔 × 正确率：用「本次 next_due - reviewed_at」估算本次排程间隔，再分桶统计正确率
  const buckets = [
    { key: 'd0_1', label: '≤1 天', min: 0, max: 1 },
    { key: 'd2_3', label: '2–3 天', min: 2, max: 3 },
    { key: 'd4_7', label: '4–7 天', min: 4, max: 7 },
    { key: 'd8_14', label: '8–14 天', min: 8, max: 14 },
    { key: 'd15_30', label: '15–30 天', min: 15, max: 30 },
    { key: 'd30p', label: '30 天以上', min: 31, max: Infinity },
  ].map((bucket) => ({ ...bucket, total: 0, correctCount: 0 }));
  const reviewIntervals = db.prepare(`
    SELECT reviewed_at, next_due_at, correct FROM translation_reviews
    WHERE date(reviewed_at, 'localtime') >= ?
  `).all(startDay);
  for (const row of reviewIntervals) {
    const from = Date.parse(row.reviewed_at);
    const to = Date.parse(row.next_due_at);
    if (!Number.isFinite(from) || !Number.isFinite(to)) continue;
    const daysDiff = Math.max(0, Math.round((to - from) / 86400000));
    const bucket = buckets.find((item) => daysDiff >= item.min && daysDiff <= item.max);
    if (!bucket) continue;
    bucket.total += 1;
    if (row.correct) bucket.correctCount += 1;
  }
  const intervals = buckets.map((bucket) => ({
    key: bucket.key,
    label: bucket.label,
    total: bucket.total,
    accuracy: bucket.total ? Math.round((bucket.correctCount / bucket.total) * 100) : null,
  }));

  // 连续打卡：从今天（今天没复习就从昨天）往回数连续有复习的天数
  const daySet = new Set(db.prepare(`
    SELECT DISTINCT date(reviewed_at, 'localtime') AS day FROM translation_reviews
    ORDER BY day DESC LIMIT 400
  `).all().map((row) => row.day));
  let streak = 0;
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (!daySet.has(dayStr(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (daySet.has(dayStr(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return { days: span, daily, totals, states, ratings, intervals, streak, longestStreak, activeDays };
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
  deleteDeck,
  importSampleDeck,
  appendCardTag,
  ensureSystemDecks,
  moveCardsToDeck,
  addCardsToDeck,
  cardDecks,
  resetWrongCount,
  deriveDisplayForm,
  backfillDisplayForms,
  listDecks,
  listTags,
  listCards,
  listCardsPage,
  getQueue,
  getStats,
  getStudyOverview,
  getCategoryStats,
  aiStatus,
  aiEnrichBatch,
  listCandidates,
  confirmCandidates,
  rebuildLibrary,
  getPracticeCard,
  listPracticeCards,
  listQuizPool,
  countOpenCardSessions,
  abandonSession,
  getPracticeDb: () => getDb(),
  classifyCard,
  setCardCategory,
  setCardStar,
  setCardMastered,
  reclassifyCards,
  gradeAnswer,
  submitReview,
  getWrongBook,
  resetSubject,
};

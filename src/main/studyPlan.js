/**
 * 考研备考待办 / 笔记 / 题库 数据层
 * 与 database.js 共用同一个 better-sqlite3 连接，由 initDatabase() 调用 initStudyPlan(db)。
 */

const { normalizeMath } = require('../shared/mathStyle.js');

let db = null;

const TODO_KINDS = ['vocab', 'essay', 'drill', 'note', 'custom'];
const TODO_STATUS = ['todo', 'doing', 'done', 'skipped'];

function uid() {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function todayStr(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function parseJSON(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed === null ? fallback : parsed;
  } catch {
    return fallback;
  }
}

function stringifyJSON(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ schema */

const DEFAULT_TEMPLATES = [
  {
    title: '英语词汇积累',
    kind: 'vocab',
    // 考研英语按 category=english 入库；旧值 source=xuanci 是行测「言语理解·选词填空」的遗留配置
    config: { category: 'english', subCategory: 'all' },
    target: { unit: 'count', value: 15 },
    sort: 10,
  },
  {
    title: '专业课知识点复盘',
    kind: 'essay',
    config: { subject: 'major' },
    target: { unit: 'count', value: 10 },
    sort: 20,
  },
  {
    title: '考研专项·薄弱考点',
    kind: 'drill',
    config: { mode: 'weak' },
    target: { unit: 'count', value: 30 },
    sort: 30,
  },
  {
    title: '当日复盘笔记',
    kind: 'note',
    config: {},
    target: { unit: 'count', value: 1 },
    sort: 40,
  },
];

function initStudyPlan(database) {
  db = database;

  db.exec(`
    -- 待办模板：用户可增删改停用，不写死
    CREATE TABLE IF NOT EXISTS todo_templates (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'custom',
      config TEXT,
      target TEXT,
      repeat_rule TEXT DEFAULT 'daily',
      sort INTEGER DEFAULT 0,
      enabled INTEGER DEFAULT 1,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 待办实例：每天按模板生成，也可临时插入一次性条目
    CREATE TABLE IF NOT EXISTS todo_instances (
      id TEXT PRIMARY KEY,
      template_id TEXT,
      date TEXT NOT NULL,
      title TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'custom',
      config TEXT,
      target TEXT,
      progress INTEGER DEFAULT 0,
      status TEXT DEFAULT 'todo',
      sort INTEGER DEFAULT 0,
      done_at TEXT,
      meta TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_todo_instances_date ON todo_instances(date);
    CREATE INDEX IF NOT EXISTS idx_todo_instances_kind ON todo_instances(date, kind);

    -- 笔记
    CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY,
      title TEXT DEFAULT '',
      content TEXT NOT NULL DEFAULT '',
      tags TEXT,
      source_type TEXT,
      source_id TEXT,
      source_label TEXT,
      pinned INTEGER DEFAULT 0,
      meta TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_notes_updated ON notes(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notes_source ON notes(source_type, source_id);

    -- 词语库
    CREATE TABLE IF NOT EXISTS vocab (
      id TEXT PRIMARY KEY,
      term TEXT NOT NULL UNIQUE,
      kind TEXT DEFAULT 'chengyu',
      meaning TEXT,
      usage TEXT,
      confusable TEXT,
      examples TEXT,
      source_question_id TEXT,
      tags TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );

    -- 词语复习（SM-2 间隔重复）
    CREATE TABLE IF NOT EXISTS vocab_reviews (
      vocab_id TEXT PRIMARY KEY,
      stage INTEGER DEFAULT 0,
      ease REAL DEFAULT 2.5,
      interval_days INTEGER DEFAULT 0,
      due_at TEXT,
      correct_count INTEGER DEFAULT 0,
      wrong_count INTEGER DEFAULT 0,
      last_review_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_vocab_reviews_due ON vocab_reviews(due_at);

    -- 专业课主观题
    CREATE TABLE IF NOT EXISTS essay_prompts (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      essay_type TEXT DEFAULT 'guina',
      track TEXT DEFAULT 'gongwuyuan',
      province TEXT,
      year INTEGER,
      material TEXT,
      requirement TEXT,
      word_limit INTEGER,
      duration INTEGER,
      reference_answer TEXT,
      scoring_points TEXT,
      source TEXT DEFAULT 'manual',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_essay_prompts_type ON essay_prompts(essay_type);

    -- 专业课主观题作答与批改
    CREATE TABLE IF NOT EXISTS essay_attempts (
      id TEXT PRIMARY KEY,
      prompt_id TEXT NOT NULL,
      answer TEXT NOT NULL DEFAULT '',
      word_count INTEGER DEFAULT 0,
      duration INTEGER DEFAULT 0,
      score REAL,
      max_score REAL,
      review TEXT,
      status TEXT DEFAULT 'draft',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_essay_attempts_prompt ON essay_attempts(prompt_id);
    CREATE INDEX IF NOT EXISTS idx_essay_attempts_created ON essay_attempts(created_at DESC);
  `);

  initNotesSearch();
  ensureNoteMetaColumn();
  seedDefaultTemplates();
  // 科目体系：subjects 表 + 给 notes 等表补 subject_id 列
  require('./subjectManager.js').initSubjects(database);
}

/**
 * AI 助教分类结果存在 notes.meta 里（JSON）。
 * 老库没有这一列，这里做一次幂等迁移。
 */
function ensureNoteMetaColumn() {
  try {
    const columns = db.prepare('PRAGMA table_info(notes)').all().map((row) => row.name);
    if (!columns.includes('meta')) {
      db.exec('ALTER TABLE notes ADD COLUMN meta TEXT');
    }
  } catch (error) {
    console.warn('notes.meta 迁移失败:', error.message);
  }
}

/**
 * 笔记全文检索。中文用 trigram 分词器（SQLite 3.34+），
 * 不可用时退化为 LIKE 查询，searchNotes 会自行判断。
 */
let notesFtsReady = false;

function initNotesSearch() {
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
        title, content, tags,
        content='notes', content_rowid='rowid',
        tokenize="trigram"
      );
      CREATE TRIGGER IF NOT EXISTS notes_ai AFTER INSERT ON notes BEGIN
        INSERT INTO notes_fts(rowid, title, content, tags)
        VALUES (new.rowid, new.title, new.content, new.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS notes_ad AFTER DELETE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, title, content, tags)
        VALUES ('delete', old.rowid, old.title, old.content, old.tags);
      END;
      CREATE TRIGGER IF NOT EXISTS notes_au AFTER UPDATE ON notes BEGIN
        INSERT INTO notes_fts(notes_fts, rowid, title, content, tags)
        VALUES ('delete', old.rowid, old.title, old.content, old.tags);
        INSERT INTO notes_fts(rowid, title, content, tags)
        VALUES (new.rowid, new.title, new.content, new.tags);
      END;
    `);
    const indexed = db.prepare('SELECT COUNT(*) AS c FROM notes_fts').get().c;
    const total = db.prepare('SELECT COUNT(*) AS c FROM notes').get().c;
    if (total > 0 && indexed === 0) {
      db.exec(`INSERT INTO notes_fts(notes_fts) VALUES('rebuild');`);
    }
    notesFtsReady = true;
  } catch (error) {
    console.warn('笔记全文索引不可用，退回 LIKE 搜索:', error.message);
    notesFtsReady = false;
  }
}

function seedDefaultTemplates() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM todo_templates').get().c;
  if (count > 0) return;
  const seeded = db.prepare('SELECT value FROM app_settings WHERE key = ?').get('todo_templates_seeded');
  if (seeded) return;

  const insert = db.prepare(`
    INSERT INTO todo_templates (id, title, kind, config, target, repeat_rule, sort, enabled)
    VALUES (@id, @title, @kind, @config, @target, 'daily', @sort, 1)
  `);
  const run = db.transaction((items) => {
    for (const item of items) {
      insert.run({
        id: uid(),
        title: item.title,
        kind: item.kind,
        config: stringifyJSON(item.config),
        target: stringifyJSON(item.target),
        sort: item.sort,
      });
    }
    db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES ('todo_templates_seeded', '1', CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = CURRENT_TIMESTAMP
    `).run();
  });
  run(DEFAULT_TEMPLATES);
}

/* --------------------------------------------------------------- templates */

function mapTemplate(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    kind: row.kind,
    config: parseJSON(row.config, {}),
    target: parseJSON(row.target, { unit: 'count', value: 1 }),
    repeatRule: row.repeat_rule || 'daily',
    sort: row.sort ?? 0,
    enabled: !!row.enabled,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function getTodoTemplates() {
  return db
    .prepare('SELECT * FROM todo_templates ORDER BY sort ASC, created_at ASC')
    .all()
    .map(mapTemplate);
}

function saveTodoTemplate(input = {}) {
  const kind = TODO_KINDS.includes(input.kind) ? input.kind : 'custom';
  const title = String(input.title || '').trim();
  if (!title) throw new Error('待办标题不能为空');

  const target = input.target && typeof input.target === 'object'
    ? input.target
    : { unit: 'count', value: 1 };

  if (input.id) {
    const exists = db.prepare('SELECT id FROM todo_templates WHERE id = ?').get(input.id);
    if (exists) {
      db.prepare(`
        UPDATE todo_templates
        SET title = @title, kind = @kind, config = @config, target = @target,
            repeat_rule = @repeatRule, sort = @sort, enabled = @enabled,
            updated_at = CURRENT_TIMESTAMP
        WHERE id = @id
      `).run({
        id: input.id,
        title,
        kind,
        config: stringifyJSON(input.config || {}),
        target: stringifyJSON(target),
        repeatRule: input.repeatRule || 'daily',
        sort: Number(input.sort) || 0,
        enabled: input.enabled === false ? 0 : 1,
      });
      return mapTemplate(db.prepare('SELECT * FROM todo_templates WHERE id = ?').get(input.id));
    }
  }

  const id = input.id || uid();
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS s FROM todo_templates').get().s;
  db.prepare(`
    INSERT INTO todo_templates (id, title, kind, config, target, repeat_rule, sort, enabled)
    VALUES (@id, @title, @kind, @config, @target, @repeatRule, @sort, @enabled)
  `).run({
    id,
    title,
    kind,
    config: stringifyJSON(input.config || {}),
    target: stringifyJSON(target),
    repeatRule: input.repeatRule || 'daily',
    sort: Number.isFinite(Number(input.sort)) ? Number(input.sort) : maxSort + 10,
    enabled: input.enabled === false ? 0 : 1,
  });
  return mapTemplate(db.prepare('SELECT * FROM todo_templates WHERE id = ?').get(id));
}

function deleteTodoTemplate(templateId) {
  if (!templateId) return { success: false };
  const run = db.transaction(() => {
    db.prepare('DELETE FROM todo_templates WHERE id = ?').run(templateId);
    // 未完成的今日实例一并撤掉，已完成的保留为历史
    db.prepare(`
      DELETE FROM todo_instances
      WHERE template_id = ? AND status IN ('todo', 'doing')
    `).run(templateId);
  });
  run();
  return { success: true };
}

function reorderTodoTemplates(ids = []) {
  if (!Array.isArray(ids) || !ids.length) return { success: false };
  const update = db.prepare('UPDATE todo_templates SET sort = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?');
  const run = db.transaction(() => {
    ids.forEach((id, index) => update.run((index + 1) * 10, id));
  });
  run();
  return { success: true };
}

/* --------------------------------------------------------------- instances */

function shouldRunOnDate(repeatRule, dateStr) {
  const rule = String(repeatRule || 'daily');
  if (rule === 'daily') return true;
  const day = new Date(`${dateStr}T00:00:00`).getDay(); // 0=周日
  if (rule === 'weekdays') return day >= 1 && day <= 5;
  if (rule.startsWith('weekly:')) {
    const days = rule
      .slice(7)
      .split(',')
      .map((n) => Number(n.trim()))
      .filter((n) => Number.isFinite(n));
    return days.includes(day);
  }
  return true;
}

function mapInstance(row) {
  if (!row) return null;
  const target = parseJSON(row.target, { unit: 'count', value: 1 });
  const targetValue = Number(target?.value) || 0;
  const progress = Number(row.progress) || 0;
  return {
    id: row.id,
    templateId: row.template_id,
    date: row.date,
    title: row.title,
    kind: row.kind,
    config: parseJSON(row.config, {}),
    target,
    progress,
    percent: targetValue > 0 ? Math.min(100, Math.round((progress / targetValue) * 100)) : (row.status === 'done' ? 100 : 0),
    status: row.status,
    sort: row.sort ?? 0,
    doneAt: row.done_at,
    meta: parseJSON(row.meta, {}),
    createdAt: row.created_at,
  };
}

/** 按模板补齐某天的待办实例（幂等） */
function ensureDailyTodos(dateStr = todayStr()) {
  const date = String(dateStr).slice(0, 10);
  const templates = db
    .prepare('SELECT * FROM todo_templates WHERE enabled = 1 ORDER BY sort ASC, created_at ASC')
    .all();

  const existing = new Set(
    db
      .prepare('SELECT template_id FROM todo_instances WHERE date = ? AND template_id IS NOT NULL')
      .all(date)
      .map((row) => row.template_id)
  );

  const insert = db.prepare(`
    INSERT INTO todo_instances (id, template_id, date, title, kind, config, target, progress, status, sort)
    VALUES (@id, @templateId, @date, @title, @kind, @config, @target, 0, 'todo', @sort)
  `);

  const run = db.transaction(() => {
    for (const tpl of templates) {
      if (existing.has(tpl.id)) continue;
      if (!shouldRunOnDate(tpl.repeat_rule, date)) continue;
      insert.run({
        id: uid(),
        templateId: tpl.id,
        date,
        title: tpl.title,
        kind: tpl.kind,
        config: tpl.config,
        target: tpl.target,
        sort: tpl.sort ?? 0,
      });
    }
  });
  run();
  return date;
}

function getDailyTodos(dateStr = todayStr()) {
  const date = ensureDailyTodos(dateStr);
  const items = db
    .prepare('SELECT * FROM todo_instances WHERE date = ? ORDER BY sort ASC, created_at ASC')
    .all(date)
    .map(mapInstance);

  const done = items.filter((item) => item.status === 'done').length;
  const skipped = items.filter((item) => item.status === 'skipped').length;
  const active = items.length - skipped;

  return {
    date,
    items,
    summary: {
      total: items.length,
      active,
      done,
      skipped,
      percent: active > 0 ? Math.round((done / active) * 100) : 0,
      allDone: active > 0 && done === active,
    },
    overdue: getOverdueTodos(date),
  };
}

/** 昨天及更早未完成的待办（最多回看 7 天），用于首页「欠账」提示 */
function getOverdueTodos(dateStr = todayStr(), lookbackDays = 7) {
  const date = String(dateStr).slice(0, 10);
  const from = new Date(`${date}T00:00:00`);
  from.setDate(from.getDate() - lookbackDays);
  return db
    .prepare(`
      SELECT * FROM todo_instances
      WHERE date < ? AND date >= ? AND status IN ('todo', 'doing')
      ORDER BY date DESC, sort ASC
    `)
    .all(date, todayStr(from))
    .map(mapInstance);
}

/** 临时插入一条只属于某天的待办（不建模板） */
function addTodoInstance(input = {}) {
  const date = String(input.date || todayStr()).slice(0, 10);
  const title = String(input.title || '').trim();
  if (!title) throw new Error('待办标题不能为空');
  const id = uid();
  const maxSort = db.prepare('SELECT COALESCE(MAX(sort), 0) AS s FROM todo_instances WHERE date = ?').get(date).s;
  db.prepare(`
    INSERT INTO todo_instances (id, template_id, date, title, kind, config, target, progress, status, sort)
    VALUES (@id, NULL, @date, @title, @kind, @config, @target, 0, 'todo', @sort)
  `).run({
    id,
    date,
    title,
    kind: TODO_KINDS.includes(input.kind) ? input.kind : 'custom',
    config: stringifyJSON(input.config || {}),
    target: stringifyJSON(input.target || { unit: 'count', value: 1 }),
    sort: maxSort + 10,
  });
  return mapInstance(db.prepare('SELECT * FROM todo_instances WHERE id = ?').get(id));
}

function updateTodoInstance(input = {}) {
  const { id } = input;
  if (!id) throw new Error('缺少待办 id');
  const row = db.prepare('SELECT * FROM todo_instances WHERE id = ?').get(id);
  if (!row) throw new Error('待办不存在');

  // 助教改计划时可能会同时改目标量；没传 target 就保持原值
  const target = input.target && typeof input.target === 'object'
    ? { unit: String(input.target.unit || 'count'), value: Math.max(1, Number(input.target.value) || 1) }
    : parseJSON(row.target, { unit: 'count', value: 1 });
  const targetValue = Number(target?.value) || 0;

  let progress = row.progress;
  if (Number.isFinite(Number(input.progress))) progress = Math.max(0, Number(input.progress));

  let status = TODO_STATUS.includes(input.status) ? input.status : row.status;
  // 进度达标自动完成；未达标又被回退则退回进行中
  if (input.status === undefined && targetValue > 0) {
    if (progress >= targetValue) status = 'done';
    else if (progress > 0) status = 'doing';
    else status = row.status === 'skipped' ? 'skipped' : 'todo';
  }
  if (status === 'done' && targetValue > 0 && progress < targetValue) progress = targetValue;

  db.prepare(`
    UPDATE todo_instances
    SET title = @title, progress = @progress, status = @status,
        target = @target,
        meta = @meta,
        done_at = CASE WHEN @status = 'done' THEN COALESCE(done_at, CURRENT_TIMESTAMP) ELSE NULL END
    WHERE id = @id
  `).run({
    id,
    title: input.title !== undefined ? String(input.title).trim() || row.title : row.title,
    progress,
    status,
    target: stringifyJSON(target),
    meta: input.meta !== undefined ? stringifyJSON(input.meta) : row.meta,
  });

  return mapInstance(db.prepare('SELECT * FROM todo_instances WHERE id = ?').get(id));
}

function deleteTodoInstance(id) {
  if (!id) return { success: false };
  db.prepare('DELETE FROM todo_instances WHERE id = ?').run(id);
  return { success: true };
}

/**
 * 业务侧回写进度：刷题 / 背词 / 专业课主观题 / 记笔记 完成后调用。
 * 一次业务只累加一条目标待办（DEF-013）：
 *   ① 显式 hint.todoInstanceId（须属当天且未完成）
 *   ② 模板匹配（templateId，或 config/target/meta 中的 subjectId / subCategory）
 *   ③ 同 kind 中 sort 最小且未完成
 */
function resolveTodoTarget(kind, hint = {}, date = todayStr()) {
  const rows = db
    .prepare(`
      SELECT * FROM todo_instances
      WHERE date = ? AND kind = ? AND status IN ('todo', 'doing')
      ORDER BY sort ASC, created_at ASC
    `)
    .all(date, kind);
  if (!rows.length) return null;

  if (hint?.todoInstanceId) {
    const explicit = rows.find((row) => row.id === hint.todoInstanceId);
    if (explicit) return explicit;
  }

  if (hint?.templateId) {
    const byTemplate = rows.find((row) => row.template_id === hint.templateId);
    if (byTemplate) return byTemplate;
  }

  const containsHint = (row) => {
    const text = `${row.config || ''} ${row.target || ''} ${row.meta || ''}`;
    if (hint?.subjectId && !text.includes(String(hint.subjectId))) return false;
    if (hint?.subCategory && !text.includes(String(hint.subCategory))) return false;
    return Boolean(hint?.subjectId || hint?.subCategory);
  };
  if (hint?.subjectId || hint?.subCategory) {
    const matched = rows.find(containsHint);
    if (matched) return matched;
  }

  return rows[0] || null;
}

function bumpTodoProgress(kind, amount = 1, hintOrDate = {}, maybeDate) {
  if (!TODO_KINDS.includes(kind) || !Number.isFinite(Number(amount))) return { updated: 0 };
  // 兼容旧调用：第三个参数可能是日期字符串
  const hint = hintOrDate && typeof hintOrDate === 'object' ? hintOrDate : {};
  const date = typeof hintOrDate === 'string' ? hintOrDate : (maybeDate || todayStr());
  ensureDailyTodos(date);
  const target = resolveTodoTarget(kind, hint, date);
  if (!target) return { updated: 0, instanceId: null, date };
  updateTodoInstance({
    id: target.id,
    progress: (Number(target.progress) || 0) + Number(amount),
  });
  return { updated: 1, instanceId: target.id, date };
}

/** 顺延过期待办到今天 */
function carryOverTodos(ids = [], dateStr = todayStr()) {
  const date = ensureDailyTodos(dateStr);
  const list = Array.isArray(ids) && ids.length
    ? ids
    : getOverdueTodos(date).map((item) => item.id);
  if (!list.length) return { moved: 0 };

  const findToday = db.prepare(`
    SELECT * FROM todo_instances
    WHERE date = ? AND template_id IS NOT NULL AND template_id = ?
    LIMIT 1
  `);
  const move = db.prepare("UPDATE todo_instances SET date = ? WHERE id = ? AND status IN ('todo', 'doing')");
  const drop = db.prepare('DELETE FROM todo_instances WHERE id = ?');
  // 循环外只预编译一次，避免每个 id 都重新 prepare
  const getRow = db.prepare('SELECT * FROM todo_instances WHERE id = ?');

  let moved = 0;
  let merged = 0;
  const run = db.transaction(() => {
    for (const id of list) {
      const row = getRow.get(id);
      if (!row || !['todo', 'doing'].includes(row.status)) continue;

      // 今天已有同模板的待办：把欠下的进度并进去，不再多出一条同名条目
      const twin = row.template_id ? findToday.get(date, row.template_id) : null;
      if (twin && twin.id !== row.id) {
        const carried = Math.max(Number(twin.progress) || 0, Number(row.progress) || 0);
        drop.run(row.id);
        if (carried !== (Number(twin.progress) || 0)) {
          updateTodoInstance({ id: twin.id, progress: carried });
        }
        merged += 1;
        continue;
      }
      move.run(date, row.id);
      moved += 1;
    }
  });
  run();
  return { moved, merged, date };
}

/** 首页顶部：近 N 天待办完成率 */
function getTodoStreak(days = 30) {
  const rows = db
    .prepare(`
      SELECT date,
             SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done,
             SUM(CASE WHEN status != 'skipped' THEN 1 ELSE 0 END) AS active
      FROM todo_instances
      GROUP BY date
      ORDER BY date DESC
      LIMIT ?
    `)
    .all(Math.max(1, Number(days) || 30));

  let streak = 0;
  const cursor = new Date();
  const byDate = new Map(rows.map((row) => [row.date, row]));
  // 今天没做完不断连，从昨天开始算
  if (!(byDate.get(todayStr(cursor))?.active > 0 && byDate.get(todayStr(cursor)).done === byDate.get(todayStr(cursor)).active)) {
    cursor.setDate(cursor.getDate() - 1);
  }
  for (;;) {
    const row = byDate.get(todayStr(cursor));
    if (!row || !(row.active > 0) || row.done < row.active) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  return { streak, history: rows.reverse() };
}

/* ------------------------------------------------------------------- notes */

function mapNote(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title || '',
    content: row.content || '',
    tags: parseJSON(row.tags, []),
    sourceType: row.source_type || null,
    sourceId: row.source_id || null,
    sourceLabel: row.source_label || null,
    subjectId: row.subject_id || null,
    pinned: !!row.pinned,
    meta: parseJSON(row.meta, null),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    snippet: row.snippet,
  };
}

function normalizeTags(tags) {
  if (!tags) return [];
  const list = Array.isArray(tags)
    ? tags
    : String(tags).split(/[,，\s]+/);
  return [...new Set(list.map((t) => String(t).trim()).filter(Boolean))];
}

function saveNote(input = {}) {
  // 笔记库是 Obsidian 镜像的唯一来源：无论正文来自 AI 助教、教材解析、
  // 手动编辑还是 vault 回流，落库前统一成 Obsidian / MathJax 能渲染的 LaTeX。
  // 规范化幂等，且对不含公式的正文原样返回。
  // 字段存在性协议（DEF-005）：content 未传时不应清空正文。
  const hasContent = input.content !== undefined;
  const normalized = hasContent ? normalizeMath(String(input.content ?? '')) : { text: '', warnings: [] };
  if (normalized.warnings.length) {
    console.warn('[Notes] 公式格式提醒：', ...normalized.warnings.slice(0, 3));
  }
  const content = hasContent ? normalized.text : undefined;
  const tags = normalizeTags(input.tags);
  const existing = input.id
    ? db.prepare('SELECT id, title, meta FROM notes WHERE id = ?').get(input.id)
    : null;
  // 标题优先级：显式传入 > 原有标题 > 从正文首行推导。
  // 已有笔记只改正文时绝不改写标题，否则「> 来源…」这类正文首行会把用户
  // 或 AI 起的名字覆盖掉（Obsidian 镜像的文件名也会跟着坏）。
  const title = String(input.title || '').trim()
    || String(existing?.title || '').trim()
    || deriveNoteTitle(content ?? '');

  if (existing) {
    // 字段存在性协议（DEF-005）：未传的字段一律保留，只有显式传 null / [] 才清空。
    // 旧实现把 source_* 直接写传入值、pinned 用 truthy、tags 直接覆盖，
    // 导致「只改正文」会顺带取消置顶、清空来源与标签。
    const sets = ['title = @title', 'updated_at = CURRENT_TIMESTAMP'];
    const params = { id: input.id, title };
    if (content !== undefined) {
      sets.push('content = @content');
      params.content = content;
    }
    if (input.tags !== undefined) {
      sets.push('tags = @tags');
      params.tags = (input.tags === null || (Array.isArray(input.tags) && input.tags.length === 0))
        ? null
        : stringifyJSON(tags);
    }
    if (input.sourceType !== undefined) {
      sets.push('source_type = @sourceType');
      params.sourceType = input.sourceType ?? null;
    }
    if (input.sourceId !== undefined) {
      sets.push('source_id = @sourceId');
      params.sourceId = input.sourceId ?? null;
    }
    if (input.sourceLabel !== undefined) {
      sets.push('source_label = @sourceLabel');
      params.sourceLabel = input.sourceLabel ?? null;
    }
    if (input.subjectId !== undefined) {
      sets.push('subject_id = @subjectId');
      params.subjectId = input.subjectId ?? null;
    }
    if (input.pinned !== undefined) {
      sets.push('pinned = @pinned');
      params.pinned = input.pinned ? 1 : 0;
    }
    if (input.meta !== undefined) {
      sets.push('meta = @meta');
      params.meta = input.meta === null ? null : stringifyJSON(input.meta);
    }
    db.prepare(`UPDATE notes SET ${sets.join(', ')} WHERE id = @id`).run(params);
    return afterNoteWrite(input.id);
  }

  const id = input.id || uid();
  db.prepare(`
    INSERT INTO notes (id, title, content, tags, source_type, source_id, source_label, subject_id, pinned, meta)
    VALUES (@id, @title, @content, @tags, @sourceType, @sourceId, @sourceLabel, @subjectId, @pinned, @meta)
  `).run({
    id,
    title,
    content: content ?? '',
    tags: stringifyJSON(tags),
    sourceType: input.sourceType || null,
    sourceId: input.sourceId || null,
    sourceLabel: input.sourceLabel || null,
    subjectId: input.subjectId || null,
    pinned: input.pinned ? 1 : 0,
    meta: stringifyJSON(input.meta ?? null),
  });

  bumpTodoProgress('note', 1);
  return afterNoteWrite(id);
}

/**
 * 清单笔记的正文是 AI 答疑/分类的模块名来源。
 * 任何一次落库（应用内保存、Obsidian 回流、AI 局部改写、清单生成）之后
 * 都把正文同步进 subjects.knowledge_summary，避免两边长期分叉。
 */
function afterNoteWrite(id) {
  let note = mapNote(db.prepare('SELECT * FROM notes WHERE id = ?').get(id));
  // 章节归类放在每次落库后执行：AI 助教写笔记、手动编辑、Obsidian 回流
  // 都走 saveNote / updateNoteContent，不能只靠启动时的一次性迁移，
  // 否则运行中新写的笔记会一直挂在「未归类」。
  try {
    note = applyNoteModule(note) || note;
  } catch (error) {
    console.warn('[Notes] 章节归类失败，笔记已保存:', error?.message || error);
  }
  let syncWarning = '';
  try {
    syncKnowledgeSummaryFromNote(note);
  } catch (error) {
    // 同步失败不能影响笔记本身落库（下次保存或生成会再同步），但要让界面知道
    syncWarning = '知识清单同步失败，笔记已保存，下次保存会再同步';
    console.warn('[Notes] 同步知识清单到科目快照失败:', error?.message || error);
  }
  return syncWarning ? { ...note, syncWarning } : note;
}

/**
 * 批量写笔记（DEF-022）：单事务、可选去重、返回明细。
 * 任一写入失败整体回滚，避免「重试后前几篇已落库、又写一遍」。
 */
function saveBatchNotes(input = {}) {
  const list = Array.isArray(input.notes)
    ? input.notes.filter((note) => note && String(note.content || '').trim())
    : [];
  if (!list.length) throw new Error('没有可写入的笔记');
  const subjectId = input.subjectId || null;
  const dedupeKey = String(input.dedupeKey || '').trim();
  const savedIds = [];
  let deduped = 0;

  const run = db.transaction(() => {
    for (const note of list) {
      const title = String(note.title || '').trim();
      const content = String(note.content || '');
      if (dedupeKey && title) {
        const existing = db.prepare('SELECT id FROM notes WHERE title = ? AND content = ? LIMIT 1').get(title, content);
        if (existing) {
          deduped += 1;
          continue;
        }
      }
      const row = saveNote({
        ...note,
        subjectId: note.subjectId !== undefined ? note.subjectId : subjectId,
      });
      savedIds.push(row?.id || '');
    }
  });

  try {
    run();
  } catch (error) {
    const failure = new Error(`批量写入笔记失败，已整体回滚：${error?.message || error}`);
    failure.code = 'NOTE_BATCH_FAILED';
    failure.failed = list.length;
    failure.saved = 0;
    throw failure;
  }

  return {
    saved: savedIds.length,
    deduped,
    failed: 0,
    ids: savedIds,
  };
}

const INVENTORY_HEADING_RE = /^##\s*模块\s*\d+/gm;
const INVENTORY_PAGE_RANGE_RE = /第\s*\d+\s*[–—\-~～]\s*\d+\s*页/;

/**
 * 只有「整本知识清单」笔记才算数。判定以 meta 结构标识为准：
 *   - meta.category / meta.kind 显式标为 inventory，或
 *   - meta.chapters 非空（清单生成器写入的结构标记）。
 * 正文「## 模块N」只作为历史旧清单缺少 meta 时的兜底，且必须同时满足
 * 「至少两个模块标题」+「带页码范围」，避免手写笔记里出现一个「## 模块N」
 * 就被当成整本科目清单、进而覆盖 subjects.knowledge_summary（数据污染）。
 */
function isInventoryNote(note) {
  if (!note) return false;
  const meta = note.meta && typeof note.meta === 'object' ? note.meta : null;
  if (meta) {
    if (meta.category === 'inventory' || meta.kind === 'inventory') return true;
    if (Array.isArray(meta.chapters) && meta.chapters.length) return true;
  }
  const content = String(note.content || '');
  const headings = content.match(INVENTORY_HEADING_RE);
  if (!headings || headings.length < 2) return false;
  return INVENTORY_PAGE_RANGE_RE.test(content);
}

function syncKnowledgeSummaryFromNote(noteOrId) {
  const note = typeof noteOrId === 'string' ? getNote(noteOrId) : noteOrId;
  if (!note?.subjectId || !isInventoryNote(note)) {
    return { updated: false, reason: 'not-inventory' };
  }
  const content = String(note.content || '');
  if (!content.trim()) return { updated: false, reason: 'empty' };
  const subject = db.prepare('SELECT knowledge_summary FROM subjects WHERE id = ?').get(note.subjectId);
  if (!subject) return { updated: false, reason: 'no-subject' };
  if (String(subject.knowledge_summary || '') === content) {
    return { updated: false, reason: 'unchanged' };
  }
  db.prepare('UPDATE subjects SET knowledge_summary = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(content, note.subjectId);
  return { updated: true, subjectId: note.subjectId, chars: content.length };
}

/**
 * 启动对账：历史上被 Obsidian / 笔记编辑器改过、但 summary 没跟上的科目，
 * 在这里一次性补齐；找不到清单笔记的科目保持原样，不做清空。
 */
function reconcileKnowledgeSummaries() {
  const subjects = db.prepare('SELECT id FROM subjects').all();
  const updated = [];
  for (const subject of subjects) {
    const row = db.prepare(`
      SELECT * FROM notes
      WHERE subject_id = ? AND COALESCE(content, '') <> ''
        AND (meta LIKE '%"chapters":[%' OR content LIKE '%## 模块%')
      ORDER BY (meta LIKE '%"chapters":[%') DESC, length(content) DESC
      LIMIT 1
    `).get(subject.id);
    if (!row) continue;
    const result = syncKnowledgeSummaryFromNote(mapNote(row));
    if (result.updated) updated.push(result);
  }
  return { updated: updated.length, subjects: updated };
}

/* ------------------------------------------------------- 笔记树 / 分类 */

const NOTE_TAGS = { inventory: '知识清单', subject: '学科笔记', qa: '答疑笔记' };
const SPECIAL_NOTE_TAGS = new Set(Object.values(NOTE_TAGS));

/**
 * 笔记分类的唯一判定入口：
 *   inventory = 知识清单（meta.chapters 是清单生成器写的结构标记）
 *   qa        = 答疑笔记（历史标签或显式 category）
 *   subject   = 其余（AI 整理的学科笔记、手写笔记）
 */
function noteCategoryOf(note) {
  const meta = note?.meta && typeof note.meta === 'object' ? note.meta : {};
  if (['inventory', 'subject', 'qa'].includes(meta.category)) return meta.category;
  if (Array.isArray(meta.chapters) && meta.chapters.length) return 'inventory';
  const tags = Array.isArray(note?.tags) ? note.tags : [];
  if (tags.includes(NOTE_TAGS.qa)) return 'qa';
  return 'subject';
}

/** 从知识清单正文解析模块：## 模块N 标题（第 x–y 页） */
function parseInventoryModules(content) {
  const modules = [];
  for (const line of String(content || '').split('\n')) {
    const match = line.match(/^##\s*模块\s*(\d+)\s*(.*)$/);
    if (!match) continue;
    const raw = String(match[2] || '');
    const pages = raw.match(/第\s*(\d+)\s*[–—\-~～]\s*(\d+)\s*页/);
    const title = raw.replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, ' ').trim();
    modules.push({
      no: Number(match[1]),
      title: title || `模块${match[1]}`,
      fromPage: pages ? Number(pages[1]) : null,
      toPage: pages ? Number(pages[2]) : null,
    });
  }
  return modules;
}

function cjkBigrams(text) {
  const clean = String(text || '').replace(/[\s\p{P}\p{S}]/gu, '');
  const set = new Set();
  for (let i = 0; i + 1 < clean.length; i += 1) set.add(clean.slice(i, i + 2));
  return set;
}

function cjkNumber(text) {
  const raw = String(text || '');
  if (/^\d+$/.test(raw)) return Number(raw);
  const digits = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  if (raw === '十') return 10;
  let value = 0;
  for (const char of raw) {
    if (char === '十') value = (value || 1) * 10;
    else if (digits[char]) value += digits[char];
  }
  return value || null;
}

/** 标题里的章节线索：第 N 章 或 N.M 小节号，模块编号通常与教材章号一致 */
function chapterHintFromTitle(title) {
  const text = String(title || '');
  const chapter = text.match(/第\s*([0-9一二三四五六七八九十]+)(?:\s*[–—\-~～到至]\s*[0-9一二三四五六七八九十]+)?\s*章/);
  if (chapter) return cjkNumber(chapter[1]);
  const section = text.match(/(?:^|[（(、\s])([0-9]{1,2})\.[0-9]{1,2}/);
  if (section) return Number(section[1]);
  return null;
}

function coverage(grams, target) {
  if (!grams.size) return 0;
  let hit = 0;
  for (const gram of grams) if (target.has(gram)) hit += 1;
  return hit / grams.size;
}

/** 章节归属：模块标题与笔记标题/正文的双向重合度；标题里的章号作为强提示 */
function matchNoteModule(note, modules) {
  if (!modules.length) return { moduleNo: null, module: '' };
  const title = String(note.title || '');
  const body = String(note.content || '').slice(0, 4000);
  const textGrams = cjkBigrams(`${title}\n${body}`);
  const titleGrams = cjkBigrams(title);
  const hint = chapterHintFromTitle(title);
  // 章号能对上模块时以章号为准（除非标题里明写了别的模块全名）
  const hinted = hint ? modules.find((module) => module.no === hint) : null;
  if (hinted && !modules.some((module) => module.no !== hinted.no && module.title && title.includes(module.title))) {
    return { moduleNo: hinted.no, module: hinted.title };
  }
  let best = null;
  for (const module of modules) {
    const grams = cjkBigrams(module.title);
    if (!grams.size) continue;
    const moduleInText = coverage(grams, textGrams);
    const noteInModule = coverage(titleGrams, grams) * 0.9;
    let score = Math.max(moduleInText, noteInModule);
    if (module.title && title.includes(module.title)) score += 0.5;
    else if (module.title && body.includes(module.title)) score += 0.2;
    if (hint && hint === module.no) score += 0.6;
    if (!best || score > best.score) best = { score, moduleNo: module.no, module: module.title };
  }
  if (!best || best.score < 0.34) return { moduleNo: null, module: '' };
  return { moduleNo: best.moduleNo, module: best.module };
}

/** 该科目最新知识清单里的模块：笔记章节归类的唯一依据 */
function inventoryModulesForSubject(subjectId) {
  if (!subjectId) return [];
  try {
    const row = db.prepare(`
      SELECT content FROM notes
      WHERE subject_id = ? AND COALESCE(content, '') <> ''
        AND (meta LIKE '%"chapters":[%' OR content LIKE '%## 模块%')
      ORDER BY updated_at DESC
      LIMIT 1
    `).get(subjectId);
    if (!row) return [];
    return parseInventoryModules(row.content);
  } catch (error) {
    return [];
  }
}

/**
 * 动作里显式给出的分类是否可用：
 * moduleNo 必须命中本科目清单模块；只给名称时按全名 → 包含匹配。
 * 返回 null 表示显式分类无效，交给标题/正文自动匹配兜底。
 */
function resolveDeclaredModule(meta, modules) {
  if (!Array.isArray(modules) || !modules.length) return null;
  const no = Math.round(Number(meta?.moduleNo) || 0);
  if (no > 0) {
    const hit = modules.find((module) => module.no === no);
    return hit ? { moduleNo: hit.no, module: hit.title } : null;
  }
  const name = String(meta?.module || '').trim();
  if (!name) return null;
  const exact = modules.find((module) => module.title === name);
  if (exact) return { moduleNo: exact.no, module: exact.title };
  const loose = modules.find((module) => (
    module.title && (module.title.includes(name) || name.includes(module.title))
  ));
  return loose ? { moduleNo: loose.no, module: loose.title } : null;
}

/**
 * 每次落库后归类：显式分类（AI 点名章节）优先，无效时按标题/正文自动匹配；
 * 知识清单本身是整本入口，不挂章节。只补 meta 的 moduleNo / module，
 * 不改正文、不改标签，避免覆盖用户已有分类与 DEF-005 字段协议。
 */
function applyNoteModule(note) {
  if (!note) return note;
  const category = noteCategoryOf(note);
  const meta = note.meta && typeof note.meta === 'object' ? note.meta : null;
  let next = { moduleNo: null, module: '' };
  if (category !== 'inventory') {
    if (meta && meta.moduleManual) {
      // 用户手动指定了章节（含明确选「未归类」）：尊重手选，不再自动匹配，避免被模糊算法改回去
      next = { moduleNo: meta.moduleNo ?? null, module: String(meta.module || '') };
    } else {
      const modules = inventoryModulesForSubject(note.subjectId);
      next = resolveDeclaredModule(meta, modules) || matchNoteModule(note, modules);
    }
  }
  const currentNo = meta?.moduleNo ?? null;
  const currentName = String(meta?.module || '');
  const nextNo = next.moduleNo ?? null;
  const nextName = next.module || '';
  if (currentNo === nextNo && currentName === nextName) return note;
  const merged = { ...(meta || {}), moduleNo: nextNo, module: nextName };
  db.prepare('UPDATE notes SET meta = ? WHERE id = ?').run(stringifyJSON(merged), note.id);
  return mapNote(db.prepare('SELECT * FROM notes WHERE id = ?').get(note.id));
}

/**
 * 单独调整已有笔记的章节归属（不改正文）。
 * 用于 AI 助教「把这门笔记归到第 N 章 / 某个模块」：模块号必须真实存在，
 * 否则把候选交回界面让用户重选，绝不静默写一个树上不存在的分类。
 */
function classifyNote(input = {}) {
  const noteId = String(input.noteId || '').trim();
  const titleQuery = String(input.titleQuery || '').trim();
  const subjectId = String(input.subjectId || '').trim();
  const brief = (note) => ({
    id: note.id,
    title: note.title || '未命名笔记',
    subjectId: note.subjectId || null,
    updatedAt: note.updatedAt || '',
    chars: String(note.content || '').length,
    category: noteCategoryOf(note),
    moduleNo: note.meta?.moduleNo ?? null,
    module: note.meta?.module || '',
  });
  let row = null;
  if (noteId) row = db.prepare('SELECT * FROM notes WHERE id = ?').get(noteId);
  if (!row && titleQuery) {
    const params = { q: `%${titleQuery}%` };
    let sql = 'SELECT * FROM notes WHERE title LIKE @q';
    if (subjectId) { sql += ' AND subject_id = @subjectId'; params.subjectId = subjectId; }
    sql += ' ORDER BY updated_at DESC LIMIT 20';
    const rows = db.prepare(sql).all(params);
    if (!rows.length) return { ok: false, message: `找不到标题含「${titleQuery}」的笔记，请确认是哪一篇。` };
    const exact = rows.filter((item) => String(item.title || '').trim() === titleQuery);
    if (rows.length > 1 && exact.length !== 1) {
      return {
        ok: false,
        needsChoice: true,
        message: `「${titleQuery}」匹配到 ${rows.length} 篇笔记，请选具体一篇。`,
        candidates: rows.slice(0, 8).map((item) => brief(mapNote(item))),
      };
    }
    row = exact.length === 1 ? exact[0] : rows[0];
  }
  if (!row) return { ok: false, message: '请提供要分类的笔记（noteId 或标题）。' };

  const note = mapNote(row);
  if (noteCategoryOf(note) === 'inventory' || isInventoryNote(note)) {
    return { ok: false, message: '知识清单是整本科目的入口，不参与章节归类。' };
  }
  const modules = inventoryModulesForSubject(note.subjectId);
  if (!modules.length) {
    return {
      ok: false,
      message: note.subjectId
        ? '该科目还没有知识清单模块，先在「科目」里上传教材并生成知识清单，再按章节归类。'
        : '这篇笔记没有绑定科目，无法按章节归类。',
    };
  }
  const wanted = Math.round(Number(input.moduleNo) || 0);
  const wantedName = String(input.module || '').trim();
  const target = resolveDeclaredModule({ moduleNo: wanted, module: wantedName }, modules);
  if (!target) {
    return {
      ok: false,
      needsChoice: true,
      message: wanted > 0
        ? `模块 ${wanted} 不在该科目知识清单里，请从下面模块中选一个。`
        : `找不到模块「${wantedName || '未指定'}」，请从下面模块中选一个。`,
      candidates: modules.map((module) => ({
        id: `module:${module.no}`,
        title: `${module.no}. ${module.title}`,
        moduleNo: module.no,
        module: module.title,
      })),
    };
  }
  const before = { moduleNo: note.meta?.moduleNo ?? null, module: note.meta?.module || '' };
  const meta = { ...(note.meta || {}), moduleNo: target.moduleNo, module: target.module };
  db.prepare('UPDATE notes SET meta = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
    .run(stringifyJSON(meta), note.id);
  const saved = mapNote(db.prepare('SELECT * FROM notes WHERE id = ?').get(note.id));
  return { ok: true, note: brief(saved), before, moduleNo: target.moduleNo, module: target.module };
}

/**
 * 一次性把存量笔记补上 category / moduleNo / module，并统一三类标签。
 * 幂等：已经对齐的笔记不会重复写库；不改正文、不删笔记。
 */
function migrateNoteTree() {
  const all = db.prepare('SELECT * FROM notes').all().map(mapNote);
  // 归类依据与写入时保持一致：按科目取最新知识清单正文解析模块。
  // 旧实现只在清单笔记 meta.chapters 存在时才收集模块，历史清单缺这个标记时
  // 整科都会被判「未归类」，与树上有模块列表的显示自相矛盾。
  const inventoryModules = new Map();
  for (const subjectId of new Set(all.map((note) => note.subjectId).filter(Boolean))) {
    const modules = inventoryModulesForSubject(subjectId);
    if (modules.length) inventoryModules.set(subjectId, modules);
  }
  let updated = 0;
  for (const note of all) {
    const category = noteCategoryOf(note);
    const modules = inventoryModules.get(note.subjectId) || [];
    const match = category === 'inventory'
      ? { moduleNo: null, module: '' }
      : matchNoteModule(note, modules);
    const tags = Array.isArray(note.tags) ? note.tags : [];
    const kept = tags.filter((tag) => !SPECIAL_NOTE_TAGS.has(tag));
    const nextTags = [...new Set([...kept, NOTE_TAGS[category]])];
    const nextMeta = {
      ...(note.meta && typeof note.meta === 'object' ? note.meta : {}),
      kind: category,
      category,
      moduleNo: match.moduleNo,
      module: match.module,
    };
    const tagsSame = nextTags.length === tags.length && nextTags.every((tag) => tags.includes(tag));
    const metaSame = note.meta
      && note.meta.kind === nextMeta.kind
      && note.meta.category === nextMeta.category
      && (note.meta.moduleNo ?? null) === nextMeta.moduleNo
      && String(note.meta.module || '') === nextMeta.module;
    if (tagsSame && metaSame) continue;
    db.prepare('UPDATE notes SET tags = ?, meta = ? WHERE id = ?')
      .run(JSON.stringify(nextTags), JSON.stringify(nextMeta), note.id);
    updated += 1;
  }
  return { updated, total: all.length };
}

function noteBrief(note, category) {
  return {
    id: note.id,
    title: note.title || '未命名笔记',
    category,
    moduleNo: note.meta?.moduleNo ?? null,
    module: note.meta?.module || '',
    updatedAt: note.updatedAt || '',
    pinned: Boolean(note.pinned),
    chars: String(note.content || '').length,
    tags: note.tags || [],
    sourceType: note.sourceType || null,
    sourceLabel: note.sourceLabel || null,
  };
}

/** 应用内笔记树：学科 → 知识清单 / 学科笔记 / 答疑笔记 → 模块 → 笔记 */
function buildNoteTree(subjectList = []) {
  const { items } = getNotes({ limit: 500 });
  const bySubject = new Map();
  for (const note of items) {
    const key = note.subjectId || '';
    if (!bySubject.has(key)) bySubject.set(key, []);
    bySubject.get(key).push(note);
  }
  const entries = subjectList.map((subject) => ({
    id: subject.id,
    name: subject.name || '未命名科目',
    notes: bySubject.get(subject.id) || [],
  }));
  if (bySubject.has('')) entries.push({ id: '', name: '未绑定学科', notes: bySubject.get('') });

  return {
    subjects: entries.map((entry) => {
      const categories = entry.notes.map((note) => ({ note, category: noteCategoryOf(note) }));
      const inventoryNotes = categories
        .filter((item) => item.category === 'inventory')
        .map((item) => item.note)
        .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      const inventory = inventoryNotes[0] || null;
      // 除最新一篇作为「整本清单」入口外，其余历史清单笔记降级为学科笔记，
      // 否则同科多篇清单时会有笔记在树里彻底不可见（只能靠搜索找到）。
      const extraInventoryIds = new Set(inventoryNotes.slice(1).map((note) => note.id));
      const modules = inventory ? parseInventoryModules(inventory.content) : [];
      const buckets = { subject: new Map(), qa: new Map() };
      for (const { note, category } of categories) {
        const effective = category === 'inventory'
          ? (extraInventoryIds.has(note.id) ? 'subject' : null)
          : category;
        if (!effective) continue;
        const key = note.meta?.moduleNo ?? 0;
        if (!buckets[effective].has(key)) buckets[effective].set(key, []);
        buckets[effective].get(key).push(noteBrief(note, effective));
      }
      const countInBucket = (bucket) => [...bucket.values()]
        .reduce((sum, list) => sum + list.length, 0);
      const knownModuleNos = new Set(modules.map((module) => module.no));
      const categoryNode = (category) => {
        // 模块号已不在最新清单里（清单重生成 / AI 写错号）时，笔记必须
        // 回落「未归类」保持可见，不能因为号对不上就在树里消失。
        const unclassified = [...(buckets[category].get(0) || [])];
        for (const [no, list] of buckets[category].entries()) {
          if (no === 0 || knownModuleNos.has(no)) continue;
          unclassified.push(...list);
        }
        return {
          modules: modules.map((module) => ({
            no: module.no,
            title: module.title,
            fromPage: module.fromPage,
            toPage: module.toPage,
            notes: buckets[category].get(module.no) || [],
          })),
          unclassified,
        };
      };
      return {
        id: entry.id,
        name: entry.name,
        counts: {
          inventory: inventory ? 1 : 0,
          subject: categories.filter((item) => item.category === 'subject').length,
          qa: categories.filter((item) => item.category === 'qa').length,
        },
        inventory: inventory ? noteBrief(inventory, 'inventory') : null,
        subject: categoryNode('subject'),
        qa: categoryNode('qa'),
      };
    }),
  };
}

function deriveNoteTitle(content) {
  const firstLine = String(content || '')
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find(Boolean);
  if (!firstLine) return '未命名笔记';
  return firstLine.length > 30 ? `${firstLine.slice(0, 30)}…` : firstLine;
}

function getNotes(options = {}) {
  const limit = Math.min(500, Math.max(1, Number(options.limit) || 100));
  const offset = Math.max(0, Number(options.offset) || 0);
  const where = [];
  const params = { limit, offset };

  if (options.sourceType) {
    where.push('source_type = @sourceType');
    params.sourceType = options.sourceType;
  }
  if (options.sourceId) {
    where.push('source_id = @sourceId');
    params.sourceId = options.sourceId;
  }
  if (options.tag) {
    where.push('tags LIKE @tag');
    params.tag = `%"${options.tag}"%`;
  }
  if (options.subjectId) {
    where.push('subject_id = @subjectId');
    params.subjectId = options.subjectId;
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM notes ${clause} ORDER BY pinned DESC, updated_at DESC LIMIT @limit OFFSET @offset`)
    .all(params);
  const total = db.prepare(`SELECT COUNT(*) AS c FROM notes ${clause}`).get(params).c;
  return { items: rows.map(mapNote), total };
}

function getNote(id) {
  if (!id) return null;
  return mapNote(db.prepare('SELECT * FROM notes WHERE id = ?').get(id));
}

/**
 * 轻量笔记清单：给 AI 上下文和「改哪一篇」候选用，不把全文读进内存。
 */
function listNoteBriefs(options = {}) {
  const limit = Math.min(500, Math.max(1, Number(options.limit) || 100));
  const where = [];
  const params = { limit };
  if (options.subjectId) {
    where.push('subject_id = @subjectId');
    params.subjectId = options.subjectId;
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const rows = db
    .prepare(`
      SELECT id, title, subject_id, source_type, source_id, source_label,
             created_at, updated_at, length(content) AS chars, substr(content, 1, 160) AS preview, meta
      FROM notes ${clause}
      ORDER BY pinned DESC, updated_at DESC
      LIMIT @limit
    `)
    .all(params);
  return rows.map((row) => ({
    id: row.id,
    title: row.title || '',
    subjectId: row.subject_id || null,
    sourceType: row.source_type || null,
    sourceId: row.source_id || null,
    sourceLabel: row.source_label || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    chars: Number(row.chars) || 0,
    preview: row.preview || '',
    meta: parseJSON(row.meta, null),
  }));
}

/**
 * 局部编辑专用：只改正文，不重新规范化整篇。
 * 未涉及段落必须逐字保留，所以不能复用 saveNote 的全文 normalizeMath。
 */
function updateNoteContent(id, content) {
  if (!id) throw new Error('缺少笔记 id');
  const result = db
    .prepare('UPDATE notes SET content = @content, updated_at = CURRENT_TIMESTAMP WHERE id = @id')
    .run({ id, content: String(content ?? '') });
  if (!result.changes) throw new Error('笔记不存在或没有变化');
  return afterNoteWrite(id);
}

function deleteNote(id) {
  if (!id) return { success: false };
  db.prepare('DELETE FROM notes WHERE id = ?').run(id);
  return { success: true };
}

function searchNotes(keyword, options = {}) {
  const query = String(keyword || '').trim();
  if (!query) return getNotes(options);
  const limit = Math.min(200, Math.max(1, Number(options.limit) || 50));

  // trigram 分词器最短匹配单元是 3 字符，"迥然"这类双字词必须走 LIKE
  if (notesFtsReady && [...query].length >= 3) {
    try {
      const rows = db
        .prepare(`
          SELECT n.*, snippet(notes_fts, 1, '⟦', '⟧', '…', 24) AS snippet
          FROM notes_fts f
          JOIN notes n ON n.rowid = f.rowid
          WHERE notes_fts MATCH @query
          ORDER BY rank
          LIMIT @limit
        `)
        .all({ query: `"${query.replace(/"/g, '""')}"`, limit });
      return { items: rows.map(mapNote), total: rows.length };
    } catch (error) {
      console.warn('FTS 搜索失败，退回 LIKE:', error.message);
    }
  }

  const like = `%${query}%`;
  const rows = db
    .prepare(`
      SELECT * FROM notes
      WHERE title LIKE @like OR content LIKE @like OR tags LIKE @like
      ORDER BY pinned DESC, updated_at DESC
      LIMIT @limit
    `)
    .all({ like, limit });
  return { items: rows.map(mapNote), total: rows.length };
}

function getNoteTags() {
  const rows = db.prepare('SELECT tags FROM notes WHERE tags IS NOT NULL').all();
  const counter = new Map();
  for (const row of rows) {
    for (const tag of parseJSON(row.tags, [])) {
      counter.set(tag, (counter.get(tag) || 0) + 1);
    }
  }
  return [...counter.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count);
}

/* ------------------------------------------------------------------ 专业课主观题 */

const ESSAY_TYPES = ['guina', 'duice', 'fenxi', 'guanche', 'dazuowen'];

function mapEssayPrompt(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    essayType: row.essay_type,
    track: row.track,
    province: row.province,
    year: row.year,
    material: row.material || '',
    requirement: row.requirement || '',
    wordLimit: row.word_limit || null,
    duration: row.duration || null,
    referenceAnswer: row.reference_answer || '',
    scoringPoints: parseJSON(row.scoring_points, []),
    source: row.source,
    createdAt: row.created_at,
    attemptCount: row.attempt_count ?? undefined,
    bestScore: row.best_score ?? undefined,
  };
}

function saveEssayPrompt(input = {}) {
  const title = String(input.title || '').trim();
  if (!title) throw new Error('题目标题不能为空');
  const essayType = ESSAY_TYPES.includes(input.essayType) ? input.essayType : 'guina';
  const id = input.id || uid();
  const exists = input.id && db.prepare('SELECT id FROM essay_prompts WHERE id = ?').get(input.id);

  const params = {
    id,
    title,
    essayType,
    track: input.track === 'shiye' ? 'shiye' : 'gongwuyuan',
    province: input.province || null,
    year: Number(input.year) || null,
    material: String(input.material || ''),
    requirement: String(input.requirement || ''),
    wordLimit: Number(input.wordLimit) || null,
    duration: Number(input.duration) || null,
    referenceAnswer: String(input.referenceAnswer || ''),
    scoringPoints: stringifyJSON(input.scoringPoints || []),
    source: input.source || 'manual',
  };

  if (exists) {
    db.prepare(`
      UPDATE essay_prompts SET
        title = @title, essay_type = @essayType, track = @track, province = @province,
        year = @year, material = @material, requirement = @requirement,
        word_limit = @wordLimit, duration = @duration,
        reference_answer = @referenceAnswer, scoring_points = @scoringPoints
      WHERE id = @id
    `).run(params);
  } else {
    db.prepare(`
      INSERT INTO essay_prompts
        (id, title, essay_type, track, province, year, material, requirement,
         word_limit, duration, reference_answer, scoring_points, source)
      VALUES
        (@id, @title, @essayType, @track, @province, @year, @material, @requirement,
         @wordLimit, @duration, @referenceAnswer, @scoringPoints, @source)
    `).run(params);
  }
  return mapEssayPrompt(db.prepare('SELECT * FROM essay_prompts WHERE id = ?').get(id));
}

function getEssayPrompts(options = {}) {
  const where = [];
  const params = {};
  if (options.essayType) { where.push('p.essay_type = @essayType'); params.essayType = options.essayType; }
  if (options.track) { where.push('p.track = @track'); params.track = options.track; }
  if (options.province) { where.push('p.province = @province'); params.province = options.province; }
  if (options.keyword) {
    where.push('(p.title LIKE @kw OR p.requirement LIKE @kw)');
    params.kw = `%${options.keyword}%`;
  }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(`
      SELECT p.*,
             (SELECT COUNT(*) FROM essay_attempts a WHERE a.prompt_id = p.id AND a.status = 'graded') AS attempt_count,
             (SELECT MAX(a.score) FROM essay_attempts a WHERE a.prompt_id = p.id AND a.status = 'graded') AS best_score
      FROM essay_prompts p
      ${clause}
      ORDER BY p.created_at DESC
    `)
    .all(params)
    .map(mapEssayPrompt);
}

function getEssayPrompt(id) {
  if (!id) return null;
  return mapEssayPrompt(db.prepare('SELECT * FROM essay_prompts WHERE id = ?').get(id));
}

function deleteEssayPrompt(id) {
  if (!id) return { success: false };
  const run = db.transaction(() => {
    db.prepare('DELETE FROM essay_attempts WHERE prompt_id = ?').run(id);
    db.prepare('DELETE FROM essay_prompts WHERE id = ?').run(id);
  });
  run();
  return { success: true };
}

function mapEssayAttempt(row) {
  if (!row) return null;
  return {
    id: row.id,
    promptId: row.prompt_id,
    answer: row.answer || '',
    wordCount: row.word_count || 0,
    duration: row.duration || 0,
    score: row.score,
    maxScore: row.max_score,
    review: parseJSON(row.review, null),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    promptTitle: row.prompt_title,
    essayType: row.essay_type,
  };
}

/** 保存作答；带 review 表示批改完成，此时才计入待办 */
function saveEssayAttempt(input = {}) {
  const promptId = input.promptId;
  if (!promptId) throw new Error('缺少题目 id');
  const answer = String(input.answer || '');
  const wordCount = answer.replace(/\s/g, '').length;
  const graded = !!input.review;
  const id = input.id || uid();
  const exists = input.id && db.prepare('SELECT id, status FROM essay_attempts WHERE id = ?').get(input.id);

  const params = {
    id,
    promptId,
    answer,
    wordCount,
    duration: Number(input.duration) || 0,
    score: Number.isFinite(Number(input.score)) ? Number(input.score) : null,
    maxScore: Number.isFinite(Number(input.maxScore)) ? Number(input.maxScore) : null,
    review: stringifyJSON(input.review || null),
    status: graded ? 'graded' : (input.status === 'submitted' ? 'submitted' : 'draft'),
  };

  if (exists) {
    db.prepare(`
      UPDATE essay_attempts SET
        answer = @answer, word_count = @wordCount, duration = @duration,
        score = @score, max_score = @maxScore, review = @review, status = @status,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = @id
    `).run(params);
  } else {
    db.prepare(`
      INSERT INTO essay_attempts
        (id, prompt_id, answer, word_count, duration, score, max_score, review, status)
      VALUES
        (@id, @promptId, @answer, @wordCount, @duration, @score, @maxScore, @review, @status)
    `).run(params);
  }

  // 只在首次批改完成时推进待办，重批不重复计数
  if (graded && exists?.status !== 'graded') {
    try {
      bumpTodoProgress('essay', 1);
    } catch (error) {
      console.error('回写专业课主观题待办失败:', error);
    }
  }

  return mapEssayAttempt(db.prepare('SELECT * FROM essay_attempts WHERE id = ?').get(id));
}

function getEssayAttempts(options = {}) {
  const where = [];
  const params = { limit: Math.min(200, Math.max(1, Number(options.limit) || 50)) };
  if (options.promptId) { where.push('a.prompt_id = @promptId'); params.promptId = options.promptId; }
  if (options.status) { where.push('a.status = @status'); params.status = options.status; }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return db
    .prepare(`
      SELECT a.*, p.title AS prompt_title, p.essay_type
      FROM essay_attempts a
      LEFT JOIN essay_prompts p ON p.id = a.prompt_id
      ${clause}
      ORDER BY a.created_at DESC
      LIMIT @limit
    `)
    .all(params)
    .map(mapEssayAttempt);
}

function getEssayAttempt(id) {
  if (!id) return null;
  const row = db.prepare(`
    SELECT a.*, p.title AS prompt_title, p.essay_type
    FROM essay_attempts a LEFT JOIN essay_prompts p ON p.id = a.prompt_id
    WHERE a.id = ?
  `).get(id);
  return mapEssayAttempt(row);
}

function deleteEssayAttempt(id) {
  if (!id) return { success: false };
  db.prepare('DELETE FROM essay_attempts WHERE id = ?').run(id);
  return { success: true };
}

/** 今天该练哪道：优先没做过的，其次分最低的 */
function getEssayRecommendation(options = {}) {
  const essayType = options.essayType || 'guina';
  const fresh = db.prepare(`
    SELECT p.* FROM essay_prompts p
    WHERE p.essay_type = ?
      AND NOT EXISTS (SELECT 1 FROM essay_attempts a WHERE a.prompt_id = p.id AND a.status = 'graded')
    ORDER BY RANDOM() LIMIT 1
  `).get(essayType);
  if (fresh) return mapEssayPrompt(fresh);

  const weakest = db.prepare(`
    SELECT p.*, MIN(a.score) AS s FROM essay_prompts p
    JOIN essay_attempts a ON a.prompt_id = p.id AND a.status = 'graded'
    WHERE p.essay_type = ?
    GROUP BY p.id ORDER BY s ASC LIMIT 1
  `).get(essayType);
  return mapEssayPrompt(weakest);
}

module.exports = {
  initStudyPlan,
  todayStr,
  // 模板
  getTodoTemplates,
  saveTodoTemplate,
  deleteTodoTemplate,
  reorderTodoTemplates,
  // 实例
  ensureDailyTodos,
  getDailyTodos,
  getOverdueTodos,
  addTodoInstance,
  updateTodoInstance,
  deleteTodoInstance,
  bumpTodoProgress,
  carryOverTodos,
  getTodoStreak,
  // 笔记
  saveNote,
  saveBatchNotes,
  getNotes,
  getNote,
  listNoteBriefs,
  updateNoteContent,
  syncKnowledgeSummaryFromNote,
  reconcileKnowledgeSummaries,
  isInventoryNote,
  noteCategoryOf,
  parseInventoryModules,
  inventoryModulesForSubject,
  resolveDeclaredModule,
  applyNoteModule,
  classifyNote,
  matchNoteModule,
  migrateNoteTree,
  buildNoteTree,
  deleteNote,
  searchNotes,
  getNoteTags,
  // 专业课主观题
  saveEssayPrompt,
  getEssayPrompts,
  getEssayPrompt,
  deleteEssayPrompt,
  saveEssayAttempt,
  getEssayAttempts,
  getEssayAttempt,
  deleteEssayAttempt,
  getEssayRecommendation,
};

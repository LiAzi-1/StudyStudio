'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { mockElectron } = require('./helpers/mockElectron.js');
const { createTempDb } = require('./helpers/tmpDb.js');

const restore = mockElectron();
const dbModule = require('../src/main/database.js');
const inventory = require('../src/main/knowledgeInventory.js');

const tmp = createTempDb();
const db = dbModule.initDatabaseForTest(tmp.dbPath);

test.after(() => {
  try { dbModule.closeDatabase(); } catch { /* 已关闭 */ }
  tmp.cleanup();
  restore();
});

test('DEF-005 只改正文不丢失置顶、来源与标签', () => {
  const created = dbModule.saveNote({
    title: '来源笔记',
    content: '第一版正文',
    tags: ['自定义标签'],
    sourceType: 'ai',
    sourceId: 'question-1',
    sourceLabel: 'AI 助教',
    subjectId: 'subj_math',
    pinned: 1,
    meta: { kind: 'analysis' },
  });

  dbModule.saveNote({ id: created.id, content: '第二版正文' });
  const after = dbModule.getNote(created.id);
  assert.equal(Boolean(after.pinned), true);
  assert.equal(after.sourceType, 'ai');
  assert.equal(after.sourceId, 'question-1');
  assert.equal(after.sourceLabel, 'AI 助教');
  assert.equal(after.subjectId, 'subj_math');
  assert.deepEqual(after.tags, ['自定义标签']);
  assert.equal(after.content, '第二版正文');
  assert.equal(after.title, '来源笔记');
});

test('DEF-005 显式 null / [] 才清空来源与标签', () => {
  const created = dbModule.saveNote({
    title: '待清空',
    content: '正文',
    tags: ['tag-a'],
    sourceType: 'ai',
    sourceId: 'q-2',
    sourceLabel: 'AI',
    pinned: 1,
  });
  dbModule.saveNote({ id: created.id, tags: [], sourceType: null, sourceId: null, sourceLabel: null, pinned: 0 });
  const after = dbModule.getNote(created.id);
  assert.deepEqual(after.tags, []);
  assert.equal(after.sourceType, null);
  assert.equal(after.sourceId, null);
  assert.equal(after.sourceLabel, null);
  assert.equal(Boolean(after.pinned), false);
});

test('DEF-013 同 kind 多条待办只累加目标一条', () => {
  const date = dbModule.todayStr();
  db.prepare(`
    INSERT OR REPLACE INTO todo_instances (id, template_id, date, title, kind, progress, status, sort)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('todo_a', null, date, '刷题 A', 'drill', 0, 'todo', 1);
  db.prepare(`
    INSERT OR REPLACE INTO todo_instances (id, template_id, date, title, kind, progress, status, sort)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run('todo_b', null, date, '刷题 B', 'drill', 0, 'todo', 2);

  const viaHint = dbModule.bumpTodoProgress('drill', 5, { todoInstanceId: 'todo_b' });
  assert.equal(viaHint.updated, 1);
  assert.equal(viaHint.instanceId, 'todo_b');
  assert.equal(Number(db.prepare('SELECT progress FROM todo_instances WHERE id = ?').get('todo_a').progress), 0);
  assert.equal(Number(db.prepare('SELECT progress FROM todo_instances WHERE id = ?').get('todo_b').progress), 5);

  const fallback = dbModule.bumpTodoProgress('drill', 3, { todoInstanceId: 'missing-id' });
  assert.equal(fallback.updated, 1);
  assert.equal(fallback.instanceId, 'todo_a');
  assert.equal(Number(db.prepare('SELECT progress FROM todo_instances WHERE id = ?').get('todo_a').progress), 3);
  assert.ok(fallback.updated !== 2);
});
test('DEF-016 输出上限截断时最后一条知识点被抢救', () => {
  const raw = [
    '{"id":"1","concept":"知识点一"}',
    '{"id":"2","concept":"知识点二"}',
    '{"id":"3","concept":"知识点三","tasks":["练习一"',
  ].join('\n');
  const report = inventory.extractJsonObjectsWithReport(raw);
  assert.equal(report.entries.length, 3);
  assert.equal(report.entries[2].id, '3');
  assert.equal(report.recoveredLast, true);
  assert.equal(report.unrecoverable, false);

  const broken = inventory.extractJsonObjectsWithReport('{not json at all');
  assert.equal(broken.unrecoverable, true);
  assert.ok(broken.preview.startsWith('{not json'));
});
test('DEF-022 批量写笔记单事务并支持去重', () => {
  const first = dbModule.saveBatchNotes({
    dedupeKey: 'batch-test',
    notes: [
      { title: '批量一', content: '内容一' },
      { title: '批量二', content: '内容二' },
    ],
  });
  assert.equal(first.saved, 2);
  assert.equal(first.failed, 0);
  assert.equal(first.deduped, 0);

  const second = dbModule.saveBatchNotes({
    dedupeKey: 'batch-test',
    notes: [
      { title: '批量一', content: '内容一' },
      { title: '批量三', content: '内容三' },
    ],
  });
  assert.equal(second.saved, 1);
  assert.equal(second.deduped, 1);
});
const SUBJECT_ID = 'subj_autocontrol';
const INVENTORY = [
  '# 自动控制原理知识清单',
  '',
  '## 模块1 概述（第 1–8 页）',
  '控制系统的基本概念。',
  '',
  '## 模块2 控制系统的数学模型（第 9–40 页）',
  '微分方程与传递函数。',
  '',
  '## 模块6 控制系统的频域分析与设计（第 120–160 页）',
  '频率特性、Bode 图与稳定裕度。',
].join('\n');

function seedInventory() {
  dbModule.saveNote({
    title: '自动控制原理知识清单',
    content: INVENTORY,
    subjectId: SUBJECT_ID,
    tags: ['知识清单'],
    meta: { chapters: [{ no: 1 }, { no: 2 }, { no: 6 }] },
  });
}

function aiNote(input = {}) {
  return dbModule.saveNote({
    title: '自动控制原理 · 第 6 章 控制系统的频域分析与设计',
    content: '频率特性是线性系统对正弦输入的稳态响应，Bode 图用对数坐标表示幅值与相位。'.repeat(3),
    subjectId: SUBJECT_ID,
    tags: ['自动控制原理', '学科笔记'],
    sourceType: 'subject',
    sourceLabel: 'AI 助教',
    meta: { kind: 'summary', category: 'subject', subject: '自动控制原理' },
    ...input,
  });
}

test('AI 写笔记落库即按标题自动归到知识清单模块', () => {
  seedInventory();
  const note = aiNote();
  assert.equal(note.meta.moduleNo, 6);
  assert.equal(note.meta.module, '控制系统的频域分析与设计');
});

test('AI 显式给的 moduleNo 优先，无效号回退自动匹配', () => {
  const explicit = aiNote({ meta: { kind: 'summary', category: 'subject', moduleNo: 2, module: '控制系统的数学模型' } });
  assert.equal(explicit.meta.moduleNo, 2);
  assert.equal(explicit.meta.module, '控制系统的数学模型');

  const invalid = aiNote({ title: '自动控制原理 · 第 6 章 频域分析补充', meta: { kind: 'summary', category: 'subject', moduleNo: 99, module: '' } });
  assert.equal(invalid.meta.moduleNo, 6);
  assert.equal(invalid.meta.module, '控制系统的频域分析与设计');
});

test('AI 单独改分类只动 moduleNo，不改正文；无效模块号返回候选', () => {
  const note = aiNote();
  const before = note.content;
  const ok = dbModule.classifyNote({ noteId: note.id, moduleNo: 1 });
  assert.equal(ok.ok, true);
  assert.equal(ok.moduleNo, 1);
  const after = dbModule.getNote(note.id);
  assert.equal(after.meta.moduleNo, 1);
  assert.equal(after.meta.module, '概述');
  assert.equal(after.content, before);

  const bad = dbModule.classifyNote({ noteId: note.id, moduleNo: 99 });
  assert.equal(bad.ok, false);
  assert.equal(bad.needsChoice, true);
  assert.ok(bad.candidates.some((item) => item.moduleNo === 6));
  assert.equal(dbModule.getNote(note.id).meta.moduleNo, 1);
});

test('模块号对不上最新清单时笔记回落「未归类」而不是从树里消失', () => {
  const note = aiNote({ title: '自动控制原理 · 第 6 章 频域分析再记' });
  db.prepare('UPDATE notes SET meta = ? WHERE id = ?')
    .run(JSON.stringify({ kind: 'subject', category: 'subject', moduleNo: 99, module: '已删除的模块' }), note.id);
  const tree = dbModule.buildNoteTree([{ id: SUBJECT_ID, name: '自动控制原理' }]);
  const subject = tree.subjects.find((item) => item.id === SUBJECT_ID);
  assert.ok(subject);
  assert.ok(subject.subject.unclassified.some((item) => item.id === note.id));
});

test('动作协议：写笔记保留 moduleNo，只改分类走 classifyOnly', () => {
  const agent = require('../src/main/assistantAgent.js');
  const body = '频域分析是把时域问题换到频率视角看。'.repeat(6);
  const write = agent.parseAssistantReply(
    `好的<action>{"type":"write_notes","notes":[{"kind":"summary","title":"频域分析",`
    + `"moduleNo":6,"module":"控制系统的频域分析与设计","content":"${body}"}]}</action>`,
  );
  assert.equal(write.action.type, 'write_notes');
  assert.equal(write.action.notes[0].moduleNo, 6);
  assert.equal(write.action.notes[0].module, '控制系统的频域分析与设计');

  const classify = agent.parseAssistantReply(
    '<action>{"type":"edit_note","noteId":"note_1","moduleNo":2,"module":"控制系统的数学模型"}</action>',
  );
  assert.equal(classify.action.type, 'edit_note');
  assert.equal(classify.action.classifyOnly, true);
  assert.equal(classify.action.moduleNo, 2);

  const empty = agent.parseAssistantReply(
    '<action>{"type":"edit_note","noteId":"note_1","content":""}</action>',
  );
  assert.equal(empty.action, null);
});
test('写笔记按「教材 217 页 / 第 6 章 / 模块名」定位本次范围', () => {
  const { moduleScopeOf, pageOfQuery } = require('../src/main/subjectContext.js');
  const subject = {
    knowledgeSummary: [
      '## 模块1 概述（第 1–20 页）',
      '## 模块2 控制系统的数学模型（第 21–80 页）',
      '## 模块6 控制系统的频域分析与设计（第 160–230 页）',
    ].join('\n'),
  };
  assert.equal(pageOfQuery('这是教材217页的极坐标图示'), 217);
  const byPage = moduleScopeOf(subject, '这是教材217页的极坐标图示，奈氏图也没画');
  assert.equal(byPage.no, 6);
  assert.equal(byPage.fromPage, 160);
  assert.equal(byPage.toPage, 230);
  assert.equal(moduleScopeOf(subject, '帮我整理第 2 章笔记').no, 2);
  assert.equal(moduleScopeOf(subject, '频域分析这一章笔记').no, 6);
  assert.equal(moduleScopeOf(subject, '今天状态不好'), null);
});

test('教材检索优先取本章范围并单独抽出教材例题', () => {
  const materialContext = require('../src/main/materialContext.js');
  const chunks = [
    { page: 12, source: '主教材 第 12 页', role: 'primary', text: '开头章节概念' },
    { page: 205, source: '主教材 第 205 页', role: 'primary', text: '频域概念 如图 6-40 所示' },
    { page: 217, source: '主教材 第 217 页', role: 'primary', text: '例 6-2 已知开环传递函数，绘制极坐标图与奈氏图。\n解：先求频率特性……' },
    { page: 300, source: '主教材 第 300 页', role: 'primary', text: '后面章节' },
  ];
  const picked = materialContext.takeChunks(chunks, ['笔记'], 1600, [], { pageFrom: 160, pageTo: 230 });
  assert.ok(picked.some((chunk) => chunk.page === 217));
  assert.ok(!picked.some((chunk) => chunk.page === 300));

  const examples = materialContext.extractExamples(picked, 3);
  assert.equal(examples.length, 1);
  assert.equal(examples[0].page, 217);
  assert.ok(examples[0].text.includes('例 6-2'));
  assert.ok(examples[0].text.includes('极坐标图'));
});
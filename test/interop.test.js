'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createPairing, PAIR_CODE_TTL_MS, TOKEN_TTL_MS, timingEqual } = require('../src/main/interop/pairing.js');
const { createStaticHandler, MIME } = require('../src/main/interop/static.js');
const { createHandlers, INTEROP_SCHEMA_VERSION } = require('../src/main/interop/router.js');
const { createPluginGateway } = require('../src/main/interop/plugins.js');

test('pairing: 配对码有效、过期与消费', () => {
  let clock = 1000;
  const pairing = createPairing({ now: () => clock });
  const { code } = pairing.issuePairCode();
  assert.strictEqual(code.length, 6);
  assert.strictEqual(pairing.verifyPairCode(code), true);
  const wrong = code === '000000' ? '111111' : '000000';
  assert.strictEqual(pairing.verifyPairCode(wrong), false);
  clock += PAIR_CODE_TTL_MS + 1;
  assert.strictEqual(pairing.verifyPairCode(code), false);
});

test('pairing: 消费后配对码失效', () => {
  const pairing = createPairing();
  const { code } = pairing.issuePairCode();
  assert.strictEqual(pairing.verifyPairCode(code), true);
  pairing.consumePairCode();
  assert.strictEqual(pairing.verifyPairCode(code), false);
});

test('pairing: 令牌签发、过期与撤销', () => {
  let clock = 5000;
  const pairing = createPairing({ now: () => clock });
  const { token } = pairing.issueToken();
  assert.strictEqual(pairing.verifyToken(token), true);
  assert.strictEqual(pairing.verifyToken('nope'), false);
  clock += TOKEN_TTL_MS + 1;
  assert.strictEqual(pairing.verifyToken(token), false);

  const second = pairing.issueToken();
  assert.strictEqual(pairing.verifyToken(second.token), true);
  pairing.revokeAll();
  assert.strictEqual(pairing.verifyToken(second.token), false);
});

test('timingEqual: 不等长与相等', () => {
  assert.strictEqual(timingEqual('abc', 'abc'), true);
  assert.strictEqual(timingEqual('abc', 'abcd'), false);
  assert.strictEqual(timingEqual('', ''), false);
});

test('static: MIME 映射与目录穿越拦截', () => {
  assert.strictEqual(MIME['.css'], 'text/css; charset=utf-8');
  assert.strictEqual(MIME['.js'], 'text/javascript; charset=utf-8');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interop-static-'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>t</title>', 'utf8');
  const handler = createStaticHandler({ root: dir });

  const res = { writeHead() {}, end() {} };
  assert.strictEqual(handler.serve({ method: 'HEAD' }, res, '/index.html'), true);
  assert.strictEqual(handler.serve({ method: 'HEAD' }, res, '/../secret.txt'), false);
  assert.strictEqual(handler.serve({ method: 'HEAD' }, res, '/not-found.js'), false);

  fs.rmSync(dir, { recursive: true, force: true });
});

test('router: ping 结构稳定', () => {
  const handlers = createHandlers({
    translationReview: null,
    getDeviceId: () => 'device-1',
    getVersion: () => '9.9.9',
    getBuildTime: () => '2026-12-07T09:42:00.000Z',
  });
  const pong = handlers.ping();
  assert.strictEqual(pong.app, 'StudyStudio');
  assert.strictEqual(pong.version, '9.9.9');
  assert.strictEqual(pong.buildTime, '2026-12-07T09:42:00.000Z');
  assert.strictEqual(pong.deviceId, 'device-1');
  assert.strictEqual(pong.schemaVersion, INTEROP_SCHEMA_VERSION);
});

test('router: 缺卡片 id 抛 E_BAD_REQUEST', () => {
  const handlers = createHandlers({ translationReview: {} });
  assert.throws(() => handlers.submitReview({}), (error) => error.code === 'E_BAD_REQUEST');
});

test('router: 复习/错题/笔记/待办 DTO 映射', () => {
  const note = { id: 'n1', title: 'T', content: 'line1\nline2', updatedAt: '2026-01-01', tags: ['a'] };
  const fakeDb = {
    getTodayReviewQueue: () => ({
      date: '2026-12-07',
      total: 1,
      groups: [{
        key: 'math',
        label: '数学',
        count: 1,
        items: [{
          id: 'wrong_1', content: '题目', answer: '答案', category: 'math',
          paper_title: '试卷A', review_stage: 2, next_review_at: '2026-12-07', images: ['x'],
        }],
      }],
    }),
    getWrongQuestions: () => [{
      id: 'wrong_1', content: '题目', answer: '答案', category: 'math',
      paper_title: '试卷A', review_stage: 2, next_review_at: '2026-12-07', images: [],
    }],
    reviewWrongQuestion: () => ({
      id: 'wrong_1', content: '题目', answer: '答案', category: 'math',
      paper_title: '试卷A', review_stage: 3, next_review_at: '2026-12-08', images: [],
    }),
    getNotes: () => ({ total: 1, items: [note] }),
    getNote: (id) => (id === 'n1' ? note : null),
    getDailyTodos: () => ({
      date: '2026-12-07',
      summary: { total: 1, active: 1, done: 0, percent: 0 },
      overdue: [],
      items: [{
        id: 't1', title: '背单词', kind: 'custom', status: 'todo',
        progress: 0, percent: 0, target: { value: 1 },
      }],
    }),
    updateTodoInstance: () => ({
      id: 't1', title: '背单词', kind: 'custom', status: 'done',
      progress: 1, percent: 100, target: { value: 1 },
    }),
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });

  const today = handlers.todayReview();
  assert.strictEqual(today.total, 1);
  assert.strictEqual(today.groups[0].label, '数学');
  assert.strictEqual(today.groups[0].items[0].hasImages, true);

  const wrong = handlers.listWrong({});
  assert.strictEqual(wrong.items[0].paperTitle, '试卷A');
  assert.strictEqual(wrong.items[0].hasImages, false);

  const reviewed = handlers.reviewWrong({ id: 'wrong_1', outcome: 'remembered' });
  assert.strictEqual(reviewed.item.stage, 3);

  const notes = handlers.listNotes({});
  assert.strictEqual(notes.total, 1);
  assert.strictEqual(notes.items[0].preview, 'line1 line2');

  assert.strictEqual(handlers.getNote('n1').content, 'line1\nline2');
  assert.throws(() => handlers.getNote('nope'), (error) => error.code === 'E_NOTE_NOT_FOUND');

  const todos = handlers.listTodos();
  assert.strictEqual(todos.items[0].title, '背单词');
  assert.strictEqual(handlers.toggleTodo({ id: 't1', status: 'done' }).item.status, 'done');
  assert.throws(() => handlers.toggleTodo({}), (error) => error.code === 'E_BAD_REQUEST');
});

test('router: 无 database 时抛 E_INTEROP_NO_DATA', () => {
  const handlers = createHandlers({ translationReview: null });
  assert.throws(() => handlers.listTodos(), (error) => error.code === 'E_INTEROP_NO_DATA');
});

test('router: 试卷与题目 DTO、资产路径改写', () => {
  const fakeDb = {
    getPapers: () => [{
      id: 'p1', title: '卷1', type: 'national', year: 2024, province: null,
      subject_id: 'math', actual_question_count: 2, missing_answer_count: 1, created_at: '2026-01-01',
    }],
    getQuestionsByPaperId: () => [{
      id: 'q1', type: 'single', order_num: 1,
      content_html: '<p>题干 <img src="openexam-asset://question-assets/q1/a.webp"></p>',
      material_html: '<p>材料 $x^2$</p>',
      options: [{ key: 'A', value: '选项 $1$' }],
      answer: 'A',
      analysis_html: '<p>解析</p>',
      answerImages: ['openexam-asset://question-assets/answers/q1/b.png'],
      has_material: true,
    }],
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });

  const papers = handlers.listPapers();
  assert.strictEqual(papers.items[0].questionCount, 2);
  assert.strictEqual(papers.items[0].missingAnswerCount, 1);

  const data = handlers.getPaperQuestions({ paperId: 'p1' });
  const question = data.items[0];
  assert.ok(question.content.includes('asset/q1/a.webp'));
  assert.ok(!question.content.includes('openexam-asset://'));
  assert.strictEqual(question.material, '<p>材料 $x^2$</p>');
  assert.strictEqual(question.options[0].text, '选项 $1$');
  assert.deepStrictEqual(question.answerImages, ['asset/answers/q1/b.png']);
  assert.strictEqual(question.hasMaterial, true);
  assert.throws(() => handlers.getPaperQuestions({}), (error) => error.code === 'E_BAD_REQUEST');
});

test('router: 移动端交卷写入练习记录', () => {
  const saved = [];
  const fakeDb = { savePracticeRecord: (record) => saved.push(record) };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });

  const result = handlers.savePractice({
    paperId: 'p1',
    category: 'math',
    subCategory: null,
    startTime: '2026-12-07T10:00:00.000Z',
    endTime: '2026-12-07T10:05:00.000Z',
    duration: 300000,
    answers: { q1: 'A', q2: ['A', 'B'] },
    correctCount: 1,
    totalCount: 2,
    accuracy: 50,
    score: 50,
  });

  assert.strictEqual(saved.length, 1);
  const record = saved[0];
  assert.strictEqual(record.status, 'completed');
  assert.strictEqual(record.paperId, 'p1');
  assert.strictEqual(record.accuracy, 50);
  assert.strictEqual(record.score, 50);
  assert.strictEqual(record.meta.source, 'mobile');
  assert.deepStrictEqual(record.answers, { q1: 'A', q2: ['A', 'B'] });
  assert.strictEqual(result.correctCount, 1);
  assert.throws(() => handlers.savePractice({}), (error) => error.code === 'E_BAD_REQUEST');
});

test('router: 错题收录使用数据库原始题目快照', () => {
  const calls = [];
  const fakeDb = {
    readQuestionById: (id) => ({ id, answer: 'A' }),
    addWrongQuestion: (...args) => calls.push(args),
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });

  const result = handlers.collectWrong({
    paperId: 'p1',
    items: [
      { questionId: 'q1', userAnswer: 'B' },
      { questionId: 'q2', userAnswer: ['A', 'C'] },
    ],
  });

  assert.strictEqual(result.added, 2);
  assert.strictEqual(calls.length, 2);
  assert.deepStrictEqual(calls[0], ['q1', 'p1', 'B', 'A', null]);
  assert.deepStrictEqual(calls[1], ['q2', 'p1', 'AC', 'A', null]);
  assert.deepStrictEqual(handlers.collectWrong({ paperId: 'p1', items: [] }), { added: 0 });
});

test('router: 加入今日复习与学习概览', () => {
  const calls = [];
  const fakeDb = {
    addWrongQuestionToTodayReview: (id) => {
      calls.push(id);
      return {
        id, content: '题目', answer: 'A', category: 'math', paper_title: '卷',
        review_stage: 0, next_review_at: '2026-12-07', images: [],
      };
    },
    getTodayStats: () => ({ total: 10, correct: 7, duration: 25, sessions: 2 }),
    getStreakDays: () => 3,
    getDailyStats: () => [
      { date: '2026-12-06', sessions: 1, total: 5, correct: 4, duration: 120 },
      { date: '2026-12-07', sessions: 2, total: 10, correct: 7, duration: 1500 },
    ],
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });

  const added = handlers.addWrongToToday({ id: 'wrong_1' });
  assert.deepStrictEqual(calls, ['wrong_1']);
  assert.strictEqual(added.item.content, '题目');
  assert.throws(() => handlers.addWrongToToday({}), (error) => error.code === 'E_BAD_REQUEST');

  const stats = handlers.getStats({ days: 7 });
  assert.strictEqual(stats.today.total, 10);
  assert.strictEqual(stats.today.accuracy, 70);
  assert.strictEqual(stats.streak, 3);
  assert.strictEqual(stats.daily[0].accuracy, 80);
  assert.strictEqual(stats.daily[1].minutes, 25);
});

test('router: AI 助教参数与错误码', async () => {
  let captured = null;
  const handlers = createHandlers({
    translationReview: null,
    aiComplete: async (settings, options) => {
      captured = { settings, options };
      return { success: true, content: '答案' };
    },
    getAISettings: () => ({ provider: 'openai' }),
  });

  const result = await handlers.aiChat({
    messages: [
      { role: 'user', content: ' 问题 ' },
      { role: 'system', content: '被过滤' },
    ],
  });
  assert.strictEqual(result.answer, '答案');
  assert.strictEqual(captured.options.messages.length, 1);
  assert.strictEqual(captured.options.messages[0].content, ' 问题 ');
  assert.ok(captured.options.maxTokens > 0);

  await assert.rejects(() => handlers.aiChat({}), (error) => error.code === 'E_BAD_REQUEST');

  const noKey = createHandlers({
    translationReview: null,
    aiComplete: async () => ({ success: true, content: '' }),
    getAISettings: () => null,
  });
  await assert.rejects(
    () => noKey.aiChat({ messages: [{ role: 'user', content: 'hi' }] }),
    (error) => error.code === 'E_AI_NOT_CONFIGURED',
  );

  const failing = createHandlers({
    translationReview: null,
    aiComplete: async () => ({ success: false, error: 'boom' }),
    getAISettings: () => ({}),
  });
  await assert.rejects(
    () => failing.aiChat({ messages: [{ role: 'user', content: 'hi' }] }),
    (error) => error.code === 'E_AI_FAILED',
  );
});

test('router: 错题科目筛选与科目列表', () => {
  let received = null;
  const fakeDb = {
    getWrongQuestions: (options) => { received = options; return []; },
    getWrongQuestionCategories: () => ['math', 'english'],
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });

  handlers.listWrong({ query: '极限', category: 'math', sourceType: 'platform' });
  assert.strictEqual(received.category, 'math');
  assert.strictEqual(received.query, '极限');
  assert.strictEqual(received.sourceType, 'platform');
  assert.deepStrictEqual(handlers.listWrongCategories(), { categories: ['math', 'english'] });
});

test('router: 写作模板列表与缺省兜底', () => {
  const fakeService = {
    listTemplates: () => ({
      ok: true,
      templates: [{
        id: 'wtpl_1',
        title: '导入卷',
        subtitle: '副标题',
        themeColor: '#123456',
        examLevel: '六级',
        blocks: [{ seg: 1, role: '开头', intent: '' }],
        sentences: [{ id: 's1', block: 1, seq: 1, functionTag: '功能句', advanced: 'Hello', zh: '你好', tips: ['tip'] }],
      }],
    }),
  };
  const handlers = createHandlers({ translationReview: null, writingService: fakeService });
  const data = handlers.listWritingTemplates();
  assert.strictEqual(data.templates.length, 1);
  assert.strictEqual(data.templates[0].sentences[0].advanced, 'Hello');
  assert.strictEqual(data.templates[0].imported, true);

  const empty = createHandlers({ translationReview: null });
  assert.deepStrictEqual(empty.listWritingTemplates(), { templates: [] });

  const throwing = createHandlers({
    translationReview: null,
    writingService: { listTemplates: () => { throw new Error('尚未初始化'); } },
  });
  assert.deepStrictEqual(throwing.listWritingTemplates(), { templates: [] });
});

test('router: 词卡搜索与分类筛选透传', () => {
  let received = null;
  const fakeTR = {
    listCards: (filters) => {
      received = filters;
      return [{ id: 'c1', deck_id: 'd1', focus_en: 'apple', hint_zh: '苹果', primary_category: 'new' }];
    },
  };
  const handlers = createHandlers({ translationReview: fakeTR });

  const data = handlers.listCards({ deckId: 'd1', keyword: 'app', category: 'new', limit: '50' });
  assert.strictEqual(received.deckId, 'd1');
  assert.strictEqual(received.keyword, 'app');
  assert.strictEqual(received.category, 'new');
  assert.strictEqual(data.items[0].focusEn, 'apple');

  handlers.listCards({ deckId: 'd1', category: 'unknown' });
  assert.strictEqual(received.category, undefined);

  handlers.listCards({ deckId: 'd1', keyword: 'x'.repeat(200) });
  assert.strictEqual(received.keyword.length, 100);
});



test('plugin gateway: 目录过滤与排序（只认插件清单）', () => {
  const service = {
    scanAll: () => ({
      entries: [
        {
          id: 'math-diagram', name: '数学图示', version: '1.0.0', availability: 'ready',
          mobile: {
            interfaceVersion: 1, view: 'form', label: '数学图示', order: 20,
            form: {
              fields: [{ name: 'text', label: '题目', type: 'textarea', required: true }],
              submit: { label: '识别题目', builtin: 'extract', input: { text: '$text' } },
            },
          },
        },
        {
          id: 'p2', name: 'P2', availability: 'ready',
          mobile: { interfaceVersion: 1, view: 'form', label: 'P2', order: 10 },
        },
        { id: 'p3', name: 'P3', invalid: true, mobile: { view: 'form' } },
        { id: 'p4', name: 'P4', availability: 'ready', mobile: { interfaceVersion: 2, view: 'form' } },
        { id: 'p5', name: 'P5', availability: 'ready' },
        { id: 'p6', name: 'P6', availability: 'ready', mobile: { view: 'form' } },
      ],
    }),
    listPlugins: () => ([
      { id: 'math-diagram', enabled: true },
      { id: 'p2', enabled: true },
      { id: 'p6', enabled: false },
    ]),
  };
  const gateway = createPluginGateway({ pluginsService: service });
  const data = gateway.listMobilePlugins();

  assert.deepStrictEqual(data.plugins.map((item) => item.id), ['p2', 'math-diagram']);
  assert.strictEqual(data.plugins[1].label, '数学图示');
  assert.strictEqual(data.plugins[1].form.fields[0].name, 'text');
});

test('plugin gateway: 声明式动作解析与执行', async () => {
  let captured = null;
  const service = {
    scanAll: () => ({
      entries: [{
        id: 'math-diagram', name: '数学图示', availability: 'ready',
        mobile: {
          interfaceVersion: 1, view: 'form', label: '数学图示',
          form: {
            fields: [{ name: 'text', label: '题目', type: 'textarea', required: true }],
            submit: { label: '识别题目', builtin: 'extract', input: { text: '$text' } },
          },
        },
      }],
    }),
    listPlugins: () => ([{ id: 'math-diagram', enabled: true }]),
    extract: async (payload) => {
      captured = payload;
      return { success: true, ir: { kind: 'function' }, echo: payload.text };
    },
  };
  const gateway = createPluginGateway({
    pluginsService: service,
    getAISettings: () => ({ model: 'fake-model' }),
  });

  const result = await gateway.executePluginAction('math-diagram', 'submit', { text: 'f(x)=x^2' });
  assert.strictEqual(captured.pluginId, 'math-diagram');
  assert.strictEqual(captured.text, 'f(x)=x^2');
  assert.strictEqual(captured.settings.model, 'fake-model');
  assert.strictEqual(result.result.echo, 'f(x)=x^2');

  await assert.rejects(
    () => gateway.executePluginAction('nope', 'submit', {}),
    (error) => error.code === 'E_PLUGIN_NOT_FOUND',
  );
  await assert.rejects(
    () => gateway.executePluginAction('math-diagram', 'render', {}),
    (error) => error.code === 'E_PLUGIN_ACTION_NOT_FOUND',
  );
});

test('router: 插件目录与动作转发', async () => {
  const gateway = {
    listMobilePlugins: () => ({ plugins: [{ id: 'p1', label: 'P1', view: 'form' }] }),
    executePluginAction: async (pluginId, action, input) => ({
      action,
      result: { echo: input.text },
      pluginId,
    }),
  };
  const handlers = createHandlers({ translationReview: null, pluginGateway: gateway });

  assert.strictEqual(handlers.listMobilePlugins().plugins[0].id, 'p1');
  const data = await handlers.runPluginAction({ pluginId: 'p1', action: 'submit', input: { text: 'x' } });
  assert.strictEqual(data.result.echo, 'x');

  await assert.rejects(
    () => handlers.runPluginAction({}),
    (error) => error.code === 'E_BAD_REQUEST',
  );
});

test('plugin gateway: steps 管线（extract → solve）', async () => {
  const calls = [];
  const service = {
    scanAll: () => ({
      entries: [{
        id: 'math-diagram', name: '数学图示', availability: 'ready',
        mobile: {
          interfaceVersion: 1, view: 'form',
          form: {
            fields: [{ name: 'text', label: '题目', type: 'textarea', required: true }],
            submit: {
              label: '识别并计算',
              steps: [
                { builtin: 'extract', input: { text: '$text' } },
                { builtin: 'solve', input: { ir: '$previous.ir' } },
              ],
            },
          },
        },
      }],
    }),
    listPlugins: () => ([{ id: 'math-diagram', enabled: true }]),
    extract: async (payload) => {
      calls.push(['extract', payload]);
      return { success: true, ir: { kind: 'function', expr: 'x^2' } };
    },
    solve: async (payload) => {
      calls.push(['solve', payload]);
      return { success: true, result: { kind: 'function', approx: false } };
    },
  };
  const gateway = createPluginGateway({ pluginsService: service });
  const out = await gateway.executePluginAction('math-diagram', 'submit', { text: 'y=x^2' });

  assert.deepStrictEqual(out.chain.map((item) => item.builtin), ['extract', 'solve']);
  assert.strictEqual(calls[0][1].text, 'y=x^2');
  assert.strictEqual(calls[1][1].ir.expr, 'x^2');
  assert.strictEqual(out.result.result.kind, 'function');
});

test('router: 学习中心概览（学科分类 + 今日/7天）', () => {
  const fakeDb = {
    getPracticeStats: () => ({ totalQuestions: 100, totalDone: 40, wrongCount: 5, accuracy: 70 }),
    getCategoryStats: () => ([
      { category: 'math', label: '数学', total: 50, done: 20, accuracy: 80, notes: 2 },
    ]),
    getTodayStats: () => ({ total: 10, correct: 7, duration: 20, sessions: 1 }),
    getStreakDays: () => 3,
    getDailyStats: () => ([{ date: '2026-12-07', total: 10, correct: 7, duration: 600 }]),
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });
  const data = handlers.learnOverview();

  assert.strictEqual(data.practice.totalQuestions, 100);
  assert.strictEqual(data.practice.wrongCount, 5);
  assert.strictEqual(data.categories[0].label, '数学');
  assert.strictEqual(data.categories[0].accuracy, 80);
  assert.strictEqual(data.today.accuracy, 70);
  assert.strictEqual(data.streak, 3);
  assert.strictEqual(data.daily.length, 1);
});

test('router: 知识图谱树简化与返回', () => {
  const fakeDb = {
    getKnowledgeGraph: () => ({
      configured: true,
      tree: [{
        id: 'subject:math',
        label: '数学',
        type: 'subject',
        count: 5,
        children: [{ id: 'm1', label: '高等数学', type: 'module', count: 5, children: [] }],
      }],
    }),
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });
  const data = handlers.learnGraph();

  assert.strictEqual(data.configured, true);
  assert.strictEqual(data.tree[0].label, '数学');
  assert.strictEqual(data.tree[0].count, 5);
  assert.strictEqual(data.tree[0].children[0].label, '高等数学');
});

test('router: 知识图谱节点取题（分类/章节/知识点透传）', () => {
  let captured = null;
  const fakeDb = {
    getQuestionsByKnowledge: (options) => {
      captured = options;
      return [{
        id: 'q1',
        type: 'single',
        content_html: '<p>题干</p>',
        options: [{ key: 'A', value: '选项' }],
        answer: 'A',
        analysis_html: '',
        answerImages: [],
        has_material: false,
        order_num: 1,
      }];
    },
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });
  const data = handlers.knowledgeQuestions({
    category: 'math', subCategory: 'gaoshu', chapter: '极限', point: '等价无穷小', limit: '20',
  });

  assert.strictEqual(captured.category, 'math');
  assert.strictEqual(captured.subCategory, 'gaoshu');
  assert.strictEqual(captured.chapter, '极限');
  assert.strictEqual(captured.point, '等价无穷小');
  assert.strictEqual(captured.limit, 20);
  assert.ok(data.items[0].content.includes('题干'));
  assert.strictEqual(data.items[0].options[0].key, 'A');
  assert.throws(() => handlers.knowledgeQuestions({}), (error) => error.code === 'E_BAD_REQUEST');
});

test('router: 知识图谱作答判分与练习记录回写', () => {
  const saved = [];
  const wrongCalls = [];
  const fakeDb = {
    getQuestionsByIds: () => ([
      { id: 'q1', type: 'single', answer: 'A', paper_id: 'p1', category: 'math', sub_category: 'gaoshu' },
      { id: 'q2', type: 'multiple', answer: 'AB', paper_id: 'p1' },
      { id: 'q3', type: 'subjective', answer: '', paper_id: 'p1' },
    ]),
    savePracticeRecord: (record) => saved.push(record),
    addWrongQuestion: (...args) => wrongCalls.push(args),
  };
  const handlers = createHandlers({ translationReview: null, database: fakeDb });
  const result = handlers.learnSubmit({
    answers: { q1: 'B', q2: ['A', 'B'], q3: '略' },
    category: 'math',
    subCategory: 'gaoshu',
    chapter: '极限',
    point: '等价无穷小',
    duration: 1200,
  });

  assert.strictEqual(result.correctCount, 1);
  assert.strictEqual(result.gradedCount, 2);
  assert.strictEqual(result.totalCount, 3);
  assert.strictEqual(result.accuracy, 50);
  assert.strictEqual(result.wrongAdded, 1);

  assert.strictEqual(saved.length, 1);
  assert.strictEqual(saved[0].status, 'completed');
  assert.strictEqual(saved[0].paperId, 'p1');
  assert.strictEqual(saved[0].accuracy, 50);
  assert.strictEqual(saved[0].meta.source, 'mobile-knowledge');
  assert.deepStrictEqual(saved[0].meta.questionIds, ['q1', 'q2', 'q3']);
  assert.strictEqual(wrongCalls[0][0], 'q1');
  assert.throws(() => handlers.learnSubmit({}), (error) => error.code === 'E_BAD_REQUEST');
});

test('router: AI 出卷生成与保存', async () => {
  let capturedConfig = null;
  const saved = [];
  const handlers = createHandlers({
    translationReview: null,
    getAISettings: () => ({ model: 'fake' }),
    aiGeneratePaper: async (settings, config) => {
      capturedConfig = config;
      return { success: true, questions: [{ id: 'q1', type: 'single', content: '题' }] };
    },
    database: {
      saveAIPaper: (paper, questions) => {
        saved.push({ paper, questions });
        return { paperId: 'p1', title: paper.title };
      },
    },
  });

  const generated = await handlers.aiGenerate({ config: { category: 'english', count: 99, difficulty: 9 } });
  assert.strictEqual(generated.count, 1);
  assert.strictEqual(capturedConfig.category, 'english');
  assert.strictEqual(capturedConfig.count, 20);
  assert.strictEqual(capturedConfig.difficulty, 5);

  const saveResult = handlers.aiSavePaper({
    paper: { title: 'AI 卷', category: 'english', difficulty: 2 },
    questions: [{ id: 'q1' }],
  });
  assert.strictEqual(saveResult.paperId, 'p1');
  assert.strictEqual(saved[0].paper.type, 'ai_exam');
  assert.strictEqual(saved[0].questions.length, 1);

  const noKey = createHandlers({ translationReview: null, getAISettings: () => null, aiGeneratePaper: async () => ({}) });
  await assert.rejects(
    () => noKey.aiGenerate({ config: {} }),
    (error) => error.code === 'E_AI_NOT_CONFIGURED',
  );
});

test('server: 资产出口只读取 resolver 白名单路径', async () => {
  const { createInteropServer, listen } = require('../src/main/interop/server.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'interop-asset-'));
  const file = path.join(dir, 'a.png');
  fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

  const pairing = createPairing();
  const handlers = createHandlers({ translationReview: null, database: null });
  const { server } = createInteropServer({
    pairing,
    handlers,
    staticRoot: path.resolve(__dirname, '..', 'dist'),
    assetResolver: (relative) => (relative === 'q/a.png' ? file : ''),
  });
  const port = await listen(server, 0);
  const base = `http://127.0.0.1:${port}`;

  try {
    const found = await fetch(`${base}/asset/q/a.png`);
    assert.strictEqual(found.status, 200);
    assert.strictEqual(found.headers.get('content-type'), 'image/png');
    assert.strictEqual((await found.arrayBuffer()).byteLength, 4);

    const missing = await fetch(`${base}/asset/q/none.png`);
    assert.strictEqual(missing.status, 404);
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('server: 端到端 ping / 静态 / 鉴权 / 配对 / 取数', async () => {
  const { createInteropServer, listen } = require('../src/main/interop/server.js');
  const pairing = createPairing();
  const { code } = pairing.issuePairCode();
  const handlers = createHandlers({
    translationReview: null,
    getDeviceId: () => 'dev-smoke',
    getVersion: () => '1.0.0',
  });
  handlers.listDecks = () => ({ decks: [{ id: 'd1', name: 'Demo', cardCount: 1, newCount: 1, dueCount: 0 }] });

  const staticRoot = path.resolve(__dirname, '..', 'dist');
  const { server } = createInteropServer({ pairing, handlers, staticRoot });
  const port = await listen(server, 0);
  const base = `http://127.0.0.1:${port}`;

  try {
    const ping = await fetch(`${base}/api/v1/ping`).then((res) => res.json());
    assert.strictEqual(ping.ok, true);
    assert.strictEqual(ping.data.deviceId, 'dev-smoke');

    const version = await fetch(`${base}/version`);
    assert.strictEqual(version.status, 200);
    const versionText = await version.text();
    assert.ok(versionText.includes('StudyStudio 1.0.0'));
    assert.ok(versionText.includes('build:'));

    if (fs.existsSync(path.join(staticRoot, 'mobile.html'))) {
      const html = await fetch(`${base}/mobile.html`);
      assert.strictEqual(html.status, 200);
      assert.ok((await html.text()).includes('mobile-root'));
    }

    const unauth = await fetch(`${base}/api/v1/decks`);
    assert.strictEqual(unauth.status, 401);

    const wrongCode = code === '000000' ? '111111' : '000000';
    const badPair = await fetch(`${base}/api/v1/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: wrongCode }),
    });
    assert.strictEqual(badPair.status, 401);

    const okPair = await fetch(`${base}/api/v1/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    }).then((res) => res.json());
    assert.strictEqual(okPair.ok, true);

    const decks = await fetch(`${base}/api/v1/decks`, {
      headers: { Authorization: `Bearer ${okPair.data.token}` },
    }).then((res) => res.json());
    assert.strictEqual(decks.ok, true);
    assert.strictEqual(decks.data.decks[0].name, 'Demo');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
test('router: 卡片下发固定词块并转发跟打记录', () => {
  let recorded = null;
  const fakeTR = {
    getPracticeCard: (id) => ({
      id,
      focusEn: 'make a difference',
      focusBlocks: ['make', 'a', 'difference'],
      promptZh: '产生影响',
    }),
  };
  const fakeQuiz = {
    recordTyping: (payload) => {
      recorded = payload;
      return { ok: true, result: 'pass', hitRatio: payload.hitRatio };
    },
  };
  const handlers = createHandlers({ translationReview: fakeTR, quizSession: fakeQuiz });

  const card = handlers.getCard('c1');
  assert.deepStrictEqual(card.focusBlocks, ['make', 'a', 'difference']);
  assert.strictEqual(card.focusEn, 'make a difference');
  assert.strictEqual(card.promptZh, '产生影响');

  const result = handlers.recordTyping({
    cardId: 'c1', hitRatio: 1, targetTokens: 18, correctTokens: 18, durationMs: 3200,
  });
  assert.strictEqual(result.result, 'pass');
  assert.strictEqual(recorded.cardId, 'c1');
  assert.strictEqual(recorded.hitRatio, 1);
  assert.strictEqual(recorded.targetTokens, 18);
  assert.strictEqual(recorded.correctTokens, 18);
  assert.strictEqual(recorded.durationMs, 3200);
  assert.strictEqual(recorded.sessionId, '');
});

test('router: 跟打记录缺卡片 id 或数据域时拒绝', () => {
  const noData = createHandlers({ translationReview: {} });
  assert.throws(() => noData.recordTyping({ cardId: 'c1' }), (error) => error.code === 'E_INTEROP_NO_DATA');

  const handlers = createHandlers({
    translationReview: {},
    quizSession: { recordTyping: () => ({ ok: true }) },
  });
  assert.throws(() => handlers.recordTyping({}), (error) => error.code === 'E_BAD_REQUEST');
});
test('server: 卡片 AI 生成例句与分类路由透传卡片 id', async () => {
  const { createInteropServer, listen } = require('../src/main/interop/server.js');
  const pairing = createPairing();
  const { token } = pairing.issueToken();
  const calls = [];
  const handlers = createHandlers({ translationReview: null });
  handlers.generateCardExample = async (payload) => {
    calls.push({ kind: 'example', payload });
    return { exampleEn: 'A new example.', exampleZh: '一个新例句。' };
  };
  handlers.classifyCardByAI = async (payload) => {
    calls.push({ kind: 'classify', payload });
    return { category: 'writing', reason: '可用于作文' };
  };

  const { server } = createInteropServer({
    pairing,
    handlers,
    staticRoot: path.resolve(__dirname, '..', 'dist'),
  });
  const port = await listen(server, 0);
  const base = `http://127.0.0.1:${port}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  try {
    const example = await fetch(`${base}/api/v1/cards/c1/example/generate`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ hintZh: '产生影响' }),
    }).then((res) => res.json());
    assert.strictEqual(example.ok, true);
    assert.strictEqual(example.data.exampleEn, 'A new example.');
    assert.strictEqual(calls[0].payload.cardId, 'c1');
    assert.strictEqual(calls[0].payload.hintZh, '产生影响');

    const classify = await fetch(`${base}/api/v1/cards/c1/classify`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ focusEn: 'make a difference' }),
    }).then((res) => res.json());
    assert.strictEqual(classify.ok, true);
    assert.strictEqual(classify.data.category, 'writing');
    assert.strictEqual(calls[1].payload.cardId, 'c1');
    assert.strictEqual(calls[1].payload.focusEn, 'make a difference');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
test('server: 卡片长难句/记忆树/笔记/改判路由透传', async () => {
  const { createInteropServer, listen } = require('../src/main/interop/server.js');
  const pairing = createPairing();
  const { token } = pairing.issueToken();
  const calls = [];
  const handlers = createHandlers({ translationReview: null });
  handlers.breakCardSentence = async (payload) => {
    calls.push({ kind: 'sentence', payload });
    return { ok: true, mode: 'rule', parse: { en: 'x', main: [], parts: [] } };
  };
  handlers.cardRelationTree = (payload) => {
    calls.push({ kind: 'relations', payload });
    return { ok: true, tree: { root: { text: 'x' }, branches: [] } };
  };
  handlers.getCardNote = (payload) => {
    calls.push({ kind: 'getNote', payload });
    return { ok: true, note: '旧笔记' };
  };
  handlers.setCardNote = (payload) => {
    calls.push({ kind: 'setNote', payload });
    return { ok: true, note: payload.note };
  };
  handlers.overrideCardRating = (payload) => {
    calls.push({ kind: 'rating', payload });
    return { ok: true, overrideId: 'ovr1' };
  };
  handlers.undoCardRating = (payload) => {
    calls.push({ kind: 'undo', payload });
    return { ok: true };
  };

  const { server } = createInteropServer({
    pairing,
    handlers,
    staticRoot: path.resolve(__dirname, '..', 'dist'),
  });
  const port = await listen(server, 0);
  const base = `http://127.0.0.1:${port}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  try {
    const sentence = await fetch(`${base}/api/v1/cards/c1/sentence`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ example: 'A long sentence.' }),
    }).then((res) => res.json());
    assert.strictEqual(sentence.ok, true);
    assert.strictEqual(calls[0].payload.cardId, 'c1');
    assert.strictEqual(calls[0].payload.example, 'A long sentence.');

    const relations = await fetch(`${base}/api/v1/cards/c1/relations`, { headers }).then((res) => res.json());
    assert.strictEqual(relations.ok, true);
    assert.strictEqual(calls[1].payload.cardId, 'c1');

    const note = await fetch(`${base}/api/v1/cards/c1/note`, { headers }).then((res) => res.json());
    assert.strictEqual(note.data.note, '旧笔记');
    assert.strictEqual(calls[2].payload.cardId, 'c1');

    const saved = await fetch(`${base}/api/v1/cards/c1/note`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ note: '新笔记' }),
    }).then((res) => res.json());
    assert.strictEqual(saved.data.note, '新笔记');
    assert.strictEqual(calls[3].payload.note, '新笔记');

    const rating = await fetch(`${base}/api/v1/cards/c1/rating`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ newRating: 3 }),
    }).then((res) => res.json());
    assert.strictEqual(rating.data.overrideId, 'ovr1');
    assert.strictEqual(calls[4].payload.newRating, 3);

    const undo = await fetch(`${base}/api/v1/cards/c1/rating/undo`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ overrideId: 'ovr1' }),
    }).then((res) => res.json());
    assert.strictEqual(undo.ok, true);
    assert.strictEqual(calls[5].payload.overrideId, 'ovr1');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
test('server: 推荐表达列表/生成/确认/改/删路由透传', async () => {
  const { createInteropServer, listen } = require('../src/main/interop/server.js');
  const pairing = createPairing();
  const { token } = pairing.issueToken();
  const calls = [];
  const handlers = createHandlers({ translationReview: null });
  handlers.listCardRecommends = (payload) => {
    calls.push({ kind: 'list', payload });
    return { ok: true, items: [{ id: 'r1', en: 'make a difference', zh: '起作用', status: 'pending' }] };
  };
  handlers.generateCardRecommends = async (payload) => {
    calls.push({ kind: 'generate', payload });
    return { ok: true, reused: false, items: [], reason: '' };
  };
  handlers.confirmCardRecommend = (payload) => {
    calls.push({ kind: 'confirm', payload });
    return { ok: true, item: { id: payload.id, status: 'confirmed' } };
  };
  handlers.editCardRecommend = (payload) => {
    calls.push({ kind: 'edit', payload });
    return { ok: true, item: { id: payload.id, en: payload.en, zh: payload.zh } };
  };
  handlers.removeCardRecommend = (payload) => {
    calls.push({ kind: 'remove', payload });
    return { ok: true, id: payload.id };
  };

  const { server } = createInteropServer({
    pairing,
    handlers,
    staticRoot: path.resolve(__dirname, '..', 'dist'),
  });
  const port = await listen(server, 0);
  const base = `http://127.0.0.1:${port}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  try {
    const list = await fetch(`${base}/api/v1/cards/c1/recommends`, { headers }).then((res) => res.json());
    assert.strictEqual(list.data.items[0].en, 'make a difference');
    assert.strictEqual(calls[0].payload.cardId, 'c1');

    const generated = await fetch(`${base}/api/v1/cards/c1/recommends/generate`, {
      method: 'POST',
      headers,
      body: '{}',
    }).then((res) => res.json());
    assert.strictEqual(generated.ok, true);
    assert.strictEqual(calls[1].payload.cardId, 'c1');

    const confirmed = await fetch(`${base}/api/v1/cards/c1/recommends/confirm`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'r1' }),
    }).then((res) => res.json());
    assert.strictEqual(confirmed.data.item.status, 'confirmed');
    assert.strictEqual(calls[2].payload.id, 'r1');

    const edited = await fetch(`${base}/api/v1/cards/c1/recommends/edit`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'r1', en: 'make a big difference', zh: '起大作用' }),
    }).then((res) => res.json());
    assert.strictEqual(edited.data.item.en, 'make a big difference');
    assert.strictEqual(calls[3].payload.zh, '起大作用');

    const removed = await fetch(`${base}/api/v1/cards/c1/recommends/remove`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'r1' }),
    }).then((res) => res.json());
    assert.strictEqual(removed.data.id, 'r1');
    assert.strictEqual(calls[4].payload.id, 'r1');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('server: 小测会话 start/answer/skip/finish/resume 路由透传', async () => {
  const { createInteropServer, listen } = require('../src/main/interop/server.js');
  const pairing = createPairing();
  const { token } = pairing.issueToken();
  const calls = [];
  const handlers = createHandlers({ translationReview: null });
  handlers.startQuizSession = (payload) => {
    calls.push({ kind: 'start', payload });
    return { ok: true, sessionId: 'qs1', count: 1, items: [{ cardId: 'c1', promptZh: '产生影响' }] };
  };
  handlers.submitQuizAnswer = async (payload) => {
    calls.push({ kind: 'answer', payload });
    return { ok: true, index: 0, grade: { verdict: 'correct', score: 1 } };
  };
  handlers.skipQuizQuestion = (payload) => {
    calls.push({ kind: 'skip', payload });
    return { ok: true, index: 0 };
  };
  handlers.finishQuizSession = (payload) => {
    calls.push({ kind: 'finish', payload });
    return { ok: true };
  };
  handlers.resumeQuizSession = () => {
    calls.push({ kind: 'resume' });
    return { ok: true, session: null };
  };

  const { server } = createInteropServer({
    pairing,
    handlers,
    staticRoot: path.resolve(__dirname, '..', 'dist'),
  });
  const port = await listen(server, 0);
  const base = `http://127.0.0.1:${port}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  try {
    const started = await fetch(`${base}/api/v1/quiz/start`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ scope: {}, count: 10 }),
    }).then((res) => res.json());
    assert.strictEqual(started.data.sessionId, 'qs1');
    assert.strictEqual(calls[0].payload.count, 10);

    const answered = await fetch(`${base}/api/v1/quiz/answer`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId: 'qs1', index: 0, userAnswer: 'make a difference' }),
    }).then((res) => res.json());
    assert.strictEqual(answered.data.grade.verdict, 'correct');
    assert.strictEqual(calls[1].payload.userAnswer, 'make a difference');

    const skipped = await fetch(`${base}/api/v1/quiz/skip`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId: 'qs1', index: 0 }),
    }).then((res) => res.json());
    assert.strictEqual(skipped.ok, true);
    assert.strictEqual(calls[2].payload.index, 0);

    const finished = await fetch(`${base}/api/v1/quiz/finish`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ sessionId: 'qs1' }),
    }).then((res) => res.json());
    assert.strictEqual(finished.ok, true);

    const resumed = await fetch(`${base}/api/v1/quiz/resume`, { headers }).then((res) => res.json());
    assert.strictEqual(resumed.data.ok, true);
    assert.strictEqual(calls[4].kind, 'resume');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
test('server: 导入单词路由透传', async () => {
  const { createInteropServer, listen } = require('../src/main/interop/server.js');
  const pairing = createPairing();
  const { token } = pairing.issueToken();
  const calls = [];
  const handlers = createHandlers({ translationReview: null });
  handlers.importWords = async (payload) => {
    calls.push({ kind: 'import', payload });
    return { ok: true, added: payload.words.length, failed: 0, total: payload.words.length };
  };

  const { server } = createInteropServer({
    pairing,
    handlers,
    staticRoot: path.resolve(__dirname, '..', 'dist'),
  });
  const port = await listen(server, 0);
  const base = `http://127.0.0.1:${port}`;
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };

  try {
    const imported = await fetch(`${base}/api/v1/import/words`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ words: [{ word: 'compete', meaning: '竞争' }] }),
    }).then((res) => res.json());
    assert.strictEqual(imported.ok, true);
    assert.strictEqual(imported.data.added, 1);
    assert.strictEqual(calls[0].payload.words[0].word, 'compete');
  } finally {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
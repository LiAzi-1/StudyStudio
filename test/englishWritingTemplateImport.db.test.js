'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('writing-import-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const writing = require('../src/main/english/writing/service.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
writing.attach({ getDb: () => db });

test.after(() => {
  try { store.closeAll(); } catch { /* 忽略 */ }
});

function sampleTemplate(overrides = {}) {
  return {
    id: 'wtpl_test_1',
    title: '测试模板',
    subtitle: '副标题',
    summary: '骨架摘要',
    questionType: 'custom',
    examLevel: '四级',
    themeColor: '#4f7cff',
    blocks: [{ seg: 1, role: '开头', intent: '只表态' }],
    sentences: [
      {
        block: 1,
        seq: 1,
        functionTag: '时代背景',
        advanced: 'Stepping into a new era, we are witnessing profound changes.',
        standard: 'We are seeing big changes in a new era.',
        basic: 'We see big changes now.',
        zh: '我们正目睹深刻的变化。',
        tips: ['Stepping into… 主谓一致'],
        slotsUsed: [],
      },
      {
        block: 1,
        seq: 2,
        functionTag: '具体化',
        advanced: 'Among the most telling examples is 【X】: it has spread everywhere.',
        standard: 'One example is 【X】: it is everywhere.',
        basic: '【X】 is a good example.',
        zh: '最能说明问题的例子是【X】。',
        tips: [],
        slotsUsed: ['X'],
      },
    ],
    slots: [{ key: 'X', role: '现象名称', required: true, valueType: '名词短语' }],
    demo: {
      topicTitle: '示例话题',
      promptZh: '示例题目',
      keywords: ['变化'],
      typeLabel: '自定义',
      mapping: { X: 'the boom in delivery' },
    },
    slotExamples: [{ label: '另一话题', values: { X: 'the rise of AI' } }],
    ...overrides,
  };
}

test('导入模板：规范化后入库，可被列表读取', () => {
  const result = writing.importTemplate({ template: sampleTemplate(), sourceDoc: 'test.docx' });
  assert.equal(result.ok, true);
  assert.equal(result.template.id, 'wtpl_test_1');
  assert.equal(result.template.sentences.length, 2);
  assert.equal(result.template.sentences[0].standard.length > 0, true);

  const list = writing.listTemplates();
  assert.equal(list.ok, true);
  assert.equal(list.templates.length, 1);
  assert.equal(list.templates[0].title, '测试模板');
  assert.equal(list.templates[0].imported, true);
  assert.equal(list.templates[0].sourceDoc, 'test.docx');
  assert.equal(list.templates[0].demo.mapping.X, 'the boom in delivery');
});

test('同 id 再导入：更新而不是新增', () => {
  const result = writing.importTemplate({ template: sampleTemplate({ title: '测试模板（改）' }) });
  assert.equal(result.ok, true);
  const list = writing.listTemplates();
  assert.equal(list.templates.length, 1);
  assert.equal(list.templates[0].title, '测试模板（改）');
});

test('缺句子/缺标题：拒绝导入，列表不变', () => {
  const before = writing.listTemplates().templates.length;
  const bad1 = writing.importTemplate({ template: { title: '只有标题' } });
  assert.equal(bad1.ok, false);
  assert.equal(bad1.code, 'E-WR-101');

  const bad2 = writing.importTemplate({ template: sampleTemplate({ title: '' }) });
  assert.equal(bad2.ok, false);
  assert.equal(bad2.code, 'E-WR-101');
  assert.equal(writing.listTemplates().templates.length, before);
});

test('未配置 AI：解析文本返回 E-WR-AI-001 降级码', async () => {
  const result = await writing.parseTemplateText({ text: '随便一段讲义文本' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-WR-AI-001');
});

test('删除模板：软删除后列表不再返回', () => {
  const result = writing.deleteTemplate({ id: 'wtpl_test_1' });
  assert.equal(result.ok, true);
  assert.equal(writing.listTemplates().templates.length, 0);
});

test('extractDocxText：非法内容返回错误码', () => {
  const result = writing.extractDocxText({ base64: Buffer.from('not a docx').toString('base64') });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-WR-103');
});
function largeTemplate() {
  const sentences = Array.from({ length: 6 }, (_, index) => ({
    block: index < 2 ? 1 : (index < 5 ? 2 : 3),
    seq: index + 1,
    functionTag: `句${index + 1}`,
    advanced: `This is test sentence number ${index + 1} with 【X】.`,
    standard: `This is test sentence number ${index + 1}.`,
    basic: `Sentence ${index + 1}.`,
    zh: `第${index + 1}句中文释义。`,
    tips: ['要点'],
    slotsUsed: ['X'],
  }));
  return {
    id: 'wtpl_auto',
    title: '自动导入模板',
    subtitle: '测试',
    summary: '摘要',
    questionType: 'custom',
    examLevel: '四级',
    themeColor: '#4f7cff',
    blocks: [{ seg: 1, role: '开头', intent: '' }, { seg: 2, role: '主体', intent: '' }, { seg: 3, role: '结尾', intent: '' }],
    sentences,
    slots: [{ key: 'X', role: '替换位', required: true, valueType: '名词短语' }],
    demo: { topicTitle: '话题', promptZh: '题目', keywords: ['关键词'], typeLabel: '自定义', mapping: { X: 'value' } },
    slotExamples: [],
  };
}

test('自动归一：[] 与 ___ 转成【】，并自动补 slots 与 slotsUsed', () => {
  const result = writing.importTemplate({
    template: {
      id: 'wtpl_norm',
      title: '归一测试',
      sentences: [
        { block: 1, seq: 1, functionTag: '句1', advanced: 'Pursuing [A] means setting aside B.', standard: 'Pursuing [A] means setting aside B.', basic: 'A and B.', zh: '中文', tips: ['t'], slotsUsed: [] },
        { block: 2, seq: 2, functionTag: '句2', advanced: 'Countless ___ make up A.', standard: 'Countless ___ make up A.', basic: 'Countless ___.', zh: '中文2', tips: ['t'], slotsUsed: [] },
      ],
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.template.sentences[0].advanced.includes('【A】'), true);
  const keys = result.template.slots.map((item) => item.key);
  assert.equal(keys.includes('A'), true);
  assert.equal(keys.includes('空位1'), true);
  assert.equal(result.template.sentences[1].slotsUsed.includes('空位1'), true);
});

test('一键自动导入：JSON 高置信度直接入库', async () => {
  writing.listTemplates().templates.forEach((item) => writing.deleteTemplate({ id: item.id }));
  const result = await writing.autoImport({ text: JSON.stringify(largeTemplate()), sourceDoc: 'auto.json' });
  assert.equal(result.ok, true);
  assert.equal(result.imported, true);
  assert.equal(result.via, 'json');
  assert.equal(result.quality.needsReview, false);
  assert.equal(writing.listTemplates().templates.length, 1);
});

test('一键自动导入：无 AI 纯文本走规则兜底并标记需校对', async () => {
  const text = [
    'Some assume that pursuing practical competence means setting aside theoretical study.',
    'However, theoretical knowledge builds practical ability and practical ability provides conditions in turn.',
    'In short, theory and practice form a unified whole rather than competing goals.',
  ].join('\n');
  const result = await writing.autoImport({ text });
  assert.equal(result.ok, true);
  assert.equal(result.imported, false);
  assert.equal(result.via, 'rule');
  assert.equal(result.quality.needsReview, true);
  assert.ok(result.quality.issues.length > 0);
});
'use strict';
// 写作内容完整性断言：四套模板 + 句子/空位/范文/真题/金句。
// 用 esbuild 把 ESM 内容文件打包成 CJS 后加载（避免 Node 直接 import .js 的模块类型问题）。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const entry = path.join(root, 'src/renderer/pages/english/writingContent.js');
const outfile = path.join(os.tmpdir(), `writing-content-assert-${process.pid}.cjs`);

esbuild.buildSync({
  entryPoints: [entry],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  outfile,
  logLevel: 'silent',
});

const { TEMPLATES } = require(outfile);
try { fs.unlinkSync(outfile); } catch { /* 忽略 */ }

const byId = new Map(TEMPLATES.map((item) => [item.id, item]));
const ids = [...byId.keys()];

for (const id of ['social_change', 'importance', 'dual', 'tech_app']) {
  assert.ok(byId.has(id), `缺少模板 ${id}`);
}

for (const template of TEMPLATES) {
  assert.ok((template.sentences || []).length >= 5, `${template.id} 句子不足 5`);
  assert.ok((template.slots || []).length >= 3, `${template.id} 空位不足 3`);
  assert.ok(template.demo?.mapping && Object.keys(template.demo.mapping).length >= 3, `${template.id} 示例映射不足`);
  const slotKeys = new Set((template.slots || []).map((item) => item.key));
  for (const sentence of template.sentences || []) {
    for (const field of ['advanced', 'standard', 'basic', 'zh']) {
      assert.ok(String(sentence[field] || '').trim(), `${template.id}/${sentence.id} 缺少 ${field}`);
    }
    for (const key of sentence.slotsUsed || []) {
      assert.ok(slotKeys.has(key), `${template.id}/${sentence.id} 的替换位 ${key} 不在 slots 中`);
    }
  }
}

assert.ok(byId.get('tech_app').sentences.length >= 11, '科技应用模板应有 11 句骨架');
assert.ok(byId.get('tech_app').slots.length >= 6, '科技应用模板应有 6 个空位');
assert.ok((byId.get('tech_app').samples || []).length >= 1, '科技应用缺少范文');
assert.ok((byId.get('tech_app').questions || []).length >= 5, '科技应用缺少真题清单');

assert.ok((byId.get('social_change').slotExamples || []).length >= 7, '社会变迁替换主题不足 7');
assert.ok((byId.get('social_change').samples || []).length >= 2, '社会变迁范文不足 2');
assert.ok((byId.get('social_change').questions || []).length >= 3, '社会变迁真题不足');

assert.ok((byId.get('importance').slotExamples || []).length >= 13, '能力重要性替换品质不足 13');
assert.ok((byId.get('importance').questions || []).length >= 5, '能力重要性真题不足');

const sc11 = byId.get('social_change').sentences.find((item) => item.id === 'sc_1_1');
assert.equal(sc11.zh, '步入技术与经济剧变的时代，我们正见证日常生活被深刻重塑：从购物出行到工作交流，无不如此。', '社会变迁第一句中文须与原文一致');
const sc24 = byId.get('social_change').sentences.find((item) => item.id === 'sc_2_4');
assert.ok(sc24.zh.includes('如今都交给了它'), '社会变迁深化句中文须与原文一致');

assert.ok((byId.get('dual').goldQuotes || []).length === 4, '二元金句库应有 4 条');
assert.ok((byId.get('dual').samples || []).length >= 3, '二元范文不足 3');
assert.ok((byId.get('dual').questions || []).length >= 3, '二元真题不足');

console.log(`OK templates=${ids.join(',')}`);
console.log(`sentences=${TEMPLATES.reduce((sum, item) => sum + item.sentences.length, 0)}`);
console.log(`samples=${TEMPLATES.reduce((sum, item) => sum + (item.samples?.length || 0), 0)}`);
console.log(`questions=${TEMPLATES.reduce((sum, item) => sum + (item.questions?.length || 0), 0)}`);
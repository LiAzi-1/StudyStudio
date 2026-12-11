'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

// questionAssets 依赖 Electron 的 app/protocol；测试时用最小桩替代，不启动应用。
const origLoad = Module._load;
Module._load = function mockLoad(request) {
  if (request === 'electron') {
    return {
      app: { getPath: () => path.resolve(__dirname, '..', '.e2e-mock-userdata') },
      protocol: { handle: () => {} },
      net: { fetch: () => {} },
    };
  }
  return origLoad.apply(this, arguments);
};
const questionAssets = require('../src/main/questionAssets.js');
Module._load = origLoad;

const ROOT = path.resolve(__dirname, '..');
const engine = require('../src/main/plugins/engines/powerSystem.js');
const solutionEngine = require('../src/main/plugins/engines/powerSolution.js');
const plugins = require('../src/main/plugins/index.js');

test('assetToBase64：合法题目资产可读成多模态 base64', () => {
  // 用 data URL 做无文件依赖的正向校验
  const out = questionAssets.assetToBase64('data:image/png;base64,AAAA');
  assert.equal(out.success, true);
  assert.equal(out.mimeType, 'image/png');
  assert.equal(out.base64, 'AAAA');
});

test('assetToBase64：拒绝路径穿越、错误 host 与非图片格式', () => {
  assert.equal(questionAssets.assetToBase64('openexam-asset://question-assets/../../secret.txt').success, false);
  assert.equal(questionAssets.assetToBase64('openexam-asset://evil.example/x.png').success, false);
  assert.equal(questionAssets.assetToBase64('/etc/passwd').success, false);
  assert.equal(questionAssets.assetToBase64('').success, false);
  assert.equal(questionAssets.assetToBase64('openexam-asset://question-assets/x.exe').success, false);
});

test('powerSystem 引擎 schema 覆盖稳态元件与位置/置信度字段', () => {
  const schema = engine.describeSchema();
  ['generator', 'transformer2', 'transformer3', 'line', 'load', 'bus', 'reactor', 'capacitor'].forEach((type) => {
    assert.ok(schema.includes(type), `缺少元件类型 ${type}`);
  });
  ['"x"', '"y"', 'confidence', 'candidates', 'ambiguities', 'labelX', 'labelY', 'port'].forEach((field) => {
    assert.ok(schema.includes(field), `缺少字段 ${field}`);
  });
  assert.match(schema, /只还原题目给出的原始接线图/);
});

test('powerSolution 规范化：分步图与最终图都可渲染', () => {
  const original = {
    kind: 'powerSystem',
    nodes: [{ id: 'B220', label: '220kV母线', type: 'bus', x: 380, y: 160 }],
    elements: [{ id: 'L1', label: 'L1', type: 'line', from: 'B220', to: 'B110', x: 520, y: 160 }],
  };
  const raw = {
    answer: '精确 X=0.14876；近似 X=0.13611',
    steps: [{
      title: '线路等值',
      value: '72Ω → 0.13611 pu',
      ir: {
        nodes: [{ id: 'B220', label: '母线', x: 380, y: 160, labelX: 394, labelY: 142 }],
        elements: [{ id: 'L1e', type: 'line', from: 'B220', to: 'B110', params: { Xpu: 0.13611 }, x: 520, y: 160 }],
      },
    }],
    finalIr: {
      nodes: [{ id: 'B220', label: '母线', x: 380, y: 160 }],
      elements: [{ id: 'L1e', type: 'line', from: 'B220', to: 'B110', x: 520, y: 160 }],
    },
  };
  const out = solutionEngine.normalizeSolution(raw, original);
  assert.equal(out.kind, 'powerSolution');
  assert.equal(out.steps.length, 1);
  assert.equal(out.steps[0].diagram.kind, 'powerSystem');
  assert.equal(out.steps[0].diagram.elements[0].params.Xpu, 0.13611);
  assert.equal(out.finalIr.phase, 'transformed');
  assert.match(out.answer, /0\.13611/);
});

test('题2-19 回归：坐标由拓扑重排，不被模型给的错误坐标带偏', () => {
  const plugin = { engines: ['powerSystem'] };
  const raw = {
    kind: 'powerSystem',
    nodes: [
      { id: 'nG', x: -112, y: 249 }, { id: 'nT1', x: 163, y: 250 },
      { id: 'B220W', x: 340, y: 240 }, { id: 'B220E', x: 700, y: 240 },
      { id: 'B220S', x: 520, y: 410 }, { id: 'B35', x: 506, y: 640 },
      { id: 'B110', x: 901, y: 251 }, { id: 'nL4', x: 1161, y: 254 },
    ],
    elements: [
      { id: 'G1', type: 'generator', from: 'nG', to: 'nT1', x: 39, y: 255 },
      { id: 'T1', type: 'transformer2', from: 'nT1', to: 'B220W', x: 256, y: 257 },
      { id: 'L1', type: 'line', from: 'B220W', to: 'B220E', x: 520, y: 240 },
      { id: 'L2', type: 'line', from: 'B220W', to: 'B220S', x: 409, y: 412 },
      { id: 'L3', type: 'line', from: 'B220E', to: 'B220S', x: 799, y: 394 },
      { id: 'T2', type: 'transformer2', from: 'B220E', to: 'B110', x: 814, y: 258 },
      { id: 'T3', type: 'transformer2', from: 'B220S', to: 'B35', x: 564, y: 500 },
      { id: 'L4', type: 'line', from: 'B110', to: 'nL4', x: 1043, y: 259 },
    ],
  };
  const out = plugins.normalizeIr(plugin, raw);
  assert.ok(out.layoutVersion >= 2, `未标记布局版本：${out.layoutVersion}`);
  const nodeOf = (id) => out.nodes.find((n) => n.id === id);
  const find = (id) => out.elements.find((e) => e.id === id);

  // 模型给的坐标一律不采信：L2 旧值 (409,412) 必须被改掉
  assert.notEqual(find('L2').x, 409);
  // 所有坐标吸附到 20 网格
  [...out.nodes, ...out.elements].forEach((c) => {
    assert.equal(c.x % 20, 0, `${c.id}.x 未吸附网格：${c.x}`);
    assert.equal(c.y % 20, 0, `${c.id}.y 未吸附网格：${c.y}`);
  });
  // 主干是一条直线：G1 / T1 / L1 与两端节点同一 y
  const spine = ['nG', 'nT1', 'B220W', 'B220E', 'B110', 'nL4'];
  const ys = new Set(spine.map((id) => nodeOf(id).y));
  assert.equal(ys.size, 1, `主干未对齐：${[...ys].join(',')}`);
  assert.equal(find('L1').orientation, 'horizontal');
  assert.equal(find('L1').y, nodeOf('B220W').y);
  // 环网收成矩形：B220S 挂在 B220E 正下方，L3 竖放
  assert.equal(nodeOf('B220S').x, nodeOf('B220E').x);
  assert.equal(find('L3').orientation, 'vertical');
  assert.equal(find('L3').x, nodeOf('B220E').x);
  // L2 从 B220W 往下引出，元件必须骑在这条竖线上
  assert.equal(find('L2').orientation, 'vertical');
  assert.equal(find('L2').x, nodeOf('B220W').x);
  assert.ok(find('L2').y > nodeOf('B220W').y && find('L2').y < nodeOf('B220S').y);
  // 母线不允许竖放
  out.nodes.forEach((n) => assert.equal(n.rotation, 0));
});

test('教材规则：精确用额定电压、近似用平均额定电压，两套基准不同', () => {
  const t = require('../src/shared/plugins/powerTransforms.js');
  const ir = {
    kind: 'powerSystem', bases: { S: 100, uKV: [220] },
    nodes: [], elements: [{ id: 'L1', type: 'line', params: { length: 180, x: 0.4, uKV: 220 } }],
  };
  const exact = t.transform(ir, { SB: 100, mode: 'exact' });
  const approx = t.transform(ir, { SB: 100, mode: 'approx' });
  assert.equal(exact.base.byKV['220'].U, 220);
  assert.equal(approx.base.byKV['220'].U, 230);
  const xOf = (out) => Number(out.steps.find((s) => s.title.includes('L1')).value.match(/j([\d.]+) pu/)[1]);
  assert.ok(xOf(exact) > xOf(approx)); // 精确基准电压低 → 同一 Ω 值标幺更大
});

test('插件 prompt 要求首轮只还原原图，不做变换', () => {
  const raw = JSON.parse(require('node:fs').readFileSync(path.join(__dirname, 'fixtures', 'plugins', 'electrical-analysis.plugin.json'), 'utf8'));
  assert.match(raw.prompts.extract, /kind=powerSystem/);
  assert.match(raw.prompts.extract, /不解题、不计算/);
  assert.match(raw.prompts.explain, /等量变换步骤/);
});

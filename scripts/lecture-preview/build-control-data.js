'use strict';
/**
 * 用真实 control 引擎求解图片中的三组开环传递函数（Bode + 闭环稳定性）。
 * 传函直接从图片抄录（等价于识图抽取的目标 IR）。
 */
const fs = require('fs');
const path = require('path');
const { solveControl } = require('../../src/shared/plugins/controlSolver.js');

// (1) 2 / ((2s+1)(8s+1)) = 2 / (16s²+10s+1)
// (2) 50 / (s²(s²+s+1)(6s+1)) = 50 / (6s⁵+7s⁴+7s³+s²)
// (3) 8(s+0.1) / (s²(s²+s+1)(s²+4s+25)) = (8s+0.8) / (s⁶+5s⁵+30s⁴+29s³+25s²)
const items = [
  { key: 'q1', label: '(1)', num: [2], den: [16, 10, 1] },
  { key: 'q2', label: '(2)', num: [50], den: [6, 7, 7, 1, 0, 0] },
  { key: 'q3', label: '(3)', num: [8, 0.8], den: [1, 5, 30, 29, 25, 0, 0] },
];

const out = {};
items.forEach((it) => {
  const ir = {
    kind: 'control',
    mode: 'bode',
    title: `开环传函 ${it.label} 的 Bode 图与闭环稳定性`,
    tf: { gain: 1, num: it.num, den: it.den, delay: 0, feedback: 'negative', closedLoop: true },
    range: {},
    display: { showMirror: true, showAsymptote: true, showBands: true, dampingLines: false },
    ambiguities: [],
  };
  let res;
  try {
    res = solveControl(ir);
  } catch (e) {
    res = { ok: false, error: e.message };
  }
  out[it.key] = { label: it.label, ir, result: res };
  console.log(`\n=== ${it.label} ===`);
  console.log('ok:', res.ok, res.ok ? '' : res.error || '');
  if (res.ok) {
    console.log('mode:', res.mode);
    console.log('margins:', JSON.stringify(res.margins));
    console.log('stability:', JSON.stringify(res.stability));
    console.log('criticalGain:', res.criticalGain);
    console.log('steps:', (res.steps || []).map((s) => `${s.title}${s.diagram ? ' [图]' : ''}`).join(' | '));
    console.log('summary:', JSON.stringify(res.summary));
  }
});

fs.writeFileSync(path.join(__dirname, 'control-data.json'), JSON.stringify(out, null, 2));
console.log('\nwrote control-data.json');

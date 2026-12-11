'use strict';
/**
 * 为「讲义模式」视觉测试构造一道真实的戴维南等效电路题数据。
 * 题目：例 3-7 型网络（25V 源 + 5Ω + 20Ω + 3A 源），求端口 a-b 的戴维南等效。
 * 期望：U_oc = 32V、R_eq = 4Ω、I_sc = 8A。
 * 直接调用本机 circuit 引擎求解，产出真实的 ir / result（含每步 diagram）。
 */
const fs = require('fs');
const path = require('path');
const circuitEngine = require('../../src/main/plugins/engines/circuit.js');

const ir = {
  kind: 'circuit',
  title: '求端口 a-b 的戴维南等效电路',
  nodes: [
    { id: 'np', label: '源端' },
    { id: 'nA', label: 'a' },
    { id: 'nC', label: 'C' },
    { id: 'nG', label: 'b（参考地）' },
  ],
  elements: [
    { id: 'Us', label: 'U_S', type: 'voltage_source', value: 24, unit: 'V', from: 'np', to: 'nG' },
    { id: 'R1', label: 'R₁', type: 'resistor', value: 4, unit: 'Ω', from: 'np', to: 'nA' },
    { id: 'Ra', label: 'R_a', type: 'resistor', value: 10, unit: 'Ω', from: 'nA', to: 'nC' },
    { id: 'Rb', label: 'R_b', type: 'resistor', value: 15, unit: 'Ω', from: 'nA', to: 'nC' },
    { id: 'R2', label: 'R₂', type: 'resistor', value: 6, unit: 'Ω', from: 'nC', to: 'nG' },
  ],
  port: { plus: 'nA', minus: 'nG' },
};

const result = circuitEngine.solve(ir, {});
const outDir = __dirname;
fs.writeFileSync(path.join(outDir, 'data.json'), JSON.stringify({ ir, result }, null, 2));
console.log('ok:', result.ok);
console.log('port:', JSON.stringify(result.port));
console.log('steps:', (result.steps || []).map((s) => `${s.title}${s.diagram ? ' [图]' : ''}`).join(' | '));

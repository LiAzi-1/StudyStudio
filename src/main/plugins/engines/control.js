'use strict';
/**
 * engine: control —— 自动控制原理（方框图 / 信号流图 / 伯德 / 奈奎斯特 / 根轨迹 / 阶跃 / 零极点）。
 *
 * 与既有 4 个引擎一致：只做 schema 自描述与委派，数值全部在 shared 纯函数里。
 */

const { solveControl } = require('../../../shared/plugins/controlSolver.js');
const { errorResult, sanitizeError, CONTROL_ERRORS } = require('../../../shared/plugins/controlConstants.js');

const SCHEMA = `{
  "kind": "control",
  "mode": "block | signalFlow | bode | nyquist | rootLocus | step | poleZero",
  "title": "一句话概括（可选）",
  "ask": [ "题目要求" ],
  "ambiguities": []
}

// 结构类（block / signalFlow）
{
  "kind": "control",
  "mode": "block",
  "inputs": ["n1"], "outputs": ["n5"],
  "nodes": [
    { "id": "n1", "type": "input",  "label": "R(s)", "x": 80, "y": 200 },
    { "id": "n2", "type": "sum",    "label": "",    "x": 180, "y": 200, "signs": ["+","-"] },
    { "id": "n3", "type": "block",  "label": "G1",  "x": 280, "y": 200, "gain": "10/(s+1)" },
    { "id": "n4", "type": "takeoff","label": "",    "x": 420, "y": 200 },
    { "id": "n5", "type": "output", "label": "C(s)","x": 520, "y": 200 },
    { "id": "n6", "type": "block",  "label": "H",   "x": 380, "y": 300, "gain": "1" }
  ],
  "edges": [
    { "id": "e1", "from": "n1", "to": "n2", "fromPort": "out", "toPort": "in1", "gain": "1" },
    { "id": "e2", "from": "n2", "to": "n3", "fromPort": "out", "toPort": "in",  "gain": "1" },
    { "id": "e3", "from": "n3", "to": "n4", "fromPort": "out", "toPort": "in",  "gain": "1" },
    { "id": "e4", "from": "n4", "to": "n5", "fromPort": "out", "toPort": "in",  "gain": "1" },
    { "id": "e5", "from": "n4", "to": "n6", "fromPort": "out", "toPort": "in",  "gain": "1" },
    { "id": "e6", "from": "n6", "to": "n2", "fromPort": "out", "toPort": "in2", "gain": "-1" }
  ],
  "gridSize": 20
}

// 频域 / 根轨迹 / 阶跃 / 零极点（tf 通用）
{
  "kind": "control",
  "mode": "bode | nyquist | rootLocus | step | poleZero",
  "tf": { "gain": 1, "num": [10], "den": [1, 2, 1], "delay": 0, "feedback": "negative", "closedLoop": true },
  "range": { "omegaMin": 0.1, "omegaMax": 100, "points": 400,
             "kMin": 0, "kMax": 50, "samples": 200,
             "T": 10, "dt": 0.005, "amplitude": 1 },
  "display": { "showMirror": true, "showAsymptote": false, "showBands": true, "dampingLines": false },
  "pOverride": null,
  "selectedK": null
}`;

const RULES = `控制系统图形 IR 规则：
1. 只做“题干 / 图片 → IR”的转写，不计算任何数值、不给出结论、不补造题目没有给出的参数。
2. 先判断 mode（只能取 7 个值之一）：
   - 出现方框、求和点、引出点、反馈回路 → block；
   - 出现变量节点（圆圈）与带增益的有向支路，要求用梅森公式 → signalFlow；
   - 给出传递函数并要求画频率特性 / 裕度 / 稳定判据（伯德） → bode；
   - 要求画复平面曲线、判断是否包围 (-1, j0) → nyquist；
   - 要求 K 从 0 增大时的闭环极点轨迹 / 分离点 / 临界增益 → rootLocus；
   - 要求阶跃响应曲线、超调量、调节时间 → step；
   - 要求零极点分布 / 稳定性 → poleZero。
3. 传递函数一律降幂系数，缺项补 0：s^3+1 → [1,0,0,1]；常数 10 → [10]；s → [1,0]。
4. gain 与 num 分开：增益 K 写 gain，不要并入 num[0]；延迟写 delay（秒，非负）。
5. 结构类节点 type 只能是 input / output / block / sum / takeoff / node；连线必须给 from / to / fromPort / toPort / gain，反馈极性用负的 gain（如 "-1"）表示。
6. 题目缺参数（缺增益、缺极性、缺端点、图与题干冲突）时写进 ambiguities：
   { "question": "……？", "options": ["……"], "about": "节点或连线 id" }，不要猜。
7. 禁止输出 result / steps / summary / diagram / bodePoints / roots / margins / metrics / poles / zeros / branches / winding / criticalGain 这些结果字段。
8. 不是控制系统图形（电路、相量、数字逻辑、英语等）时，不要硬套；把 kind 写回原类别或省略，宿主会提示切换插件。`;

module.exports = {
  id: 'control',
  label: '控制系统图形（方框图 / 频域 / 时域）',
  kind: 'control',
  description: '自动控制原理：方框图/信号流图化简、伯德图、奈奎斯特图、根轨迹、阶跃响应、零极点图；数值全部本地计算',
  describeSchema: () => `${SCHEMA}\n\n${RULES}`,
  solve: (ir, options) => {
    try {
      const result = solveControl(ir, options);
      return result;
    } catch (err) {
      const info = sanitizeError(err);
      return errorResult(info.code || CONTROL_ERRORS.singular, ir && ir.mode, info.message);
    }
  },
};
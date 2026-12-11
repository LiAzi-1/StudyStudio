'use strict';
/**
 * engine: math —— 考研数学图示（函数 / 极限 / 导数 / 积分 / 级数 / 微分方程）。
 *
 * 与既有引擎一致：只做 schema 自描述与委派，数值全部在 shared 纯函数里。
 */

const { solveMath } = require('../../../shared/plugins/mathSolver.js');
const { errorResult, sanitizeError } = require('../../../shared/plugins/mathConstants.js');

const SCHEMA = `// 通用外壳（所有 mode 共用）
{
  "kind": "math",
  "mode": "function | limit | derivative | integral | series | ode",
  "var": "x",
  "expr": "x^3-3*x+1",
  "domain": { "x": [-3, 3] },
  "params": {},
  "targets": [],
  "figure": { "projection": "2d", "viewport": { "xMin": -3, "xMax": 3, "yMin": -5, "yMax": 10 } },
  "ambiguities": []
}

// function：函数图像与性质
{ "kind": "math", "mode": "function", "var": "x", "expr": "x^3-3*x+1",
  "params": { "feature": ["drawn","properties","extrema","inflection","asymptote"], "asymptote": true } }

// limit：极限与连续
{ "kind": "math", "mode": "limit", "var": "x", "expr": "sin(x)/x",
  "params": { "approach": 0, "side": "both", "compare": null } }

// derivative：切线 / 法线 / 曲率圆 / 极值拐点标注
{ "kind": "math", "mode": "derivative", "var": "x", "expr": "x^2",
  "params": { "apply": ["tangent","normal"] }, "targets": [{ "x": 1 }] }

// integral：定积分 / 面积 / 变上限 / 旋转体 / 弧长 / 反常积分
{ "kind": "math", "mode": "integral", "var": "x", "expr": "x^2",
  "params": { "integralKind": "areaFill", "lower": 0, "upper": 1, "axis": "x" } }

// series：部分和 / 收敛区间 / 幂级数收敛半径
{ "kind": "math", "mode": "series", "var": "x",
  "params": { "seriesKind": "partialSum", "generalTerm": "1/n^2", "nRange": [1, 50] } }

// ode：方向场 / 积分曲线
{ "kind": "math", "mode": "ode", "var": "x", "expr": "y'=x+y",
  "params": { "odeKind": "directionField", "grid": { "xSteps": 20, "ySteps": 20 } } }

// 后续阶段占位：region2d(M2) / region3d(M3) / space(M3) / linear(M4) / probability(M4)
// 这些 mode 仍可写入 IR，但本期求解会返回 E_MATH_FEATURE_OUT_OF_SCOPE。`;

const RULES = `考研数学图形 IR 规则：
1. 只做“题干 / 图片 → IR”的转写，不计算任何数值、不给出结论、不补造题目没有给出的参数。
2. 先判断 mode（M1 只支持 6 个值）：
   - 求函数图像、单调性、极值、凹凸、拐点、渐近线、间断点 → function；
   - 求极限、连续、无穷小比较 → limit；
   - 求切线、法线、曲率圆、极值/拐点标注 → derivative；
   - 求定积分/面积、变上限积分、旋转体、弧长、反常积分 → integral；
   - 求部分和、收敛半径、收敛区间 → series；
   - 微分方程方向场、积分曲线 → ode。
3. region2d / region3d / space / linear / probability 属于后续阶段，可写成对应 mode，引擎会返回“本期未实现”，不要硬套成上面 6 种。
4. 只支持显式 y=f(x) 与参数方程 x=x(t),y=y(t)；隐函数、多值关系不硬套，写进 ambiguities。
5. 角度一律按弧度；题干明示角度制时在 assumptions 记录需要转换。
6. 缺参数、缺端点、图与题干冲突、存在多解时写入 ambiguities：{ "question": "……？", "options": ["……"], "about": "字段或对象 id" }，不要猜。
7. 禁止输出 result / steps / summary / diagram / roots / extrema / inflections / asymptotes 这些结果字段。
8. 不是数学题（英语、电路、控制等）时不要生成 math IR，把 kind 写回原类别或省略，宿主会提示切换插件。`;

module.exports = {
  id: 'math',
  label: '考研数学图示（函数 / 极限 / 导数 / 积分 / 级数 / 微分方程）',
  kind: 'math',
  description: '把考研数学题干转成结构化图示，本地确定性计算函数性质、极限、导数、积分、级数与微分方程，输出可校对可编辑的 2D 图',
  describeSchema: () => `${SCHEMA}\n\n${RULES}`,
  solve: (ir, options) => {
    try {
      return solveMath(ir, options);
    } catch (err) {
      const info = sanitizeError(err);
      return errorResult(info.code, ir && ir.mode, info.message);
    }
  },
};
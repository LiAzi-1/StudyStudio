'use strict';
/**
 * engine: powerSolution —— 用户确认原图后的「按题目要求做等效变换并解题」。
 * 与本地 powerTransforms 的关系：本地纯函数先算出基准值与各元件标幺参数，
 * 作为不可违背的数值约束交给模型；模型负责按 ask 组织网络化简步骤与最终答案。
 */

const powerFlow = require('../../../shared/plugins/powerFlow.js');

const SCHEMA = `{
  "kind": "powerSolution",
  "answer": "最终答案；精确计算与近似计算分别给出，含最终等值电路参数与结论",
  "steps": [
    {
      "title": "步骤标题，如「220kV 环网化为星形等值」",
      "detail": "这一步做了什么、为什么可以这样做（中文，可含行内 LaTeX）",
      "formula": "本步依据的公式",
      "value": "本步得到的具体数值结果",
      "diagramRef": 0
    }
  ],
  "assumptions": ["题目没给线路电阻与电纳，按 r=0、b=0 处理"]
}`;

const RULES = `电力系统等效变换解题规则（依据教材《电力系统分析基础》第2章 2.6 节，优先级最高）：
1. 输入是用户已人工校对并确认的「原题图 IR」，它唯一描述题目的真实接线；不得新增/删除元件，除非是为了画出等效模型（励磁支路、变压器 Γ/Π 型的等效支路、星三角变换后的等效支路），且必须在 steps 里说明。
2. 严格按 IR.ask 作答。题目要求「精确计算和近似计算分别作等值电路」时，必须给出两套结果，各自单独成步，并在 answer 中明确区分，不得混为一套。

【精确计算（教材 2.6.1 / 2.6.3）】
3. 电压一律用元件的实际额定电压、变压器用实际额定变比；基准电压取基本级额定电压（通常取最高电压级），按变比推算各级基准。
4. 保留阻抗中的电阻 R 和对地导纳支路（变压器励磁支路 Y_T=G_T−jB_T、线路电纳）；双绕组变压器画成归算到一侧的 Γ 形等值电路（串联阻抗 Z_T 加电源侧励磁支路 Y_T）。
5. 多电压级归算：设某级到基本级串有变比 k1…kn 的变压器，则 Z′=Z·(k1…kn)²，Y′=Y·(1/k1…1/kn)²，U′=U·(k1…kn)，I′=I·(1/k1…1/kn)，功率不归算。标幺值两种方法（先归算再除基准 / 按变比定各级基准直接除）结果必须一致，优先用第二种。

【近似计算（教材 2.6.3）】
6. 所有电压改用对应电压等级的平均额定电压：3→3.15、6→6.3、10→10.5、15→15.75、35→37、110→115、220→230、330→345、500→525 kV。变压器变比取平均额定电压之比，多级归算因此简化为各级基准电压之比。
7. 忽略各元件阻抗中的电阻，忽略对地导纳支路，全网只用电抗表示：R=0、G=B=0。

【多电压级 Π 形等值（教材 2.6.2）】
8. 若题目要求「对应于多个电压等级的等值电路」，变压器必须用 Π 形（三支路谐振三角形）表示，使各环节参数不必归算。双绕组变压器归算到一次侧时三支路为：Z_T/k（一次-二次串联）、Z_T/(1−k)（一次侧并联）、Z_T/[k(k−1)]（二次侧并联）；k 为实际变比。三绕组变压器在每个二次/三次侧各添理想变压器后作 Π 形。励磁支路接在实际电压侧。

【数值与输出】
9. 本地代码已给出基准值与元件标幺参数（用户消息中的「本地数值约束」），这是唯一事实来源：直接引用，不要重新计算、不要改写、不要编造新数值。网络化简（串并联、星三角）只能用这些已给定的数值做代数运算。
10. **不要输出 ir / finalIr，也不要输出任何节点、元件、坐标或电路 JSON**：每一步的等值电路图已由本地代码按原图与数值约束生成。你只需要用 diagramRef 指向用户消息里「本地步骤图」列表的 index（从 0 开始），表示这一步对应哪张已生成的图；不确定就省略，系统会按顺序匹配。
11. 节点与元件只出现在本地步骤图中；你的 steps 只写文字、公式与数值。信息不足时在 assumptions 写明缺什么、采用什么常规假设，不要返回空答案。
12. 输出必须是能被 JSON.parse 直接解析的单个对象，不要 Markdown 代码块、注释、尾逗号或额外解释。字符串内不要出现未转义的双引号或换行；LaTeX 反斜杠写成双反斜杠。
13. **公式一律写成 LaTeX 并带定界符**：行内公式用 \`$...$\` 包住（例如 \`$Z_{T2}=R_{T2}+jX_{T2}$\`、\`$U_k\\%=10.5$\`），块级公式用 \`$$...$$\`。
    不要输出 \`Z_{T2}\`、\`10^{-4}\` 这种没有 \`$\` 的裸写法；单位、中文说明留在公式外（写成 \`$X_d''=0.25$\`（标幺值），而不是 \`X_d''=0.25（标幺值）\` 混在一起）。
    answer / steps.detail / steps.formula / steps.value 四个字段都要遵守。`;

function describeSchema() {
  return `${SCHEMA}\n\n${RULES}`;
}

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

function normalizeGraph(graph, fallback = {}) {
  const nodes = (Array.isArray(graph?.nodes) ? graph.nodes : [])
    .slice(0, 200)
    .map((node) => ({
      ...node,
      id: String(node?.id || '').trim(),
      label: String(node?.label || '').trim(),
      type: String(node?.type || '').trim(),
      x: num(node?.x, 0),
      y: num(node?.y, 0),
      labelX: node?.labelX === undefined ? undefined : num(node.labelX, 0),
      labelY: node?.labelY === undefined ? undefined : num(node.labelY, 0),
      port: Boolean(node?.port),
      orientation: node?.orientation === 'vertical' ? 'vertical' : 'horizontal',
    }))
    .filter((node) => node.id);
  const elements = (Array.isArray(graph?.elements) ? graph.elements : [])
    .slice(0, 200)
    .map((element) => ({
      ...element,
      id: String(element?.id || '').trim(),
      type: String(element?.type || '').trim(),
      label: String(element?.label || '').trim(),
      from: String(element?.from || '').trim(),
      to: String(element?.to || '').trim(),
      rotation: Number.isFinite(Number(element?.rotation)) ? Number(element.rotation) % 360 : 0,
      params: element?.params && typeof element.params === 'object' ? element.params : {},
      x: num(element?.x, 0),
      y: num(element?.y, 0),
      labelX: element?.labelX === undefined ? undefined : num(element.labelX, 0),
      labelY: element?.labelY === undefined ? undefined : num(element.labelY, 0),
    }))
    .filter((element) => element.id && element.type);
  return {
    kind: 'powerSystem',
    parentId: fallback.parentId || null,
    phase: 'transformed',
    // 这两个标记决定渲染层用等值电路符号、以及旧缓存是否作废，必须原样带走
    transformVersion: graph?.transformVersion,
    equivalentSymbols: Boolean(graph?.equivalentSymbols),
    title: String(graph?.title || fallback.title || '').slice(0, 120),
    nodes: nodes.length ? nodes : (Array.isArray(fallback.nodes) ? fallback.nodes : []),
    elements: elements.length ? elements : (Array.isArray(fallback.elements) ? fallback.elements : []),
    highlight: Array.isArray(graph?.highlight) ? graph.highlight.map((v) => String(v).slice(0, 40)).slice(0, 40) : [],
  };
}

function normalizeSolution(raw, originalIr = {}, localSteps = []) {
  const steps = (Array.isArray(raw?.steps) ? raw.steps : [])
    .slice(0, 16)
    .map((step, index) => {
      // 优先用 AI 自己指定的本地步骤图；没指定就按顺序取。
      const ref = Number.isFinite(Number(step?.diagramRef)) ? Number(step.diagramRef) : index;
      const local = localSteps[ref]?.diagram || localSteps[index]?.diagram || null;
      return {
        title: String(step?.title || '').slice(0, 100),
        detail: String(step?.detail || '').slice(0, 2000),
        formula: String(step?.formula || '').slice(0, 600),
        value: String(step?.value || '').slice(0, 1200),
        // 兼容旧格式（AI 直接给 ir）；新格式一律用本地已生成的步骤图。
        diagram: step?.ir ? normalizeGraph(step.ir, originalIr) : local,
      };
    })
    .filter((step) => step.title || step.value);
  const finalLocal = localSteps[localSteps.length - 1]?.diagram || null;
  const finalIr = raw?.finalIr ? normalizeGraph(raw.finalIr, originalIr) : finalLocal;
  return {
    kind: 'powerSolution',
    answer: String(raw?.answer || '').slice(0, 8000),
    steps,
    finalIr,
    assumptions: (Array.isArray(raw?.assumptions) ? raw.assumptions : [])
      .map((v) => String(v).slice(0, 300)).filter(Boolean).slice(0, 12),
  };
}

/**
 * 本地潮流优先：辐射网 + 题目给出某点电压时，答案与每一步的数值都可以完全确定，
 * 不需要模型参与。返回 { ok:true, solution } 表示已解出；否则返回 { ok:false, reason }，
 * 由调用方回落到模型路径（环网、三绕组、缺已知电压、缺参数等）。
 */
function solveLocally(ir, options = {}) {
  if (!ir || ir.kind !== 'powerSystem') return { ok: false, reason: '不是电力系统原题图' };
  const askText = (Array.isArray(ir.ask) ? ir.ask : []).map((item) => String(item || '')).join('；');
  // 只要求「作等值电路」的题（第 2 章）走等量变换，不套潮流
  const equivalentOnly = /等值电路|等效电路/.test(askText)
    && !/潮流|电压降落|功率分布|运行电压|电压偏移/.test(askText);
  if (equivalentOnly) return { ok: false, reason: '题目只要求作等值电路' };

  const flow = powerFlow.solvePowerFlow(ir, {
    knownBus: options.knownBus,
    knownVoltageKV: options.knownVoltageKV,
    xStrict: options.xStrict,
    shuntVoltage: options.shuntVoltage,
  });
  if (!flow.ok) return { ok: false, reason: (flow.errors || []).join('；') || '本地潮流未解出' };

  const described = powerFlow.describePowerFlow(flow, ir);
  return {
    ok: true,
    flow,
    solution: {
      kind: 'powerSolution',
      answer: described.answer,
      steps: described.steps,
      metrics: described.metrics || [],
      finalIr: described.finalIr,
      assumptions: [...described.assumptions, ...(flow.warnings || [])],
    },
  };
}

module.exports = {
  id: 'powerSolution',
  label: '电力系统等效变换解题',
  kind: 'powerSolution',
  describeSchema,
  normalizeSolution,
  solveLocally,
};

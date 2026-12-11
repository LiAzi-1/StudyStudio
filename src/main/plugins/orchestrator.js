'use strict';

/**
 * 解题插件编排器：题型判定 → 选插件 → 驱动 extract / solve → 发进度事件。
 *
 * 目标：把「按插件进入工作台、用户手动点识别→求解」收敛成「一个 AI 工作台自动编排」。
 * 尽量全自动，仅在以下情况停下问人（gate）：
 *   1) 低置信度选插件（needsUserPick）；
 *   2) 抽取存在歧义（ambiguity）；
 *   3) 电力系统必须先确认原图（originalConfirm）才能变换/求解。
 *
 * 约束：引擎零改动，全部计算仍由各 engine 的纯函数完成。
 */

const { scorePlugins } = require('./recommend.js');
const capabilities = require('./capabilities.js');
const { classifyByKind } = require('./routing.js');

/** 低于该阈值即转模型判定 / 交用户选择 */
const CONFIDENCE_THRESHOLD = 0.6;
const MAX_CANDIDATES = 3;

function normalizeText(text) {
  return String(text === undefined || text === null ? '' : text);
}

function emit(onEvent, payload) {
  if (typeof onEvent !== 'function') return;
  try {
    onEvent(payload);
  } catch {
    /* 进度回调异常不影响主流程 */
  }
}

/** 依据命中数与领先差估算规则置信度（见方案：hits≥2 且领先≥1→0.9；hits1 并列→0.5；hits0→0.2）。 */
function estimateConfidence(top, second) {
  if (!top) return 0;
  const hits = Number(top.hits) || 0;
  const lead = hits - (second ? Number(second.hits) || 0 : 0);
  if (hits >= 2 && lead >= 1) return 0.9;
  if (hits === 0) return 0.2;
  return 0.5;
}

/**
 * 规则分类：复用 recommend.scorePlugins（关键词子串命中 + priority），取前 3。
 * @returns {{candidates: Array, confidence: number, kindHint: (string|null)}}
 */
function ruleClassify({ text, plugins } = {}) {
  const pool = Array.isArray(plugins) ? plugins : [];
  const questionText = normalizeText(text);
  const ranked = scorePlugins(pool, { questionText });
  const top = ranked[0] || null;
  const second = ranked[1] || null;
  const candidates = ranked.slice(0, MAX_CANDIDATES).map((item) => ({
    pluginId: item.plugin.id,
    name: item.plugin.name || item.plugin.id,
    score: item.score,
    hits: item.hits,
    matchedKeywords: item.matchedKeywords.slice(),
  }));
  return {
    candidates,
    confidence: estimateConfidence(top, second),
    kindHint: null,
  };
}

/** 解析「识图/答疑」角色的设置：有图时尽量用能读图的模型。 */
function resolveClassifySettings(settings, hasImages) {
  const aiService = require('../ai/index.js');
  const teacher = aiService.resolveRoleSettings(settings || {}, 'teacher');
  if (!hasImages) return teacher;
  if (aiService.isVisionCapableSettings(teacher)) return teacher;
  const vision = aiService.resolveRoleSettings(settings || {}, 'vision');
  if (vision && vision.apiKey && aiService.isVisionCapableSettings(vision)) return vision;
  // 没有识图模型时退化为纯文本判定，不阻断流程（识图阶段会再给出明确报错）
  return teacher;
}

/**
 * 模型分类：只在候选 id 内选择，避免乱选。任一环节失败返回 null，由上层回落。
 */
async function modelClassify({ text, images, settings, candidates } = {}) {
  const list = (Array.isArray(candidates) ? candidates : []).filter((item) => item && item.pluginId);
  if (!list.length) return null;

  const aiService = require('../ai/index.js');
  const hasImages = Array.isArray(images) && images.length > 0;
  const resolved = resolveClassifySettings(settings, hasImages);
  const ids = list.map((item) => item.pluginId);

  const catalog = list.map((item) => {
    const keywords = Array.isArray(item.keywords) && item.keywords.length
      ? `｜关键词：${item.keywords.slice(0, 12).join('、')}`
      : '';
    return `- ${item.pluginId}｜${item.name || item.pluginId}${keywords}`;
  }).join('\n');

  const system = `你是解题插件路由器。请根据题目内容，从下面候选插件中选出最合适的一个。
你只能从这些 pluginId 中选择，不得编造：${ids.join('、')}。
候选：
${catalog}

只输出一个 JSON 对象：{"pluginId":"某个候选 id","confidence":0 到 1 的数字,"reason":"一句话理由"}。`;

  const question = normalizeText(text).trim() || '题目为图片形式，请结合候选关键词判断最可能的题型。';
  const messages = [{ role: 'user', content: question }];

  if (hasImages) {
    try {
      if (aiService.isVisionCapableSettings(resolved)) {
        const assistantAgent = require('../assistantAgent.js');
        messages.splice(0, messages.length, ...assistantAgent.attachImagesToMessages(messages, images));
      }
    } catch {
      /* 附图失败则退回纯文本判定 */
    }
  }

  try {
    const result = await aiService.chat(resolved, messages, { system, maxTokens: 800 });
    if (!result || !result.success) return null;
    let parsed = null;
    try {
      parsed = aiService.parseAIJson(result.content, ['pluginId']);
    } catch {
      return null;
    }
    const pluginId = String(parsed && parsed.pluginId ? parsed.pluginId : '').trim();
    if (!ids.includes(pluginId)) return null;
    let confidence = Number(parsed && parsed.confidence);
    if (!Number.isFinite(confidence)) confidence = CONFIDENCE_THRESHOLD;
    confidence = Math.max(0, Math.min(1, confidence));
    return { pluginId, confidence, reason: String(parsed && parsed.reason ? parsed.reason : '').slice(0, 200) };
  } catch {
    return null;
  }
}

/**
 * 题型判定：规则优先，低置信转模型（限候选），仍不足则交用户选择。
 * @returns {{pluginId:(string|null), confidence:number, candidates:Array, source:'rule'|'model'|'manual', needsUserPick:boolean, unavailable?:boolean, reason?:string}}
 */
async function classifyProblem({ text, images, settings, plugins, subjectId, classifyModel } = {}) {
  const pool = Array.isArray(plugins) && plugins.length ? plugins : capabilities.listCapabilities(subjectId);
  if (!pool.length) {
    return {
      pluginId: null,
      confidence: 0,
      candidates: [],
      source: 'rule',
      needsUserPick: false,
      unavailable: true,
    };
  }

  const rule = ruleClassify({ text, plugins: pool });
  if (rule.confidence >= CONFIDENCE_THRESHOLD && rule.candidates.length) {
    return {
      pluginId: rule.candidates[0].pluginId,
      confidence: rule.confidence,
      candidates: rule.candidates,
      source: 'rule',
      needsUserPick: false,
    };
  }

  const candidateInputs = rule.candidates.map((candidate) => {
    const summary = pool.find((item) => item.id === candidate.pluginId) || {};
    const keywords = (summary.match && summary.match.keywords) || [];
    return { pluginId: candidate.pluginId, name: candidate.name || summary.name, keywords };
  });

  const runModel = typeof classifyModel === 'function' ? classifyModel : modelClassify;
  const model = candidateInputs.length
    ? await runModel({ text, images, settings, candidates: candidateInputs })
    : null;

  if (model && model.confidence >= CONFIDENCE_THRESHOLD) {
    return {
      pluginId: model.pluginId,
      confidence: model.confidence,
      candidates: rule.candidates,
      source: 'model',
      needsUserPick: false,
      reason: model.reason || '',
    };
  }

  return {
    pluginId: rule.candidates[0] ? rule.candidates[0].pluginId : null,
    confidence: model ? model.confidence : rule.confidence,
    candidates: rule.candidates,
    source: model ? 'model' : 'rule',
    needsUserPick: true,
    reason: (model && model.reason) || '',
  };
}

/** 生成执行计划（供前端展示/校验，不触发生成）。 */
function buildPlan({ pluginId } = {}) {
  const capability = capabilities.getCapability(pluginId);
  if (!capability) {
    return {
      pluginId: String(pluginId === undefined || pluginId === null ? '' : pluginId),
      engines: [],
      steps: [],
      gates: { needsUserPick: true, ambiguity: true, originalConfirm: false },
      supported: false,
    };
  }
  const steps = ['classify', 'extract'];
  if (capability.requiresOriginalConfirm) {
    steps.push('confirmOriginal', 'transform', 'solvePower');
  } else {
    steps.push('solve');
  }
  return {
    pluginId: capability.id,
    engines: capability.engines.slice(),
    steps,
    gates: {
      needsUserPick: true,
      ambiguity: true,
      originalConfirm: Boolean(capability.requiresOriginalConfirm),
    },
    supported: true,
  };
}

/**
 * 端到端编排：classify → extract →（gate）→ solve。
 *
 * @param {object} input
 * @param {string} [input.text] 题干文字
 * @param {Array} [input.images] 图片
 * @param {object} [input.settings] AI 设置
 * @param {string} [input.subjectId] 科目 id（用于列可用能力）
 * @param {string} [input.pluginId] 指定插件则跳过分类
 * @param {'classify'|'extract'|null} [input.stopAfter] 提前停止阶段
 * @param {(e:object)=>void} [input.onEvent] 进度回调
 * @param {object} [input.options] { ignoreAmbiguities, confirmedOriginal, solveOptions, sweep, plugins }
 * @param {Function} [input.classifyModel] 注入模型分类（单测）
 * @param {object} [input.capabilitiesModule] 注入能力模块（单测）
 */
async function runPipeline(input = {}) {
  const {
    text,
    images,
    settings,
    subjectId,
    pluginId,
    stopAfter,
    onEvent,
    options,
    classifyModel,
    capabilitiesModule,
  } = input;
  const caps = capabilitiesModule || capabilities;
  const opts = options || {};

  emit(onEvent, { type: 'classify:start' });

  let classification;
  if (pluginId) {
    const capability = caps.getCapability(pluginId);
    if (!capability) {
      const error = `不支持的工作台插件：${pluginId}`;
      emit(onEvent, { type: 'error', stage: 'classify', error });
      return { success: false, stage: 'classify', error };
    }
    classification = {
      pluginId: capability.id,
      confidence: 1,
      candidates: [],
      source: 'manual',
      needsUserPick: false,
    };
  } else {
    classification = await classifyProblem({
      text,
      images,
      settings,
      subjectId,
      plugins: opts.plugins,
      classifyModel,
    });
    if (classification.unavailable) {
      const error = '当前科目没有可用的解题插件';
      emit(onEvent, { type: 'error', stage: 'classify', error });
      return { success: false, stage: 'classify', error, classification };
    }
    if (classification.needsUserPick) {
      emit(onEvent, { type: 'gate', gate: 'needsUserPick', classification });
      return {
        success: false,
        stage: 'classify',
        needsUserPick: true,
        classification,
        candidates: classification.candidates,
      };
    }
  }
  emit(onEvent, { type: 'classify:done', classification });

  if (stopAfter === 'classify') {
    return { success: true, stage: 'classify', classification };
  }

  const capability = caps.getCapability(classification.pluginId);
  if (!capability) {
    const error = `不支持的工作台插件：${classification.pluginId}`;
    emit(onEvent, { type: 'error', stage: 'classify', error });
    return { success: false, stage: 'classify', error, classification };
  }

  emit(onEvent, { type: 'extract:start', pluginId: capability.id });
  const extracted = await capability.extract({ text, images, settings });
  if (!extracted || !extracted.success) {
    const error = (extracted && extracted.error) || '识别失败';
    emit(onEvent, { type: 'error', stage: 'extract', error });
    return { success: false, stage: 'extract', error, classification };
  }

  const ir = extracted.ir;
  const kind = String(ir && ir.kind ? ir.kind : '').trim();
  if (!capability.validateKind(kind)) {
    const error = `题目类型「${kind || '空'}」不受插件「${capability.id}」支持`;
    emit(onEvent, { type: 'error', stage: 'extract', error });
    return { success: false, stage: 'extract', error, classification };
  }
  emit(onEvent, { type: 'extract:done', pluginId: capability.id, kind, ir });

  const ambiguities = Array.isArray(ir && ir.ambiguities) ? ir.ambiguities : [];
  if (ambiguities.length && !opts.ignoreAmbiguities) {
    emit(onEvent, { type: 'gate', gate: 'ambiguity', ir });
    return { success: true, stage: 'extract', needsAmbiguityConfirm: true, classification, ir };
  }

  if (stopAfter === 'extract') {
    return { success: true, stage: 'extract', classification, ir };
  }

  // 电力系统：未确认原图前绝不进入变换/求解
  if (capability.requiresOriginalConfirm && kind === 'powerSystem' && !opts.confirmedOriginal) {
    emit(onEvent, { type: 'gate', gate: 'originalConfirm', ir });
    return { success: true, stage: 'extract', needsOriginalConfirm: true, classification, ir };
  }

  emit(onEvent, { type: 'solve:start', pluginId: capability.id, kind });
  let solved;
  if (kind === 'powerSystem') {
    solved = await capability.solvePower({
      ir,
      question: normalizeText(text),
      options: opts.solveOptions,
      settings,
    });
  } else {
    solved = capability.solve({
      ir,
      ignoreAmbiguities: Boolean(opts.ignoreAmbiguities),
      sweep: opts.sweep,
    });
  }
  if (!solved || !solved.success) {
    const error = (solved && solved.error) || '求解失败';
    emit(onEvent, { type: 'error', stage: 'solve', error });
    return { success: false, stage: 'solve', error, classification, ir };
  }

  emit(onEvent, { type: 'solve:done', result: solved.result });
  emit(onEvent, { type: 'done' });
  return { success: true, stage: 'done', classification, ir, result: solved.result };
}

module.exports = {
  CONFIDENCE_THRESHOLD,
  estimateConfidence,
  ruleClassify,
  modelClassify,
  classifyProblem,
  buildPlan,
  runPipeline,
};

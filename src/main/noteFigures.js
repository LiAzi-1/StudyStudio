'use strict';

/**
 * 笔记配图求解：按 IR 的 kind 分派到对应图示引擎。
 *
 * 笔记里的 `<!--figure:{...}-->` 原先只支持函数图（math）。这里把入口统一：
 * math 走数学引擎，control / circuit / one-line / phasor 走插件引擎；
 * 电力系统图必须先在分析工作台确认原图，笔记里不做隐式还原。
 */

const PLUGIN_KINDS = new Set(['control', 'circuit', 'one-line', 'phasor', 'powerSystem']);

function solveNoteFigure(input = {}, deps = {}) {
  const kind = String(input?.kind || 'math').trim() || 'math';
  try {
    if (kind === 'math') {
      const mathEngine = deps.mathEngine || require('./plugins/engines/math.js');
      return mathEngine.solve({ ...input, kind: 'math' }, {});
    }
    if (!PLUGIN_KINDS.has(kind)) {
      return { ok: false, error: `不支持的图示类型：${kind}` };
    }
    if (kind === 'powerSystem') {
      return {
        ok: false,
        error: '电力系统图需要先在分析工作台确认原图，再生成等值电路图，笔记里不能凭空还原',
      };
    }
    const analysisPlugins = deps.analysisPlugins || require('./plugins/index.js');
    const solved = analysisPlugins.solve({
      pluginId: input?.pluginId,
      ir: { ...input, kind },
    });
    if (!solved?.success) {
      return { ok: false, error: solved?.error || '生成示图失败' };
    }
    return solved.result || { ok: false, error: '生成示图失败' };
  } catch (error) {
    return { ok: false, error: error?.message || String(error) };
  }
}

module.exports = { solveNoteFigure, PLUGIN_KINDS };
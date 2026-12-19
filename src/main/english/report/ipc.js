'use strict';
/**
 * W8-M1 - 学习诊断 IPC。返回形状与 paper/writing 一致：{ ok:true, data } / { ok:false, code, message }。
 */
const diagnosis = require('./diagnosis.js');
const wrongCoach = require('./wrongCoach.js');
const batchAssistant = require('./batchAssistant.js');

const CHANNELS = ['translation:aiDiagnose', 'translation:aiExplainWrongWord', 'translation:aiBatchAnalyze'];

const HANDLERS = {
  'translation:aiDiagnose': (payload) => diagnosis.diagnose(payload || {}),
  'translation:aiExplainWrongWord': (payload) => wrongCoach.explain(payload || {}),
  'translation:aiBatchAnalyze': (payload) => batchAssistant.analyze(payload || {}),
};

function register({ ipcMain, getSnapshot, getSettings, aiStatus, aiComplete } = {}) {
  if (!ipcMain) throw new Error('缺少 ipcMain');
  diagnosis.attach({ getSnapshot, getSettings, aiStatus, aiComplete });
  wrongCoach.attach({ getSettings, aiStatus, aiComplete });
  batchAssistant.attach({ getSettings, aiStatus, aiComplete });

  for (const channel of CHANNELS) {
    try { ipcMain.removeHandler(channel); } catch { /* 幂等重装 */ }
    ipcMain.handle(channel, async (_event, payload = {}) => {
      try {
        const result = await HANDLERS[channel](payload || {});
        if (result && result.ok === false) {
          return { ok: false, code: result.code, message: result.message };
        }
        return { ok: true, data: result };
      } catch (error) {
        return { ok: false, code: 'E-RPT-500', message: error?.message || '诊断服务异常' };
      }
    });
  }
}

module.exports = { CHANNELS, register };

'use strict';
/**
 * 写作模块 IPC：写作词汇标记 / 词库联动 + 模板导入。
 * 返回形状与 paper/ipc.js 一致：{ ok:true, data } / { ok:false, code, message }。
 */
const service = require('./service.js');
const ime = require('./ime.js');

const CHANNELS = [
  'writing:addWord',
  'writing:addWordAuto',
  'writing:addToDeck',
  'writing:marks',
  'writing:removeWord',
  'writing:listTemplates',
  'writing:importTemplate',
  'writing:deleteTemplate',
  'writing:parseTemplate',
  'writing:autoImport',
  'writing:extractDocx',
  'writing:importMaterial',
  'writing:importCollocations',
  'writing:forceEnglishIme',
];

const HANDLERS = {
  'writing:addWord': (payload) => service.addWord(payload || {}),
  'writing:addWordAuto': (payload) => service.addWordAuto(payload || {}),
  'writing:addToDeck': (payload) => service.addMarkToDeck(payload || {}),
  'writing:marks': () => service.listMarks(),
  'writing:removeWord': (payload) => service.removeWord(payload || {}),
  'writing:listTemplates': () => service.listTemplates(),
  'writing:importTemplate': (payload) => service.importTemplate(payload || {}),
  'writing:deleteTemplate': (payload) => service.deleteTemplate(payload || {}),
  'writing:parseTemplate': (payload) => service.parseTemplateText(payload || {}),
  'writing:autoImport': (payload) => service.autoImport(payload || {}),
  'writing:extractDocx': (payload) => service.extractDocxText(payload || {}),
  'writing:importMaterial': (payload) => service.importMaterial(payload || {}),
  'writing:importCollocations': (payload) => service.importCollocations(payload || {}),
  'writing:forceEnglishIme': () => ime.forceEnglishIme(),
};

function register({ ipcMain, getDb, getSettings, aiStatus, aiComplete } = {}) {
  if (!ipcMain) throw new Error('缺少 ipcMain');
  service.attach({ getDb, getSettings, aiStatus, aiComplete });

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
        return { ok: false, code: 'E-WR-500', message: error?.message || '写作服务异常' };
      }
    });
  }
}

module.exports = { CHANNELS, register };
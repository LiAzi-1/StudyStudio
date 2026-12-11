'use strict';
/**
 * 练习 IPC 装配（T-M1-09）：7 条通道，统一 { ok, data } / { ok:false, code, message }。
 */

const service = require('./practiceService.js');

function wrap(handler) {
  return async (_event, payload = {}) => {
    try {
      const data = await handler(payload || {});
      if (data && data.ok === false) {
        return { ok: false, code: data.code || 'E-PRAC-008', message: data.message || '' };
      }
      return { ok: true, data };
    } catch (error) {
      return { ok: false, code: error?.code || 'E-PRAC-008', message: error?.message || '练习操作失败' };
    }
  };
}

function attachPractice({ ipcMain } = {}) {
  if (!ipcMain) return false;
  ipcMain.handle('translation:practiceSession', wrap((payload) => service.openPracticeSession(payload)));
  ipcMain.handle('translation:practiceQuestion', wrap((payload) => service.getPracticeQuestion(payload)));
  ipcMain.handle('translation:practiceSubmit', wrap((payload) => service.submitPractice(payload)));
  ipcMain.handle('translation:practiceSkip', wrap((payload) => service.skipPractice(payload)));
  ipcMain.handle('translation:practiceClose', wrap((payload) => service.closePractice(payload)));
  ipcMain.handle('translation:practiceStats', wrap((payload) => service.getPracticeStats(payload)));
  ipcMain.handle('translation:practiceExport', wrap((payload) => service.exportPracticeCsv(payload)));
  return true;
}

module.exports = { attachPractice, service };
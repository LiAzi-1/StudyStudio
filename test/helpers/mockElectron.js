'use strict';

const Module = require('node:module');

/**
 * 在主进程模块加载前把 electron 换成最小打桩，供数据层测试使用。
 * 返回 restore()，测试结束务必调用。
 */
function mockElectron(options = {}) {
  const userData = options.userData || process.cwd();
  const original = Module._load;
  const fake = {
    app: {
      getPath: () => userData,
      getName: () => 'StudyStudio',
      getVersion: () => '0.0.0-test',
      isPackaged: false,
    },
    ipcMain: { handle() {}, on() {}, removeHandler() {} },
    ipcRenderer: { invoke: async () => null, on() {}, send() {} },
    shell: { openExternal() {} },
    BrowserWindow: class {},
    nativeTheme: { shouldUseDarkColors: false },
  };
  Module._load = function patched(request, parent, isMain) {
    if (request === 'electron') return fake;
    return original.call(this, request, parent, isMain);
  };
  return () => {
    Module._load = original;
  };
}

module.exports = { mockElectron };
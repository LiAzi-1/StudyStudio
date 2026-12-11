'use strict';
/**
 * 移动端互通：装配层。
 *
 * 单例会话：开启时起 HTTP 网关 + 生成配对码，关闭时销毁服务并作废所有令牌。
 * 通过 deps 注入静态根 / deviceId / version，避免本模块直接依赖 electron，便于测试。
 */

const path = require('path');
const phoneUpload = require('../phoneUpload.js');
const translationReview = require('../translationReview.js');
const database = require('../database.js');
const questionAssets = require('../questionAssets.js');
const ai = require('../ai/index.js');
const writingService = require('../english/writing/service.js');
const quizSession = require('../english/practice/quizSession.js');
const pluginsService = require('../plugins/index.js');

const { createPluginGateway } = require('./plugins.js');
const { createPairing } = require('./pairing.js');
const { createDeviceStore } = require('./devices.js');
const { createHandlers } = require('./router.js');
const { createInteropServer, listen, PREFERRED_PORT } = require('./server.js');

let deps = {
  getStaticRoot: () => path.resolve(__dirname, '..', '..', '..', 'dist'),
  getDeviceId: () => '',
  getVersion: () => '',
  getBuildTime: () => '',
  getDevicesPath: () => '',
  log: () => {},
};

let session = null;

function configure(next = {}) {
  deps = { ...deps, ...next };
}

function buildUrls(port, code) {
  return phoneUpload.listLanAddresses().map((item) => ({
    address: item.address,
    interfaceName: item.name,
    url: `http://${item.address}:${port}/mobile.html?pair=${code}`,
  }));
}

function currentPayload(extra = {}) {
  if (!session) return { success: true, running: false };
  return {
    success: true,
    running: true,
    port: session.port,
    pairCode: session.pairCode,
    pairExpiresAt: session.pairExpiresAt,
    urls: session.urls,
    ...extra,
  };
}

async function start() {
  if (session) return currentPayload({ reused: true });
  const addresses = phoneUpload.listLanAddresses();
  if (!addresses.length) {
    return {
      success: false,
      code: 'NO_LAN',
      error: '没有找到局域网地址',
      hint: '请确认电脑已连接 Wi-Fi 或网线，并且没有被 VPN 独占网络；连接后重试。',
    };
  }

  const pairing = createPairing();
  const deviceStore = createDeviceStore({ filePath: deps.getDevicesPath(), log: deps.log });
  const pluginGateway = createPluginGateway({
    pluginsService,

    getAISettings: () => database.getAISettings(),
  });
  const handlers = createHandlers({
    translationReview,
    database,
    writingService,
    quizSession,
    pluginGateway,
    getDeviceId: deps.getDeviceId,
    getVersion: deps.getVersion,
    getBuildTime: deps.getBuildTime,
    aiComplete: (settings, options) => ai.complete(settings, options),
    aiGeneratePaper: (settings, config) => ai.generatePaper(settings, config),
    getAISettings: () => database.getAISettings(),
  });
  const { server } = createInteropServer({
    pairing,
    deviceStore,
    handlers,
    staticRoot: deps.getStaticRoot(),
    assetResolver: (relative) => questionAssets.resolveAssetPath(relative),
    log: deps.log,
  });

  let port;
  try {
    port = await listen(server, PREFERRED_PORT);
  } catch (error) {
    try {
      port = await listen(server, 0);
    } catch (fallbackError) {
      return {
        success: false,
        code: 'LISTEN_FAILED',
        error: `启动互通服务失败：${fallbackError.message || fallbackError}`,
        hint: '请检查是否有安全软件拦截本地端口监听。',
      };
    }
  }

  const { code, expiresAt } = pairing.issuePairCode();
  session = {
    server,
    pairing,
    deviceStore,
    port,
    pairCode: code,
    pairExpiresAt: expiresAt,
    urls: buildUrls(port, code),
  };
  return currentPayload();
}

function refreshCode() {
  if (!session) return { success: false, running: false, error: '互通尚未启动' };
  const { code, expiresAt } = session.pairing.issuePairCode();
  session.pairCode = code;
  session.pairExpiresAt = expiresAt;
  session.urls = buildUrls(session.port, code);
  return currentPayload();
}

function stop() {
  if (!session) return { success: true, running: false };
  try {
    session.server.close();
  } catch { /* 忽略关闭异常 */ }
  try {
    // 只作废本次会话的短令牌；设备令牌持久化，重启/关闭互通后仍可免扫码
    session.pairing.revokeAll();
  } catch { /* 忽略 */ }
  session = null;
  return { success: true, running: false };
}

function revokeDevices() {
  const store = session?.deviceStore
    || createDeviceStore({ filePath: deps.getDevicesPath(), log: deps.log });
  const result = store.revokeAll();
  if (session?.deviceStore) session.deviceStore = store;
  return { success: true, revoked: result.revoked };
}

function status() {
  return currentPayload();
}

function attach({ ipcMain } = {}) {
  if (!ipcMain) return false;
  ipcMain.handle('interop:start', () => start());
  ipcMain.handle('interop:stop', () => stop());
  ipcMain.handle('interop:status', () => status());
  ipcMain.handle('interop:refreshCode', () => refreshCode());
  ipcMain.handle('interop:revokeDevices', () => revokeDevices());
  return true;
}

module.exports = { attach, configure, start, stop, status, refreshCode, revokeDevices };
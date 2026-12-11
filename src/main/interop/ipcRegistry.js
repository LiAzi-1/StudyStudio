'use strict';
/**
 * 平板互通：ipcMain.handle 注册表捕获 + 假 event 转发。
 *
 * main.js 顶部调用 installCapture() 后，应用内所有 ipcMain.handle 注册
 * （含各模块 require 期注册）都会被记录到本注册表。desktopBridge.invoke 兜底时
 * 按 channel 找到 handler 原样调用，返回值与桌面 ipcRenderer.invoke 完全一致，
 * 让平板 1:1 复用桌面整个 IPC 面，而不是逐个重写桥接方法。
 *
 * 假 event.sender 会把 handler 内部 webContents.send 的进度/流式事件缓冲起来，
 * 平板通过 desktop 方法 events.drain 轮询拉取，驱动 AI 流式回复 / 识别进度等 UI。
 */

const registry = new Map();
let buffer = [];
let captured = false;

function createFakeSender() {
  return {
    id: -1,
    isDestroyed: () => false,
    send: (channel, payload) => {
      if (buffer.length < 500) {
        buffer.push({ channel: String(channel || ''), payload, at: Date.now() });
      }
    },
  };
}

function fakeEvent() {
  return { sender: createFakeSender() };
}

/** 必须在 main.js 其他 require 之前调用，才能捕获 require 期注册的 handler */
function installCapture() {
  if (captured) return true;
  captured = true;
  try {
    const { ipcMain } = require('electron');
    if (!ipcMain || typeof ipcMain.handle !== 'function') return false;
    const original = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, handler) => {
      if (channel && typeof handler === 'function') registry.set(String(channel), handler);
      return original(channel, handler);
    };
    return true;
  } catch {
    return false;
  }
}

function getHandler(channel) {
  return registry.get(String(channel || '')) || null;
}

function has(channel) {
  return registry.has(String(channel || ''));
}

function size() {
  return registry.size;
}

/** 与桌面 ipcRenderer.invoke(channel, ...args) 语义一致：handler(event, ...args) */
async function invoke(channel, ...args) {
  const handler = getHandler(channel);
  if (!handler) {
    const error = new Error(`未知的桌面通道：${channel}`);
    error.code = 'E_UNKNOWN_METHOD';
    throw error;
  }
  return handler(fakeEvent(), ...args);
}

/** 取走缓冲的事件（prefix 可选：精确匹配或「prefix:子事件」前缀匹配） */
function drainEvents(prefix) {
  if (!prefix) {
    const items = buffer;
    buffer = [];
    return items;
  }
  const keep = [];
  const hit = [];
  for (const item of buffer) {
    const matched = item.channel === prefix || item.channel.startsWith(`${prefix}:`);
    (matched ? hit : keep).push(item);
  }
  buffer = keep;
  return hit;
}

module.exports = { installCapture, getHandler, has, invoke, drainEvents, size };

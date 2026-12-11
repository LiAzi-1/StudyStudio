'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const routing = require('../src/main/plugins/routing.js');

test('旧 ID 的电路类 kind 路由到电路图绘制', () => {
  for (const kind of ['circuit', 'one-line', 'powerSystem']) {
    assert.deepEqual(routing.resolvePluginId({ pluginId: 'electrical-analysis', kind }), {
      ok: true,
      id: 'circuit-diagram',
      mappedFrom: 'electrical-analysis',
    });
  }
});

test('旧 ID 的相量类 kind 路由到电机学图示', () => {
  assert.deepEqual(routing.resolvePluginId({ pluginId: 'electrical-analysis', kind: 'phasor' }), {
    ok: true,
    id: 'electrical-machines-diagram',
    mappedFrom: 'electrical-analysis',
  });
});

test('旧 ID 无法判定类型时返回退役错误而不是猜测', () => {
  for (const kind of ['', null, undefined, 'unknown']) {
    const result = routing.resolvePluginId({ pluginId: 'electrical-analysis', kind });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'E_PLUGIN_ID_RETIRED');
    assert.match(result.message, /电路图绘制/);
    assert.match(result.message, /电机学图示/);
  }
});

test('延后类别返回尚未上线错误', () => {
  for (const id of ['digital-electronics-diagram']) {
    const result = routing.resolvePluginId({ pluginId: id, kind: 'circuit' });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'E_PLUGIN_NOT_LAUNCHED');
    assert.match(result.message, /尚未上线/);
  }
});

test('control 引擎路由到自动控制原理绘图', () => {
  assert.deepEqual(routing.resolvePluginId({ kind: 'control' }), { ok: true, id: 'automation-diagram' });
  assert.deepEqual(routing.resolvePluginId({ pluginId: 'electrical-analysis', kind: 'control' }), {
    ok: true,
    id: 'automation-diagram',
    mappedFrom: 'electrical-analysis',
  });
});

test('本期三个新 ID 直通', () => {
  for (const id of ['circuit-diagram', 'electrical-machines-diagram', 'automation-diagram']) {
    assert.deepEqual(routing.resolvePluginId({ pluginId: id, kind: 'circuit' }), { ok: true, id });
  }
});

test('未知 ID 原样返回，交给 findPlugin 判定不存在', () => {
  assert.deepEqual(routing.resolvePluginId({ pluginId: 'custom-plugin' }), { ok: true, id: 'custom-plugin' });
});

test('缺少插件 ID 返回可读错误', () => {
  const result = routing.resolvePluginId({});
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E_PLUGIN_ID_REQUIRED');
});
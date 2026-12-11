'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const D = require('../src/shared/plugins/mathDiagram.js');

test('buildDiagram 产出 viewport/axes/layers/objects 四键', () => {
  const diagram = D.buildDiagram({
    viewport: { xMin: -3, xMax: 3, yMin: -5, yMax: 5 },
    axes: { ticks: { x: [-1, 0, 1], y: [-2, 0, 2] } },
    layers: [
      { id: 'curve_main', type: 'curve', points: [{ x: -1, y: 1 }, null, { x: 1, y: 1 }] },
      { id: 'pt_ext_0', type: 'point', x: -1, y: 2, label: '极大' },
    ],
  });
  assert.deepEqual(Object.keys(diagram).sort(), ['axes', 'layers', 'objects', 'viewport']);
  assert.equal(diagram.viewport.aspect, 'auto');
  assert.equal(diagram.axes.xLabel, 'x');
});

test('validateDiagram 对合法结构返回 ok', () => {
  const diagram = D.buildDiagram({
    viewport: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 },
    layers: [{ id: 'c', type: 'curve', points: [{ x: 0, y: 0 }] }],
  });
  const checked = D.validateDiagram(diagram);
  assert.equal(checked.ok, true, checked.errors.join('；'));
});

test('layer.type 只接受枚举，surface3d 不进入产出', () => {
  assert.deepEqual(D.LAYER_TYPES, ['curve', 'segment', 'point', 'region', 'vector', 'text', 'surface3d']);
  assert.throws(() => D.buildDiagram({
    viewport: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 },
    layers: [{ id: 'bad', type: 'mesh', points: [] }],
  }), (err) => err.code === 'E_MATH_PARAM_RANGE');
  const diagram = D.buildDiagram({
    viewport: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 },
    layers: [{ id: 'c', type: 'curve', points: [{ x: 0, y: 0 }] }],
  });
  assert.equal(diagram.layers.some((layer) => layer.type === 'surface3d'), false);
});

test('objects 含 id/kind/visible/editable/source 五个字段', () => {
  const diagram = D.buildDiagram({
    viewport: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 },
    layers: [
      { id: 'c', type: 'curve', points: [{ x: 0, y: 0 }] },
      { id: 'p', type: 'point', x: 0, y: 0 },
    ],
  });
  for (const object of diagram.objects) {
    for (const key of ['id', 'kind', 'visible', 'editable', 'source']) {
      assert.ok(Object.prototype.hasOwnProperty.call(object, key), key);
    }
  }
  assert.equal(diagram.objects.find((object) => object.id === 'p').editable, true);
  assert.equal(diagram.objects.find((object) => object.id === 'c').editable, false);
});

test('曲线断线 null 保留，非有限点被清理', () => {
  const diagram = D.buildDiagram({
    viewport: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 },
    layers: [{
      id: 'c',
      type: 'curve',
      points: [{ x: -1, y: 1 }, { x: 0, y: NaN }, { x: 1, y: 1 }],
    }],
  });
  assert.deepEqual(diagram.layers[0].points, [{ x: -1, y: 1 }, null, { x: 1, y: 1 }]);
});

test('viewport 非法时拒绝装配', () => {
  assert.throws(() => D.buildDiagram({
    viewport: { xMin: 1, xMax: 1, yMin: -1, yMax: 1 },
    layers: [{ id: 'c', type: 'curve', points: [{ x: 0, y: 0 }] }],
  }), (err) => err.code === 'E_MATH_PARAM_RANGE');
});

test('emptyDiagram 可校验且带占位文本', () => {
  const diagram = D.emptyDiagram({ xMin: -1, xMax: 1, yMin: -1, yMax: 1 });
  const checked = D.validateDiagram(diagram);
  assert.equal(checked.ok, true, checked.errors.join('；'));
  assert.equal(diagram.layers[0].type, 'text');
  assert.equal(diagram.objects[0].editable, false);
});

test('validateDiagram 能报出非有限坐标与非法 object', () => {
  const broken = {
    viewport: { xMin: -1, xMax: 1, yMin: -1, yMax: 1 },
    axes: {},
    layers: [{ id: 'p', type: 'point', x: Infinity, y: 0 }],
    objects: [{ id: 'p', kind: 'point', visible: true, editable: false, source: 'bad' }],
  };
  const checked = D.validateDiagram(broken);
  assert.equal(checked.ok, false);
  assert.ok(checked.errors.some((item) => item.includes('坐标非有限')));
  assert.ok(checked.errors.some((item) => item.includes('source')));
});
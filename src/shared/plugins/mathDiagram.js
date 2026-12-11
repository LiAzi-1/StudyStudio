'use strict';
/**
 * 数学 diagram 的装配与校验。
 *
 * diagram 只描述图元与坐标，不含数值来源逻辑；所有坐标必须有限，
 * 曲线用 null 表示断线（奇点 / 定义域空洞）。
 */

const { DIGITS, MATH_ERRORS } = require('./mathConstants.js');

const LAYER_TYPES = Object.freeze(['curve', 'segment', 'point', 'region', 'vector', 'text', 'surface3d']);
const OBJECT_KINDS = LAYER_TYPES;
const OBJECT_SOURCES = Object.freeze(['solve', 'ai', 'manual', 'user']);

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function finiteOrNull(value) {
  return isFiniteNumber(value) ? value : null;
}

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function sanitizeCurvePoints(points) {
  if (!Array.isArray(points)) return [];
  const output = [];
  let pendingNull = false;
  for (const point of points) {
    if (!point || typeof point !== 'object') {
      pendingNull = true;
      continue;
    }
    const x = Number(point.x);
    const y = Number(point.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      pendingNull = true;
      continue;
    }
    if (pendingNull && output.length) output.push(null);
    pendingNull = false;
    output.push({ x, y });
  }
  return output;
}

function sanitizeLayer(layer) {
  const type = String(layer.type || '').trim();
  if (!LAYER_TYPES.includes(type) || type === 'surface3d') {
    throw fail(MATH_ERRORS.paramRange, `不支持的图层类型：${type || '空'}`);
  }
  const base = {
    id: String(layer.id || '').trim(),
    type,
  };
  if (!base.id) throw fail(MATH_ERRORS.paramRange, '图层缺少 id');
  if (layer.label !== undefined && layer.label !== null) base.label = String(layer.label);
  if (layer.style && typeof layer.style === 'object') base.style = { ...layer.style };

  if (type === 'curve') {
    base.points = sanitizeCurvePoints(layer.points);
    if (!base.points.length) throw fail(MATH_ERRORS.paramRange, `曲线 ${base.id} 没有有效点`);
    if (layer.dashed === true) base.dashed = true;
    if (layer.closed === true) base.closed = true;
  } else if (type === 'segment') {
    const values = ['x1', 'y1', 'x2', 'y2'].map((key) => Number(layer[key]));
    if (!values.every(Number.isFinite)) throw fail(MATH_ERRORS.paramRange, `线段 ${base.id} 坐标非法`);
    [base.x1, base.y1, base.x2, base.y2] = values;
    if (layer.dashed === true) base.dashed = true;
  } else if (type === 'point') {
    const x = Number(layer.x);
    const y = Number(layer.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw fail(MATH_ERRORS.paramRange, `点 ${base.id} 坐标非法`);
    base.x = x;
    base.y = y;
    if (layer.shape && ['circle', 'square', 'triangle'].includes(layer.shape)) base.shape = layer.shape;
  } else if (type === 'region') {
    base.points = sanitizeCurvePoints(layer.points);
    if (base.points.length < 3) throw fail(MATH_ERRORS.paramRange, `区域 ${base.id} 顶点不足`);
    if (layer.fill !== undefined && layer.fill !== null) base.fill = String(layer.fill);
  } else if (type === 'vector') {
    const values = ['x', 'y', 'dx', 'dy'].map((key) => Number(layer[key]));
    if (!values.every(Number.isFinite)) throw fail(MATH_ERRORS.paramRange, `向量 ${base.id} 分量非法`);
    [base.x, base.y, base.dx, base.dy] = values;
  } else if (type === 'text') {
    const x = Number(layer.x);
    const y = Number(layer.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw fail(MATH_ERRORS.paramRange, `文本 ${base.id} 坐标非法`);
    base.x = x;
    base.y = y;
    base.content = String(layer.content === undefined || layer.content === null ? '' : layer.content);
    base.latex = layer.latex === true;
  }
  return base;
}

function buildObjects(layers, source = 'solve') {
  const origin = OBJECT_SOURCES.includes(source) ? source : 'solve';
  return layers.map((layer) => ({
    id: layer.id,
    kind: layer.type,
    visible: true,
    editable: layer.type === 'point',
    source: origin,
    ...(layer.label ? { label: layer.label } : {}),
  }));
}

/**
 * 装配 diagram。viewport 必须显式给出（由 solve 按定义域推导后回填），
 * axes 缺省值按 viewport 自动补齐。
 */
function buildDiagram(model = {}, meta = {}) {
  const viewport = model.viewport;
  if (!viewport || !['xMin', 'xMax', 'yMin', 'yMax'].every((key) => Number.isFinite(Number(viewport[key])))) {
    throw fail(MATH_ERRORS.paramRange, 'diagram.viewport 缺失或非法');
  }
  const normalizedViewport = {
    xMin: Number(viewport.xMin),
    xMax: Number(viewport.xMax),
    yMin: Number(viewport.yMin),
    yMax: Number(viewport.yMax),
    aspect: viewport.aspect === 'equal' ? 'equal' : 'auto',
  };
  if (normalizedViewport.xMin >= normalizedViewport.xMax || normalizedViewport.yMin >= normalizedViewport.yMax) {
    throw fail(MATH_ERRORS.paramRange, 'diagram.viewport 要求 xMin<xMax 且 yMin<yMax');
  }

  const layers = (Array.isArray(model.layers) ? model.layers : []).map(sanitizeLayer);
  if (!layers.length) throw fail(MATH_ERRORS.paramRange, 'diagram 至少需要一个图层');

  const axes = model.axes && typeof model.axes === 'object'
    ? {
      grid: model.axes.grid !== false,
      xLabel: String(model.axes.xLabel || 'x'),
      yLabel: String(model.axes.yLabel || 'y'),
      ticks: {
        x: Array.isArray(model.axes.ticks && model.axes.ticks.x) ? model.axes.ticks.x.filter(isFiniteNumber) : [],
        y: Array.isArray(model.axes.ticks && model.axes.ticks.y) ? model.axes.ticks.y.filter(isFiniteNumber) : [],
      },
    }
    : { grid: true, xLabel: 'x', yLabel: 'y', ticks: { x: [], y: [] } };

  return {
    viewport: normalizedViewport,
    axes,
    layers,
    objects: buildObjects(layers, meta.source),
  };
}

function emptyDiagram(viewport = { xMin: -1, xMax: 1, yMin: -1, yMax: 1 }) {
  return {
    viewport: {
      xMin: Number(viewport.xMin),
      xMax: Number(viewport.xMax),
      yMin: Number(viewport.yMin),
      yMax: Number(viewport.yMax),
      aspect: 'auto',
    },
    axes: { grid: false, xLabel: 'x', yLabel: 'y', ticks: { x: [], y: [] } },
    layers: [{
      id: 'placeholder',
      type: 'text',
      x: (Number(viewport.xMin) + Number(viewport.xMax)) / 2,
      y: (Number(viewport.yMin) + Number(viewport.yMax)) / 2,
      content: '暂无可绘制内容',
      latex: false,
    }],
    objects: [{
      id: 'placeholder',
      kind: 'text',
      visible: true,
      editable: false,
      source: 'solve',
    }],
  };
}

function validateDiagram(diagram) {
  const errors = [];
  if (!diagram || typeof diagram !== 'object') return { ok: false, errors: ['diagram 不是对象'] };
  const viewport = diagram.viewport;
  if (!viewport || !['xMin', 'xMax', 'yMin', 'yMax'].every((key) => Number.isFinite(Number(viewport[key])))) {
    errors.push('viewport 缺失或非有限');
  } else if (Number(viewport.xMin) >= Number(viewport.xMax) || Number(viewport.yMin) >= Number(viewport.yMax)) {
    errors.push('viewport 区间非法');
  }
  if (!diagram.axes || typeof diagram.axes !== 'object') errors.push('axes 缺失');
  if (!Array.isArray(diagram.layers) || !diagram.layers.length) errors.push('layers 为空');
  if (!Array.isArray(diagram.objects)) errors.push('objects 缺失');

  for (const layer of Array.isArray(diagram.layers) ? diagram.layers : []) {
    if (!layer || !layer.id) errors.push('layer 缺少 id');
    if (!LAYER_TYPES.includes(layer.type)) errors.push(`layer.type 非法：${layer && layer.type}`);
    if (layer.type === 'curve' && Array.isArray(layer.points)) {
      for (const point of layer.points) {
        if (point === null) continue;
        if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) {
          errors.push(`curve ${layer.id} 含非有限点`);
          break;
        }
      }
    }
    if (layer.type === 'point' && (!Number.isFinite(layer.x) || !Number.isFinite(layer.y))) {
      errors.push(`point ${layer.id} 坐标非有限`);
    }
    if (layer.type === 'segment' && !['x1', 'y1', 'x2', 'y2'].every((key) => Number.isFinite(layer[key]))) {
      errors.push(`segment ${layer.id} 坐标非有限`);
    }
    if (layer.type === 'vector' && !['x', 'y', 'dx', 'dy'].every((key) => Number.isFinite(layer[key]))) {
      errors.push(`vector ${layer.id} 分量非有限`);
    }
    if (layer.type === 'text' && (!Number.isFinite(layer.x) || !Number.isFinite(layer.y))) {
      errors.push(`text ${layer.id} 坐标非有限`);
    }
    if (layer.type === 'region' && Array.isArray(layer.points) && layer.points.length < 3) {
      errors.push(`region ${layer.id} 顶点不足`);
    }
  }

  for (const object of Array.isArray(diagram.objects) ? diagram.objects : []) {
    if (!object || !object.id || !OBJECT_KINDS.includes(object.kind)) errors.push('object 的 id 或 kind 非法');
    if (typeof object.visible !== 'boolean') errors.push(`object ${object && object.id} 缺少 visible`);
    if (typeof object.editable !== 'boolean') errors.push(`object ${object && object.id} 缺少 editable`);
    if (!OBJECT_SOURCES.includes(object.source)) errors.push(`object ${object && object.id} 的 source 非法`);
  }

  return { ok: errors.length === 0, errors };
}

module.exports = {
  LAYER_TYPES,
  OBJECT_KINDS,
  OBJECT_SOURCES,
  DIGITS,
  buildDiagram,
  emptyDiagram,
  validateDiagram,
};
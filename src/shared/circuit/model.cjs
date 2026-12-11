'use strict';
/**
 * 电路图规范模型（AI 生成 + 用户受限调整）。
 *
 * 唯一权威数据结构：
 * {
 *   version: 1,
 *   gridSize: 20,
 *   components: [{ id, type, label, position:{x,y}, rotation, ports:[portId], properties, locked }],
 *   ports: [{ id, direction:'in'|'out', index, relativePos:{x,y} }],
 *   wires: [{ id, sourcePortId, targetPortId, waypoints:[{x,y}], manual:false, locked:false }]
 * }
 *
 * 约定：
 * 1. 所有 id 稳定。normalizeCircuit 不重排 AI 给的 id；只有缺失/冲突时才补齐，并给出 warning。
 * 2. wire.waypoints 只存中间折点，不含两个端口端点；端点永远由 sourcePortId/targetPortId 绑定。
 * 3. manual=true 的线保留用户折点，元件移动时只更新首尾段。
 * 4. 本文件是纯函数，主进程与渲染层共用，便于端到端验收测试。
 */

const VERSION = 1;
const EPS = 0.75;

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const point = (value) => {
  if (Array.isArray(value)) return { x: num(value[0]), y: num(value[1]) };
  return { x: num(value?.x), y: num(value?.y) };
};
const samePoint = (a, b) => Math.abs(a.x - b.x) < EPS && Math.abs(a.y - b.y) < EPS;
const clampInt = (value, min, max, fallback) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
};
const snapValue = (value, grid) => Math.round(num(value) / grid) * grid;
const isLocked = (item) => Boolean(item?.locked);

function createEmptyCircuit(gridSize = 20) {
  return {
    version: VERSION,
    gridSize: clampInt(gridSize, 5, 100, 20),
    components: [],
    ports: [],
    wires: [],
  };
}

/**
 * 修复「多个输入端口共用一个 portId」的历史数据：
 * 为第 2 根及之后的线克隆端口，并让端口朝向各自的连线方向，
 * 这样旧缓存打开后不会出现橙色非法线，也保留用户已有折点。
 */
function repairPortCollisions(circuit) {
  const ports = (circuit.ports || []).map((p) => ({ ...p }));
  const portById = new Map(ports.map((p) => [String(p.id), p]));
  const compByPort = new Map();
  (circuit.components || []).forEach((c) => (c.ports || []).forEach((pid) => compByPort.set(String(pid), c)));
  const absOf = (portId) => {
    const p = portById.get(String(portId));
    const c = compByPort.get(String(portId));
    if (!p || !c) return null;
    const rp = rotatePoint(p.relativePos || { x: 0, y: 0 }, c.rotation || 0);
    return { x: num(c.position?.x) + rp.x, y: num(c.position?.y) + rp.y };
  };
  const usedTargets = new Set();
  const extra = [];
  let seq = 0;
  const wires = (circuit.wires || []).map((wire) => {
    const key = String(wire.targetPortId);
    if (!usedTargets.has(key)) { usedTargets.add(key); return wire; }
    const original = portById.get(key);
    const owner = compByPort.get(key);
    if (!original || !owner) return wire;
    let id = `${key}#${++seq}`;
    while (portById.has(id)) id = `${key}#${++seq}`;
    let rp = { ...(original.relativePos || { x: -12, y: 0 }) };
    const src = absOf(wire.sourcePortId);
    if (src) {
      const dx = src.x - num(owner.position?.x);
      const dy = src.y - num(owner.position?.y);
      const len = Math.hypot(dx, dy) || 1;
      const radius = Math.max(10, Math.hypot(rp.x, rp.y) || 12);
      rp = { x: Math.round((dx / len) * radius), y: Math.round((dy / len) * radius) };
    }
    const clone = { ...original, id, relativePos: rp };
    portById.set(id, clone);
    extra.push({ port: clone, ownerId: String(owner.id) });
    usedTargets.add(id);
    return { ...wire, targetPortId: id };
  });
  if (!extra.length) return circuit;
  const components = (circuit.components || []).map((c) => {
    const added = extra.filter((e) => e.ownerId === String(c.id)).map((e) => e.port.id);
    return added.length ? { ...c, ports: [...(c.ports || []), ...added] } : c;
  });
  return { ...circuit, components, ports: [...ports, ...extra.map((e) => e.port)], wires };
}

/**
 * 把 AI 输出规范化成权威结构。不做任何几何美化，不重编号。
 * @returns {{circuit, warnings: string[]}}
 */
function normalizeCircuit(input, options = {}) {
  const src = (input && typeof input === 'object' && input.circuit && typeof input.circuit === 'object')
    ? input.circuit
    : (input && typeof input === 'object' ? input : {});
  const warnings = [];
  const gridSize = clampInt(src.gridSize ?? options.gridSize, 5, 100, 20);
  const usedIds = new Set();
  let autoSeq = 0;

  const takeId = (value, prefix) => {
    let id = String(value ?? '').trim();
    if (!id) {
      autoSeq += 1;
      id = `${prefix}-auto-${autoSeq}`;
      warnings.push(`缺少 id 的${prefix}已自动生成 ${id}（原图 id 未改动）`);
    }
    if (usedIds.has(id)) {
      const base = id;
      let seq = 2;
      while (usedIds.has(`${base}-${seq}`)) seq += 1;
      id = `${base}-${seq}`;
      warnings.push(`重复 id ${base} 已消歧为 ${id}`);
    }
    usedIds.add(id);
    return id;
  };

  // 1) 端口：顶层 ports 与 component.ports 内的对象都要收上来，组件里只保留 id 引用。
  const rawComponents = Array.isArray(src.components) ? src.components.slice(0, 400) : [];
  const portMap = new Map();
  const rawPorts = Array.isArray(src.ports) ? src.ports.slice(0, 1200) : [];
  const collectPort = (raw, fallbackIndex) => {
    const direction = raw?.direction === 'out' || raw?.direction === 'source' ? 'out' : 'in';
    const relativePos = point(raw?.relativePos ?? raw?.position ?? null);
    const index = clampInt(raw?.index, 0, 1000, fallbackIndex);
    return {
      id: String(raw?.id ?? '').trim(),
      direction,
      index,
      relativePos: (Number.isFinite(Number(raw?.relativePos?.x)) || Number.isFinite(Number(raw?.relativePos?.y)))
        ? relativePos
        : { x: direction === 'out' ? 44 : -44, y: 0 },
    };
  };
  rawPorts.forEach((raw, i) => {
    const p = collectPort(raw, i);
    if (!p.id) return;
    if (portMap.has(p.id)) { warnings.push(`端口 id ${p.id} 重复，已忽略后者`); return; }
    portMap.set(p.id, p);
    usedIds.add(p.id);
  });

  const components = rawComponents.map((raw, index) => {
    const id = takeId(raw?.id, 'component');
    const embedded = Array.isArray(raw?.ports) ? raw.ports : [];
    const portIds = [];
    embedded.forEach((entry, portIndex) => {
      if (typeof entry === 'string' || typeof entry === 'number') {
        const pid = String(entry).trim();
        if (pid && portMap.has(pid)) {
          if (!portIds.includes(pid)) portIds.push(pid);
        } else if (pid) {
          warnings.push(`元件 ${id} 引用了未知端口 ${pid}，已忽略`);
        }
        return;
      }
      const p = collectPort(entry, portIndex);
      if (!p.id) return;
      if (portMap.has(p.id)) {
        if (!portIds.includes(p.id)) portIds.push(p.id);
        return;
      }
      portMap.set(p.id, p);
      usedIds.add(p.id);
      portIds.push(p.id);
    });
    const rotation = clampInt(raw?.rotation, 0, 359, 0);
    const normalizedRotation = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
    return {
      id,
      type: String(raw?.type || 'element').trim(),
      label: String(raw?.label ?? '').trim(),
      position: point(raw?.position ?? { x: raw?.x, y: raw?.y }),
      rotation: normalizedRotation,
      ports: portIds,
      properties: (raw?.properties && typeof raw.properties === 'object' && !Array.isArray(raw.properties))
        ? { ...raw.properties } : {},
      locked: Boolean(raw?.locked),
      edited: Boolean(raw?.edited),
    };
  });

  const ports = Array.from(portMap.values()).map((p) => ({
    id: p.id,
    direction: p.direction,
    index: clampInt(p.index, 0, 1000, 0),
    relativePos: { x: num(p.relativePos.x), y: num(p.relativePos.y) },
  }));

  // 旧数据的元件端点还是 ±44 / ±59；符号放大到 132×60 后统一迁到 ±66，
  // 只迁移「水平两端」的端口，不影响母线/节点与自定义端口。
  const NODE_TYPE_SET = new Set(['junction', 'bus', 'port']);
  components.forEach((c) => {
    if (NODE_TYPE_SET.has(c.type)) return;
    c.ports.forEach((pid) => {
      const p = ports.find((x) => String(x.id) === String(pid));
      if (!p) return;
      const rp = p.relativePos;
      if (Math.abs(rp.y) > 2) return;
      const ax = Math.abs(rp.x);
      if (Math.abs(ax - 44) < 3 || Math.abs(ax - 59) < 3) {
        p.relativePos = { x: rp.x >= 0 ? 66 : -66, y: 0 };
      }
    });
  });

  const portIds = new Set(ports.map((p) => p.id));
  const ownerOf = new Map();
  components.forEach((c) => c.ports.forEach((pid) => ownerOf.set(pid, c.id)));
  ports.filter((p) => !ownerOf.has(p.id)).forEach((p) => {
    warnings.push(`端口 ${p.id} 未被任何元件引用，已保留但不参与连线`);
  });

  const rawWires = Array.isArray(src.wires) ? src.wires.slice(0, 2000) : [];
  const wires = [];
  rawWires.forEach((raw) => {
    const id = takeId(raw?.id, 'wire');
    const sourcePortId = String(raw?.sourcePortId ?? '').trim();
    const targetPortId = String(raw?.targetPortId ?? '').trim();
    const waypoints = (Array.isArray(raw?.waypoints) ? raw.waypoints : []).slice(0, 40).map(point);
    if (!portIds.has(sourcePortId) || !portIds.has(targetPortId)) {
      warnings.push(`连线 ${id} 引用了不存在的端口，已忽略该线`);
      return;
    }
    wires.push({
      id,
      sourcePortId,
      targetPortId,
      waypoints,
      manual: Boolean(raw?.manual),
      locked: Boolean(raw?.locked),
      edited: Boolean(raw?.edited),
    });
  });

  const circuit = { version: VERSION, gridSize, components, ports, wires };
  // 旧缓存 / 早期 AI 结果可能让多根线共用一个输入端口：按支路补齐端口，
  // 保留原有折点与 manual/locked，不重建整张图。
  const repaired = repairPortCollisions(circuit);
  // 自动线：没有折点或折点已不合法（端口修复后出现斜线）时才重算；
  // 合法折点原样保留，保证「导出再导入」完全一致。手动线永不自动改。
  repaired.wires = repaired.wires.map((wire) => {
    if (wire.manual) return wire;
    const pts = wirePoints(repaired, wire);
    const empty = !wire.waypoints || wire.waypoints.length === 0;
    if (empty || !isOrthogonal(pts)) return routeWire(repaired, wire);
    return wire;
  });
  const validation = validateCircuit(repaired);
  return { circuit: repaired, warnings: [...warnings, ...validation.errors.map((e) => `校验提示：${e}`)] };
}

/* ------------------------------ 几何与布线 ------------------------------ */

function componentMap(circuit) {
  return new Map((circuit?.components || []).map((c) => [String(c.id), c]));
}
function portMapOf(circuit) {
  return new Map((circuit?.ports || []).map((p) => [String(p.id), p]));
}
function ownerMap(circuit) {
  const map = new Map();
  (circuit?.components || []).forEach((c) => (c.ports || []).forEach((pid) => map.set(String(pid), String(c.id))));
  return map;
}

function rotatePoint(p, degrees) {
  const rad = degrees * Math.PI / 180;
  const cos = Math.cos(rad); const sin = Math.sin(rad);
  return { x: p.x * cos - p.y * sin, y: p.x * sin + p.y * cos };
}

function portAbsolute(circuit, portId) {
  const port = portMapOf(circuit).get(String(portId));
  if (!port) return null;
  const component = componentMap(circuit).get(
    (circuit?.components || []).find((c) => (c.ports || []).some((p) => String(p) === String(portId)))?.id
  );
  if (!component) return null;
  const rotated = rotatePoint(port.relativePos, component.rotation || 0);
  return { x: num(component.position?.x) + rotated.x, y: num(component.position?.y) + rotated.y };
}

/** 端口朝外方向；用于决定导线从端口哪一侧引出 */
function portOutward(circuit, portId) {
  const port = portMapOf(circuit).get(String(portId));
  if (!port) return { x: 1, y: 0 };
  const owner = (circuit?.components || []).find((c) => (c.ports || []).some((p) => String(p) === String(portId)));
  const rp = port.relativePos || { x: 0, y: 0 };
  let local;
  if (Math.abs(num(rp.x)) >= Math.abs(num(rp.y))) local = { x: num(rp.x) >= 0 ? 1 : -1, y: 0 };
  else local = { x: 0, y: num(rp.y) >= 0 ? 1 : -1 };
  if (!owner) return rotatePoint(local, 0);
  return rotatePoint(local, owner.rotation || 0);
}

function wirePoints(circuit, wire) {
  const start = portAbsolute(circuit, wire?.sourcePortId);
  const end = portAbsolute(circuit, wire?.targetPortId);
  if (!start || !end) return [];
  return [start, ...(Array.isArray(wire?.waypoints) ? wire.waypoints : []), end];
}

function isOrthogonal(points) {
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1]; const b = points[i];
    if (Math.abs(a.x - b.x) > EPS && Math.abs(a.y - b.y) > EPS) return false;
  }
  return true;
}

function pathLength(points) {
  let total = 0;
  for (let i = 1; i < points.length; i += 1) {
    total += Math.abs(points[i].x - points[i - 1].x) + Math.abs(points[i].y - points[i - 1].y);
  }
  return total;
}

/**
 * 把任意折线修成严格正交：遇到斜段就在两者之间补一个直角拐点，
 * 顺手去掉重合点与共线点。首尾点（端口坐标）永远保留。
 */
function orthogonalizePath(points, preferVerticalFirst = false) {
  const cleaned = [];
  (points || []).forEach((p) => {
    if (!p) return;
    const pt = { x: num(p.x), y: num(p.y) };
    const last = cleaned[cleaned.length - 1];
    if (last && samePoint(last, pt)) return;
    cleaned.push(pt);
  });
  const out = [];
  cleaned.forEach((cur) => {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.x - cur.x) > EPS && Math.abs(prev.y - cur.y) > EPS) {
      out.push(preferVerticalFirst ? { x: prev.x, y: cur.y } : { x: cur.x, y: prev.y });
    }
    out.push(cur);
  });
  const result = [];
  out.forEach((p, i) => {
    if (i > 0 && i < out.length - 1) {
      const a = result[result.length - 1];
      const b = out[i + 1];
      const sameX = Math.abs(a.x - p.x) <= EPS && Math.abs(p.x - b.x) <= EPS;
      const sameY = Math.abs(a.y - p.y) <= EPS && Math.abs(p.y - b.y) <= EPS;
      if (sameX || sameY) return;
    }
    result.push(p);
  });
  return result;
}

/**
 * 正交折线重算。manual 线保留用户折点，只在首尾与端口不共线时补拐点；
 * 非法折点不会被偷偷改掉，由 validateCircuit 高亮。
 */
function routeWire(circuit, wire, options = {}) {
  const start = portAbsolute(circuit, wire?.sourcePortId);
  const end = portAbsolute(circuit, wire?.targetPortId);
  if (!start || !end) return wire;
  const grid = circuit.gridSize || 20;
  const stub = clampInt(options.stub, 6, 120, Math.max(12, Math.round(grid / 2)));
  const snapToGrid = options.snapToGrid !== false;
  const so = portOutward(circuit, wire.sourcePortId);
  const to = portOutward(circuit, wire.targetPortId);
  const fix = (p) => (snapToGrid ? { x: snapValue(p.x, grid), y: snapValue(p.y, grid) } : p);
  // 端点桩只能沿端口朝外方向延伸：垂直于该方向的坐标必须与端口一致，
  // 否则端口不在网格上时会被吸附拉偏，产生斜线。
  const stubFrom = (origin, dir) => {
    const raw = { x: origin.x + dir.x * stub, y: origin.y + dir.y * stub };
    const snapped = fix(raw);
    if (Math.abs(dir.x) >= Math.abs(dir.y)) snapped.y = origin.y;
    else snapped.x = origin.x;
    return snapped;
  };
  const s1 = stubFrom(start, so);
  const t1 = stubFrom(end, to);

  const buildAuto = () => {
    if (Math.abs(s1.x - t1.x) < EPS || Math.abs(s1.y - t1.y) < EPS) return [s1, t1];
    const candidates = [{ x: t1.x, y: s1.y }, { x: s1.x, y: t1.y }];
    const scored = candidates.map((corner) => {
      const pts = [s1, corner, t1];
      const backtrack = (Math.abs(corner.x - s1.x) - (corner.x - s1.x) * so.x)
        + (Math.abs(corner.y - s1.y) - (corner.y - s1.y) * so.y)
        + (Math.abs(t1.x - corner.x) + (t1.x - corner.x) * to.x)
        + (Math.abs(t1.y - corner.y) + (t1.y - corner.y) * to.y);
      return { pts, score: pathLength(pts) + backtrack * 0.35 };
    });
    scored.sort((a, b) => a.score - b.score);
    return scored[0].pts;
  };

  let waypoints;
  if (wire.manual && Array.isArray(wire.waypoints) && wire.waypoints.length) {
    waypoints = wire.waypoints.map((p) => ({ ...p }));
    if (waypoints.length === 1) waypoints = [s1, t1];
    else {
      // 用户折点一律保留，只在首尾与端口对不齐时补一个直角拐点，
      // 这样手动布线的形状不会被"首尾桩点"覆盖掉。
      const fixed = orthogonalizePath([start, ...waypoints, end], false);
      waypoints = fixed.slice(1, -1);
    }
  } else {
    waypoints = buildAuto();
  }
  return { ...wire, waypoints };
}

function isValidConnection(circuit, sourcePortId, targetPortId, exceptWireId = null) {
  const ports = portMapOf(circuit);
  const source = ports.get(String(sourcePortId));
  const target = ports.get(String(targetPortId));
  if (!source || !target) return { ok: false, error: '端口不存在' };
  if (source.direction !== 'out') return { ok: false, error: '起点必须是输出端口（out）' };
  if (target.direction !== 'in') return { ok: false, error: '终点必须是输入端口（in）' };
  const owners = ownerMap(circuit);
  if (owners.get(String(sourcePortId)) === owners.get(String(targetPortId))) {
    return { ok: false, error: '不能把元件连接到自身' };
  }
  const duplicated = (circuit?.wires || []).some((w) => String(w.id) !== String(exceptWireId)
    && w.sourcePortId === String(sourcePortId) && w.targetPortId === String(targetPortId));
  if (duplicated) return { ok: false, error: '这两个端口之间已有连线' };
  const occupied = (circuit?.wires || []).some((w) => String(w.id) !== String(exceptWireId)
    && w.targetPortId === String(targetPortId));
  if (occupied) return { ok: false, error: '输入端口已被占用，请先删除原连线' };
  return { ok: true };
}

/** 校验整个电路：结构错误 + 非法端口连接 + 非正交的手工折线 */
function validateCircuit(circuit) {
  const errors = [];
  const illegalWireIds = [];
  if (!circuit || typeof circuit !== 'object') return { ok: false, errors: ['电路数据为空'], illegalWireIds };
  const ports = portMapOf(circuit);
  const owners = ownerMap(circuit);
  const seenIds = new Set();
  (circuit.components || []).forEach((c) => {
    if (seenIds.has(String(c.id))) errors.push(`元件 id 重复：${c.id}`);
    seenIds.add(String(c.id));
  });
  (circuit.wires || []).forEach((w) => {
    const check = isValidConnection(circuit, w.sourcePortId, w.targetPortId, w.id);
    if (!check.ok) {
      errors.push(`连线 ${w.id} 非法：${check.error}`);
      illegalWireIds.push(String(w.id));
    }
    const pts = wirePoints(circuit, w);
    if (pts.length && !isOrthogonal(pts)) {
      errors.push(`连线 ${w.id} 含斜线段，请选择直角折点`);
      illegalWireIds.push(String(w.id));
    }
    void owners;
  });
  // 元件某一侧有端口却没有连线：图上看得出「线断了」，但结构不算非法，
  // 单独报出来，避免像 2-19 的 L2 那样静默丢一半连接。
  // 负荷 / 电动机这类只有一端接线的元件本来就是「挂」在母线上，不算断线。
  const SINGLE_TERMINAL = new Set(['load', 'motor', 'ground']);
  const wiredPorts = new Set();
  (circuit.wires || []).forEach((w) => {
    wiredPorts.add(String(w.sourcePortId));
    wiredPorts.add(String(w.targetPortId));
  });
  const dangling = [];
  (circuit.components || []).forEach((c) => {
    if (['junction', 'bus', 'port'].includes(String(c.type))) return;
    if (SINGLE_TERMINAL.has(String(c.type))) return;
    (c.ports || []).forEach((pid) => {
      if (!wiredPorts.has(String(pid))) dangling.push({ componentId: String(c.id), label: c.label || c.id, portId: String(pid) });
    });
  });
  return { ok: errors.length === 0, errors, illegalWireIds: Array.from(new Set(illegalWireIds)), dangling };
}

/* ------------------------------ 编辑动作 ------------------------------ */

function withWiresRecomputed(circuit, movedIds, options = {}) {
  const moved = new Set(movedIds.map(String));
  const owners = ownerMap(circuit);
  const wires = (circuit.wires || []).map((wire) => {
    const sOwner = owners.get(String(wire.sourcePortId));
    const tOwner = owners.get(String(wire.targetPortId));
    if (!moved.has(sOwner) && !moved.has(tOwner)) return wire;
    return routeWire(circuit, wire, options);
  });
  return { ...circuit, wires };
}

function snapPosition(position, options, others = []) {
  const grid = options.circuit?.gridSize || 20;
  let x = num(position.x); let y = num(position.y);
  const align = options.align !== false;
  if (align && others.length) {
    const nearX = others.map((p) => p.x).filter((v) => Math.abs(v - x) <= 6).sort((a, b) => Math.abs(a - x) - Math.abs(b - x))[0];
    const nearY = others.map((p) => p.y).filter((v) => Math.abs(v - y) <= 6).sort((a, b) => Math.abs(a - y) - Math.abs(b - y))[0];
    if (nearX !== undefined) x = nearX;
    if (nearY !== undefined) y = nearY;
  }
  if (options.snapToGrid !== false) {
    x = snapValue(x, grid);
    y = snapValue(y, grid);
  }
  return { x, y };
}

/** 所有编辑都走这里；拒绝时返回原电路引用，保证「非法连接原状态不变」 */
function applyAction(circuit, action, options = {}) {
  if (!circuit || !action || typeof action.type !== 'string') {
    return { ok: false, error: '无效的编辑动作', circuit };
  }
  const opts = { ...options, circuit };
  const ids = (action.ids || action.id ? (Array.isArray(action.ids) ? action.ids : [action.id]) : []).map(String);

  switch (action.type) {
    case 'moveComponents': {
      const locked = (circuit.components || []).filter((c) => ids.includes(String(c.id)) && isLocked(c));
      if (locked.length) return { ok: false, error: `元件 ${locked.map((c) => c.label || c.id).join('、')} 已锁定，请先解锁`, circuit };
      const dx = num(action.dx); const dy = num(action.dy);
      const others = (circuit.components || []).filter((c) => !ids.includes(String(c.id)))
        .map((c) => ({ x: num(c.position?.x), y: num(c.position?.y) }));
      const components = (circuit.components || []).map((c) => {
        if (!ids.includes(String(c.id))) return c;
        const raw = { x: num(c.position?.x) + dx, y: num(c.position?.y) + dy };
        return { ...c, position: snapPosition(raw, opts, others), edited: true };
      });
      const next = withWiresRecomputed({ ...circuit, components }, ids, opts);
      return { ok: true, circuit: next, movedIds: ids };
    }
    case 'moveComponentsTo': {
      const positions = action.positions || {};
      const locked = (circuit.components || []).filter((c) => positions[String(c.id)] !== undefined && isLocked(c));
      if (locked.length) return { ok: false, error: `元件 ${locked.map((c) => c.label || c.id).join('、')} 已锁定，请先解锁`, circuit };
      const others = (circuit.components || []).filter((c) => positions[String(c.id)] === undefined)
        .map((c) => ({ x: num(c.position?.x), y: num(c.position?.y) }));
      const grid = circuit.gridSize || 20;
      const portThreshold = opts.portSnap === false ? 0 : Math.max(8, grid * 0.75);
      const ports = portMapOf(circuit);
      // 优先级：端口吸附 > 网格吸附 > 智能对齐。
      const fixedPorts = (circuit.ports || []).filter((p) => {
        const owner = ownerMap(circuit).get(String(p.id));
        return owner && positions[String(owner)] === undefined;
      });
      const components = (circuit.components || []).map((c) => {
        const target = positions[String(c.id)];
        if (!target) return c;
        let desired = point(target);
        let portSnapped = false;
        if (portThreshold) {
          let best = null;
          (c.ports || []).forEach((pid) => {
            const own = ports.get(String(pid));
            if (!own) return;
            const offset = rotatePoint(own.relativePos || { x: 0, y: 0 }, c.rotation || 0);
            fixedPorts.forEach((other) => {
              const expected = { x: desired.x + offset.x, y: desired.y + offset.y };
              // 目标端口的绝对坐标
              const ownerComp = (circuit.components || []).find((x) => (x.ports || []).some((q) => String(q) === String(other.id)));
              if (!ownerComp) return;
              const otherOffset = rotatePoint(other.relativePos || { x: 0, y: 0 }, ownerComp.rotation || 0);
              const targetPoint = { x: num(ownerComp.position?.x) + otherOffset.x, y: num(ownerComp.position?.y) + otherOffset.y };
              const dist = Math.hypot(expected.x - targetPoint.x, expected.y - targetPoint.y);
              if (dist <= portThreshold && (!best || dist < best.dist)) {
                best = { dist, position: { x: targetPoint.x - offset.x, y: targetPoint.y - offset.y } };
              }
            });
          });
          if (best) { desired = best.position; portSnapped = true; }
        }
        const position = portSnapped
          ? { x: Math.round(desired.x), y: Math.round(desired.y) }
          : snapPosition(desired, opts, others);
        return { ...c, position, edited: true };
      });
      const movedIds = Object.keys(positions).filter((id) => components.some((c) => String(c.id) === String(id)));
      return { ok: true, circuit: withWiresRecomputed({ ...circuit, components }, movedIds, opts), movedIds, portSnapped: true };
    }
    case 'rotateComponent': {
      const target = (circuit.components || []).find((c) => String(c.id) === String(action.id));
      if (!target) return { ok: false, error: '元件不存在', circuit };
      if (isLocked(target)) return { ok: false, error: '元件已锁定，请先解锁', circuit };
      const delta = clampInt(action.delta, -360, 360, 90);
      const rotation = (((num(target.rotation) + delta) % 360) + 360) % 360;
      if (rotation % 90 !== 0) return { ok: false, error: '只允许 90° 旋转', circuit };
      const components = (circuit.components || []).map((c) => String(c.id) === String(action.id)
        ? { ...c, rotation, edited: true } : c);
      return { ok: true, circuit: withWiresRecomputed({ ...circuit, components }, [action.id], opts) };
    }
    case 'deleteSelection': {
      const componentIds = new Set((action.componentIds || []).map(String));
      const wireIds = new Set((action.wireIds || []).map(String));
      const locked = [
        ...(circuit.components || []).filter((c) => componentIds.has(String(c.id)) && isLocked(c)),
        ...(circuit.wires || []).filter((w) => wireIds.has(String(w.id)) && isLocked(w)),
      ];
      if (locked.length) return { ok: false, error: `选中的 ${locked.length} 个对象已锁定，请先解锁`, circuit };
      const owners = ownerMap(circuit);
      const components = (circuit.components || []).filter((c) => !componentIds.has(String(c.id)));
      const keptPorts = new Set(components.flatMap((c) => c.ports.map(String)));
      const ports = (circuit.ports || []).filter((p) => keptPorts.has(String(p.id)));
      const wires = (circuit.wires || []).filter((w) => {
        if (wireIds.has(String(w.id))) return false;
        const a = owners.get(String(w.sourcePortId));
        const b = owners.get(String(w.targetPortId));
        return !componentIds.has(a) && !componentIds.has(b);
      });
      return { ok: true, circuit: { ...circuit, components, ports, wires }, deleted: { components: [...componentIds], wires: [...wireIds] } };
    }
    case 'duplicateSelection': {
      const sourceIds = new Set((action.ids || action.componentIds || []).map(String));
      const sources = (circuit.components || []).filter((c) => sourceIds.has(String(c.id)));
      if (!sources.length) return { ok: false, error: '没有可复制的元件', circuit };
      const used = new Set([
        ...(circuit.components || []).map((c) => String(c.id)),
        ...(circuit.ports || []).map((p) => String(p.id)),
        ...(circuit.wires || []).map((w) => String(w.id)),
      ]);
      const nextId = (base) => {
        let id = `${base}_copy`;
        let n = 2;
        while (used.has(id)) { id = `${base}_copy${n}`; n += 1; }
        used.add(id);
        return id;
      };
      const portMapNew = new Map();
      (circuit.ports || []).forEach((p) => {
        if (sources.some((c) => c.ports.some((pid) => String(pid) === String(p.id)))) {
          portMapNew.set(String(p.id), { ...p, id: nextId(String(p.id)) });
        }
      });
      const offset = num(action.offset, circuit.gridSize * 2);
      const copies = sources.map((c) => ({
        ...c,
        id: nextId(String(c.id)),
        label: c.label ? `${c.label} 副本` : c.label,
        position: { x: num(c.position?.x) + offset, y: num(c.position?.y) + offset },
        ports: c.ports.map((p) => portMapNew.get(String(p)).id),
        properties: { ...(c.properties || {}) },
        locked: false,
        edited: true,
      }));
      const owners = ownerMap(circuit);
      const copyIds = new Set(copies.map((c) => String(c.id)));
      const wires = (circuit.wires || []).filter((w) => copyIds.has(owners.get(String(w.sourcePortId)))
        && copyIds.has(owners.get(String(w.targetPortId))))
        .map((w) => ({
          ...w,
          id: nextId(String(w.id)),
          sourcePortId: portMapNew.get(String(w.sourcePortId)).id,
          targetPortId: portMapNew.get(String(w.targetPortId)).id,
          waypoints: (w.waypoints || []).map((p) => ({ x: num(p.x) + offset, y: num(p.y) + offset })),
          manual: Boolean(w.manual),
          locked: false,
        }));
      return {
        ok: true,
        circuit: {
          ...circuit,
          components: [...circuit.components, ...copies],
          ports: [...circuit.ports, ...portMapNew.values()],
          wires: [...circuit.wires, ...wires],
        },
        newIds: copies.map((c) => c.id),
      };
    }
    case 'setComponent': {
      const target = (circuit.components || []).find((c) => String(c.id) === String(action.id));
      if (!target) return { ok: false, error: '元件不存在', circuit };
      if (isLocked(target) && (action.label !== undefined || action.properties !== undefined)) {
        return { ok: false, error: '元件已锁定，请先解锁', circuit };
      }
      const components = (circuit.components || []).map((c) => String(c.id) === String(action.id) ? {
        ...c,
        label: action.label === undefined ? c.label : String(action.label),
        properties: action.properties === undefined ? c.properties : { ...(c.properties || {}), ...action.properties },
        edited: true,
      } : c);
      return { ok: true, circuit: { ...circuit, components } };
    }
    case 'moveWaypoint': {
      const wire = (circuit.wires || []).find((w) => String(w.id) === String(action.wireId));
      if (!wire) return { ok: false, error: '连线不存在', circuit };
      if (isLocked(wire)) return { ok: false, error: '连线已锁定，请先解锁', circuit };
      const index = clampInt(action.index, 0, 1000, -1);
      if (index < 0 || index >= (wire.waypoints || []).length) return { ok: false, error: '折点不存在', circuit };
      const grid = circuit.gridSize || 20;
      const raw = point(action.point);
      const nextPoint = opts.snapToGrid === false ? raw : { x: snapValue(raw.x, grid), y: snapValue(raw.y, grid) };
      const moved = wire.waypoints.map((p, i) => (i === index ? nextPoint : { ...p }));
      // 折点自由拖动会产生斜段：补上直角拐点，保证整条线始终正交
      const start = portAbsolute(circuit, wire.sourcePortId);
      const end = portAbsolute(circuit, wire.targetPortId);
      const fixed = orthogonalizePath([start, ...moved, end], false);
      const waypoints = fixed.slice(1, -1);
      const wires = (circuit.wires || []).map((w) => String(w.id) === String(wire.id)
        ? { ...w, waypoints, manual: true, edited: true } : w);
      return { ok: true, circuit: { ...circuit, wires } };
    }
    case 'addWaypoint': {
      const wire = (circuit.wires || []).find((w) => String(w.id) === String(action.wireId));
      if (!wire || isLocked(wire)) return { ok: false, error: '连线不存在或已锁定', circuit };
      const pts = (wire.waypoints || []).map((p) => ({ ...p }));
      const grid = circuit.gridSize || 20;
      const raw = point(action.point);
      const insert = opts.snapToGrid === false ? raw : { x: snapValue(raw.x, grid), y: snapValue(raw.y, grid) };
      // 插入点落在原线段上，因此天然正交；保留它（哪怕暂时共线），
      // 用户随后拖动这个折点再补直角拐点。
      pts.splice(clampInt(action.index, 0, pts.length, pts.length), 0, insert);
      const wires = (circuit.wires || []).map((w) => String(w.id) === String(wire.id)
        ? { ...w, waypoints: pts, manual: true, edited: true } : w);
      return { ok: true, circuit: { ...circuit, wires } };
    }
    case 'removeWaypoint': {
      const wire = (circuit.wires || []).find((w) => String(w.id) === String(action.wireId));
      if (!wire || isLocked(wire)) return { ok: false, error: '连线不存在或已锁定', circuit };
      const index = clampInt(action.index, 0, 1000, -1);
      if (index < 0 || index >= (wire.waypoints || []).length) return { ok: false, error: '折点不存在', circuit };
      const rest = wire.waypoints.filter((_p, i) => i !== index).map((p) => ({ ...p }));
      const start = portAbsolute(circuit, wire.sourcePortId);
      const end = portAbsolute(circuit, wire.targetPortId);
      const fixed = orthogonalizePath([start, ...rest, end], false);
      const waypoints = fixed.slice(1, -1);
      const wires = (circuit.wires || []).map((w) => String(w.id) === String(wire.id)
        ? { ...w, waypoints, manual: true, edited: true } : w);
      return { ok: true, circuit: { ...circuit, wires } };
    }
    case 'moveSegment': {
      const wire = (circuit.wires || []).find((w) => String(w.id) === String(action.wireId));
      if (!wire) return { ok: false, error: '连线不存在', circuit };
      if (isLocked(wire)) return { ok: false, error: '连线已锁定，请先解锁', circuit };
      const pts = wirePoints(circuit, wire);
      const index = clampInt(action.index, 0, Math.max(0, pts.length - 2), -1);
      // 首末两段是端口引出桩，方向和长度由端口决定，不允许整体平移
      if (index < 1 || index > pts.length - 3) {
        return { ok: false, error: '这段紧贴端口，不能整体平移：双击这条线加折点后再拖', circuit };
      }
      const a = pts[index];
      const b = pts[index + 1];
      const horizontal = Math.abs(a.y - b.y) <= EPS;
      const delta = horizontal ? num(action.delta?.y) : num(action.delta?.x);
      if (Math.abs(delta) < EPS) return { ok: true, circuit };
      const grid = circuit.gridSize || 20;
      const rawValue = horizontal ? a.y + delta : a.x + delta;
      const target = opts.snapToGrid === false ? rawValue : snapValue(rawValue, grid);
      const shifted = pts.map((p, i) => {
        if (i !== index && i !== index + 1) return { ...p };
        return horizontal ? { ...p, y: target } : { ...p, x: target };
      });
      const fixed = orthogonalizePath(shifted, horizontal);
      const waypoints = fixed.slice(1, -1);
      const wires = (circuit.wires || []).map((w) => String(w.id) === String(wire.id)
        ? { ...w, waypoints, manual: true, edited: true } : w);
      return { ok: true, circuit: { ...circuit, wires } };
    }
    case 'reconnectWire': {
      const wire = (circuit.wires || []).find((w) => String(w.id) === String(action.wireId));
      if (!wire) return { ok: false, error: '连线不存在', circuit };
      if (isLocked(wire)) return { ok: false, error: '连线已锁定，请先解锁', circuit };
      const sourcePortId = String(action.sourcePortId ?? wire.sourcePortId);
      const targetPortId = String(action.targetPortId ?? wire.targetPortId);
      const check = isValidConnection(circuit, sourcePortId, targetPortId, wire.id);
      if (!check.ok) return { ok: false, error: check.error, circuit };
      const patched = { ...wire, sourcePortId, targetPortId, edited: true };
      const rerouted = routeWire(circuit, patched, opts);
      return { ok: true, circuit: { ...circuit, wires: (circuit.wires || []).map((w) => String(w.id) === wire.id ? rerouted : w) } };
    }
    case 'setWireManual': {
      const wire = (circuit.wires || []).find((w) => String(w.id) === String(action.wireId));
      if (!wire) return { ok: false, error: '连线不存在', circuit };
      // 关掉手动折点 = 恢复自动布线，立刻重算一次
      if (action.manual === false) {
        const rerouted = routeWire(circuit, { ...wire, manual: false, waypoints: [] }, opts);
        const wires = (circuit.wires || []).map((w) => (String(w.id) === String(wire.id)
          ? { ...rerouted, manual: false, edited: true } : w));
        return { ok: true, circuit: { ...circuit, wires } };
      }
      const wires = (circuit.wires || []).map((w) => String(w.id) === String(wire.id)
        ? { ...w, manual: true, edited: true } : w);
      return { ok: true, circuit: { ...circuit, wires } };
    }
    case 'setLocked': {
      const kind = action.kind === 'wire' ? 'wires' : 'components';
      const list = (circuit[kind] || []).map((item) => {
        if (!ids.includes(String(item.id))) return item;
        return { ...item, locked: Boolean(action.locked) };
      });
      return { ok: true, circuit: { ...circuit, [kind]: list } };
    }
    case 'setGridSize': {
      const gridSize = clampInt(action.gridSize, 5, 100, circuit.gridSize || 20);
      return { ok: true, circuit: { ...circuit, gridSize } };
    }
    default:
      return { ok: false, error: `未知编辑动作：${action.type}`, circuit };
  }
}

/* ------------------------------ 撤销重做 ------------------------------ */

function createHistory(circuit) {
  return { past: [], present: circuit, future: [] };
}
function commitHistory(history, circuit) {
  if (!history || circuit === history.present) return history;
  return { past: [...(history.past || []), history.present].slice(-100), present: circuit, future: [] };
}
function undoHistory(history) {
  if (!history?.past?.length) return history;
  return {
    past: history.past.slice(0, -1),
    present: history.past[history.past.length - 1],
    future: [history.present, ...(history.future || [])].slice(0, 100),
  };
}
function redoHistory(history) {
  if (!history?.future?.length) return history;
  return {
    past: [...(history.past || []), history.present].slice(-100),
    present: history.future[0],
    future: history.future.slice(1),
  };
}

/* ------------------------------ 差异补丁与再生成合并 ------------------------------ */

const shallowPick = (item, fields) => {
  const out = {};
  fields.forEach((f) => { if (item && Object.prototype.hasOwnProperty.call(item, f)) out[f] = item[f]; });
  return out;
};

function diffCircuit(before, after) {
  const patch = {
    version: VERSION,
    gridSize: after?.gridSize,
    components: { added: {}, changed: {}, deleted: [] },
    ports: { added: {}, changed: {}, deleted: [] },
    wires: { added: {}, changed: {}, deleted: [] },
  };
  const collect = (kind, fields) => {
    const a = new Map((before?.[kind] || []).map((x) => [String(x.id), x]));
    const b = new Map((after?.[kind] || []).map((x) => [String(x.id), x]));
    b.forEach((value, id) => {
      if (!a.has(id)) patch[kind].added[id] = value;
      else {
        const changed = shallowPick(value, fields);
        const prev = shallowPick(a.get(id), fields);
        if (JSON.stringify(changed) !== JSON.stringify(prev)) patch[kind].changed[id] = changed;
      }
    });
    a.forEach((_value, id) => { if (!b.has(id)) patch[kind].deleted.push(id); });
  };
  collect('components', ['type', 'label', 'position', 'rotation', 'ports', 'properties', 'locked']);
  collect('ports', ['direction', 'index', 'relativePos']);
  collect('wires', ['sourcePortId', 'targetPortId', 'waypoints', 'manual', 'locked']);
  return patch;
}

/**
 * AI 再生成时按稳定 id 合并用户补丁。
 * - 用户移动 / 属性修改 / 手动折点 / 锁定：全部保留；
 * - 用户删除而 AI 又生成了同 id：记为冲突，不静默恢复；
 * - AI 新生成的 id 正常加入。
 */
function mergeRegeneration({ aiCircuit, patch, previousCircuit } = {}) {
  if (!aiCircuit) return { ok: false, error: '缺少 AI 再生成结果', conflicts: [] };
  const conflicts = [];
  const base = normalizeCircuit(aiCircuit).circuit;
  const previous = previousCircuit || null;
  const userPatch = patch || (previous ? diffCircuit(base, previous) : null);

  // 锁定对象即使这次没产生补丁，也按上一版用户的几何/参数保留。
  if (previous) {
    (previous.components || []).forEach((c) => {
      if (isLocked(c) && base.components.some((x) => String(x.id) === String(c.id))) {
        userPatch.components.changed[String(c.id)] = {
          ...(userPatch.components.changed[String(c.id)] || {}),
          position: c.position, rotation: c.rotation, label: c.label, properties: c.properties, locked: true,
        };
      }
    });
    (previous.wires || []).forEach((w) => {
      if (isLocked(w) && base.wires.some((x) => String(x.id) === String(w.id))) {
        userPatch.wires.changed[String(w.id)] = {
          ...(userPatch.wires.changed[String(w.id)] || {}),
          waypoints: w.waypoints, manual: w.manual, locked: true,
        };
      }
    });
  }

  const applyKind = (kind) => {
    const deleted = userPatch?.[kind]?.deleted || [];
    const deletedComponents = new Set((userPatch?.components?.deleted || []).map(String));
    deleted.forEach((id) => {
      const idx = base[kind].findIndex((x) => String(x.id) === String(id));
      if (idx < 0) return;
      // 用户显式删除过的元件，若 AI 又生成同 id，必须提示，绝不静默恢复。
      const explicitConflict = kind === 'components'
        || (kind === 'wires' && !(userPatch?.wires?.added || {})[String(id)]);
      if (explicitConflict) {
        conflicts.push({
          id: String(id), kind,
          reason: kind === 'components' ? '用户删除了此元件，但 AI 再次生成' : '用户删除了此连线，但 AI 再次生成',
          choices: ['keep-deleted', 'accept-ai'],
        });
      } else if (!deletedComponents.has(String(id))) {
        base[kind].splice(idx, 1);
      }
    });
    Object.entries(userPatch?.[kind]?.changed || {}).forEach(([id, fields]) => {
      const target = base[kind].find((x) => String(x.id) === String(id));
      if (target) Object.assign(target, fields);
    });
    Object.entries(userPatch?.[kind]?.added || {}).forEach(([id, value]) => {
      if (!base[kind].some((x) => String(x.id) === String(id))) base[kind].push({ ...value });
    });
  };
  applyKind('ports');
  applyKind('components');
  applyKind('wires');

  // 被用户删除的元件会连带删掉端口与连线；清理悬空引用。
  const portIds = new Set(base.ports.map((p) => String(p.id)));
  base.components.forEach((c) => { c.ports = (c.ports || []).filter((p) => portIds.has(String(p))); });
  base.wires = base.wires.filter((w) => portIds.has(String(w.sourcePortId)) && portIds.has(String(w.targetPortId)));
  if (userPatch?.gridSize !== undefined) base.gridSize = userPatch.gridSize;

  return { ok: true, circuit: base, conflicts, applied: userPatch };
}

/* ------------------------------ 导入导出 ------------------------------ */

function serializeCircuit(circuit) {
  return JSON.stringify(normalizeCircuit(circuit).circuit, null, 2);
}
function deserializeCircuit(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: '文件内容为空' };
  try {
    const parsed = JSON.parse(text);
    const normalized = normalizeCircuit(parsed);
    const validation = validateCircuit(normalized.circuit);
    // 非法折点不破坏数据：原样导入并标记，由画布高亮提示用户自行修正。
    return {
      ok: true,
      circuit: normalized.circuit,
      warnings: [
        ...normalized.warnings,
        ...validation.errors.map((e) => `导入检查：${e}`),
      ],
      illegalWireIds: validation.illegalWireIds,
    };
  } catch (error) {
    return { ok: false, error: `JSON 解析失败：${error?.message || error}` };
  }
}

/* ------------------------------ 与现有 powerSystem IR 的适配 ------------------------------ */

/**
 * 老 IR（nodes + elements）→ 权威电路。用于兼容旧缓存与尚未升级的识别结果。
 */
function circuitFromPowerIr(ir) {
  const gridSize = clampInt(ir?.gridSize, 5, 100, 20);
  const circuit = createEmptyCircuit(gridSize);
  const rawNodes = Array.isArray(ir?.nodes) ? ir.nodes : [];
  const rawElements = Array.isArray(ir?.elements) ? ir.elements : [];
  const str = (v) => String(v ?? '');
  const nodeIds = new Set(rawNodes.map((n) => str(n.id)));
  const elemById = new Map(rawElements.map((e) => [str(e.id), e]));

  // 一个母线 / 节点可能挂多根支路，必须为每根支路单独建端口，
  // 否则「一个 in 端口只能接一根线」会把第 2 根之后的线判为非法。
  const portOfNode = new Map(); // `${nodeId}|${side}|${elementId}` -> portId
  const makeNodePorts = (raw) => {
    const id = str(raw.id);
    const nx = num(raw.x); const ny = num(raw.y);
    const ports = [];
    let outIndex = 0; let inIndex = 0;
    rawElements.forEach((e) => {
      const eid = str(e.id);
      const ex = num(e.x); const ey = num(e.y);
      const vertical = e.orientation === 'vertical' || (Math.abs(ex - nx) < Math.abs(ey - ny));
      const dx = ex - nx; const dy = ey - ny;
      const len = Math.hypot(dx, dy) || 1;
      const place = (side) => ({
        x: Math.round((dx / len) * (vertical ? 12 : 14)),
        y: Math.round((dy / len) * (vertical ? 14 : 12)),
      });
      if (str(e.from) === id) {
        const pid = `${id}:out:${eid}`;
        ports.push({ id: pid, direction: 'out', index: outIndex++, relativePos: place('out') });
        portOfNode.set(`${id}|out|${eid}`, pid);
      }
      if (str(e.to) === id) {
        const pid = `${id}:in:${eid}`;
        ports.push({ id: pid, direction: 'in', index: inIndex++, relativePos: place('in') });
        portOfNode.set(`${id}|in|${eid}`, pid);
      }
    });
    // 没有任何支路的孤立节点也要有一个端口，便于画布显示
    if (!ports.length) {
      ports.push({ id: `${id}:out:free`, direction: 'out', index: 0, relativePos: { x: 12, y: 0 } });
      ports.push({ id: `${id}:in:free`, direction: 'in', index: 0, relativePos: { x: -12, y: 0 } });
    }
    circuit.components.push({
      id,
      type: raw.type === 'bus' ? 'bus' : (raw.port ? 'port' : 'junction'),
      label: String(raw.label || ''),
      position: { x: nx, y: ny },
      // 节点 / 母线永远横放：竖着的母线在原理图里没有意义，模型偶尔会给出 rotation=90
      rotation: 0,
      ports: ports.map((p) => p.id),
      properties: { ...(raw.params || {}), ...(raw.voltageKV !== undefined ? { voltageKV: raw.voltageKV } : {}) },
      locked: Boolean(raw.locked),
    });
    circuit.ports.push(...ports);
  };
  rawNodes.forEach(makeNodePorts);

  rawElements.forEach((raw) => {
    const id = str(raw.id);
    if (circuit.components.some((c) => c.id === id)) return;
    const vertical = raw.orientation === 'vertical';
    const rotation = clampInt(raw.rotation, 0, 359, vertical ? 90 : 0);
    // 符号按 1.5 倍绘制（132×60），端点从 ±44 放大到 ±66。
    // relativePos 必须是「未旋转」的局部坐标，由 portAbsolute 统一按 rotation 旋转。
    const half = 66;
    const inRp = { x: -half, y: 0 };
    const outRp = { x: half, y: 0 };
    const inPort = { id: `${id}:in`, direction: 'in', index: 0, relativePos: inRp };
    const outPort = { id: `${id}:out`, direction: 'out', index: 0, relativePos: outRp };
    circuit.components.push({
      id,
      type: String(raw.type || 'element'),
      label: String(raw.label || ''),
      position: { x: num(raw.x), y: num(raw.y) },
      rotation,
      ports: [inPort.id, outPort.id],
      properties: { ...(raw.params || {}) },
      locked: Boolean(raw.locked),
    });
    circuit.ports.push(inPort, outPort);
  });

  rawElements.forEach((raw) => {
    const id = str(raw.id);
    const from = str(raw.from);
    const to = str(raw.to);
    if (nodeIds.has(from)) {
      const sourcePortId = portOfNode.get(`${from}|out|${id}`);
      if (sourcePortId) circuit.wires.push(routeWire(circuit, {
        id: `w:${id}:from`, sourcePortId, targetPortId: `${id}:in`,
        waypoints: [], manual: false, locked: false,
      }));
    }
    if (nodeIds.has(to)) {
      const targetPortId = portOfNode.get(`${to}|in|${id}`);
      if (targetPortId) circuit.wires.push(routeWire(circuit, {
        id: `w:${id}:to`, sourcePortId: `${id}:out`, targetPortId,
        waypoints: [], manual: false, locked: false,
      }));
    }
  });
  return normalizeCircuit(circuit).circuit;
}

/** 权威电路 → 老 IR（只用于下游计算与表格展示，不回写 AI 原始结果） */
function powerIrFromCircuit(circuit, baseIr = {}) {
  const nodeTypes = new Set(['junction', 'bus', 'port']);
  const owners = ownerMap(circuit);
  const incoming = new Map();
  const outgoing = new Map();
  (circuit.wires || []).forEach((w) => {
    incoming.set(String(w.targetPortId), owners.get(String(w.sourcePortId)));
    outgoing.set(String(w.sourcePortId), owners.get(String(w.targetPortId)));
  });
  const inPortOf = (c) => (c.ports || []).find((p) => portMapOf(circuit).get(String(p))?.direction === 'in');
  const outPortOf = (c) => (c.ports || []).find((p) => portMapOf(circuit).get(String(p))?.direction === 'out');
  // 投影时若某侧连线缺失，沿用上一版 IR 的端点，
  // 避免一次编辑把 element.to 写成空串、下游等量变换整条支路丢失。
  const prevElements = new Map((baseIr?.elements || []).map((e) => [String(e.id), e]));
  const keep = (value, fallback) => {
    const v = value || fallback || '';
    return v ? String(v) : '';
  };

  const nodes = [];
  const elements = [];
  (circuit.components || []).forEach((c) => {
    const base = {
      id: c.id,
      label: c.label,
      type: nodeTypes.has(c.type) ? c.type : c.type,
      x: num(c.position?.x),
      y: num(c.position?.y),
      rotation: c.rotation || 0,
      orientation: (c.rotation || 0) % 180 === 90 ? 'vertical' : 'horizontal',
      locked: Boolean(c.locked),
      confidence: c.confidence,
      candidates: c.candidates,
      labelX: num(c.position?.x) - 24,
      labelY: num(c.position?.y) - 20,
    };
    if (nodeTypes.has(c.type)) {
      nodes.push({ ...base, port: c.type === 'port', params: c.properties || {} });
    } else {
      const prev = prevElements.get(String(c.id));
      elements.push({
        ...base,
        from: keep(incoming.get(String(inPortOf(c))), prev?.from),
        to: keep(outgoing.get(String(outPortOf(c))), prev?.to),
        params: c.properties || {},
      });
    }
  });
  return { ...baseIr, nodes, elements, circuit };
}

const modelApi = {
  VERSION,
  createEmptyCircuit,
  normalizeCircuit,
  portAbsolute,
  portOutward,
  portMapOf,
  componentMap,
  ownerMap,
  wirePoints,
  isOrthogonal,
  orthogonalizePath,
  routeWire,
  isValidConnection,
  validateCircuit,
  applyAction,
  createHistory,
  commitHistory,
  undoHistory,
  redoHistory,
  diffCircuit,
  mergeRegeneration,
  serializeCircuit,
  deserializeCircuit,
  circuitFromPowerIr,
  powerIrFromCircuit,
};

// 同时兼容主进程 / 测试的 require 与渲染端 Vite 的 ESM 引入（同 layout.cjs）。
if (typeof module !== "undefined" && module.exports) {
  module.exports = modelApi;
}
if (typeof globalThis !== "undefined") {
  globalThis.__STUDYSTUDIO_CIRCUIT_MODEL__ = modelApi;
}

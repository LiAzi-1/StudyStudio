/**
 * 电力系统原理图的确定性排版（EDA 风格）。
 * - 左 → 右分层，电源在最左，负荷在最右；
 * - 同一元件按两端节点的相对方向决定横放 / 竖放；
 * - 坐标吸附到网格，走线走正交折线，避免斜线与半像素；
 * - 标注坐标独立，便于虚线牵引与拖动。
 */

export const GRID = 20;

const num = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const key = (value) => String(value ?? '');
const snap = (v) => Math.round(num(v) / GRID) * GRID;

export function layoutPowerIr(ir) {
  const nodes = (Array.isArray(ir?.nodes) ? ir.nodes : []).map((n) => ({ ...n }));
  const elements = (Array.isArray(ir?.elements) ? ir.elements : []).map((e) => ({ ...e }));
  if (!nodes.length) return { ...(ir || {}), nodes, elements };

  const nodeMap = new Map(nodes.map((n) => [key(n.id), n]));
  const targets = new Set(elements.map((e) => key(e.to)));
  const sources = nodes.filter((n) => !targets.has(key(n.id)));
  const seeds = sources.length ? sources : [nodes[0]];

  // 广度优先分层：环网节点按第一次到达的层级放置，避免无限循环。
  const levels = new Map();
  const queue = [];
  seeds.forEach((n) => {
    const id = key(n.id);
    if (!levels.has(id)) { levels.set(id, 0); queue.push(id); }
  });
  while (queue.length) {
    const id = queue.shift();
    const next = (levels.get(id) || 0) + 1;
    elements.forEach((e) => {
      if (key(e.from) !== id) return;
      const to = key(e.to);
      if (!nodeMap.has(to) || levels.has(to)) return;
      levels.set(to, next);
      queue.push(to);
    });
  }
  nodes.forEach((n) => {
    const id = key(n.id);
    if (!levels.has(id)) levels.set(id, 0);
  });

  const groups = new Map();
  nodes.forEach((n) => {
    const level = levels.get(key(n.id));
    if (!groups.has(level)) groups.set(level, []);
    groups.get(level).push(n);
  });

  const CENTER_Y = 260;
  const COL = 220;
  const ROW = 140;
  groups.forEach((group, level) => {
    group.sort((a, b) => num(a.y) - num(b.y) || key(a.id).localeCompare(key(b.id)));
    group.forEach((n, index) => {
      n.x = snap(100 + level * COL);
      n.y = snap(CENTER_Y + (index - (group.length - 1) / 2) * ROW);
      n.labelX = snap(n.x + 14);
      n.labelY = snap(n.y - 22);
    });
  });

  elements.forEach((e) => {
    const a = nodeMap.get(key(e.from));
    const b = nodeMap.get(key(e.to));
    if (!a || !b) return;
    const dx = num(b.x) - num(a.x);
    const dy = num(b.y) - num(a.y);
    // 端点上下对齐（且横向距离很小）时竖放元件，让导线保持正交。
    const vertical = Math.abs(dx) < Math.abs(dy) && Math.abs(dx) < GRID * 1.5;
    e.orientation = vertical ? 'vertical' : 'horizontal';
    e.rotation = vertical ? 90 : 0;
    if (vertical) {
      e.x = snap(a.x);
      e.y = snap((num(a.y) + num(b.y)) / 2);
      e.labelX = snap(e.x + 16);
      e.labelY = snap(e.y - 30);
    } else {
      e.x = snap((num(a.x) + num(b.x)) / 2);
      e.y = snap((num(a.y) + num(b.y)) / 2);
      e.labelX = snap(e.x - 28);
      e.labelY = snap(e.y - 32);
    }
  });

  return { ...(ir || {}), nodes, elements, autoLayout: true };
}

/**
 * 整理摆位：保留题图里认对的节点布局，只把元件重新骑到两端节点连线中点。
 * 与 layoutPowerIr 的区别：这里不做全局分层重排——三角形、环网这些拓扑
 * 在原题图里本来就是对的，重排反而会把它拆散。
 */
export function tidyPowerIr(ir) {
  const nodes = (Array.isArray(ir?.nodes) ? ir.nodes : []).map((n) => ({ ...n }));
  const elements = (Array.isArray(ir?.elements) ? ir.elements : []).map((e) => ({ ...e }));
  const nodeMap = new Map(nodes.map((n) => [key(n.id), n]));
  if (!new Set(nodes.map((n) => `${n.x},${n.y}`)).size) return layoutPowerIr(ir);

  nodes.forEach((n) => {
    n.x = snap(n.x);
    n.y = snap(n.y);
    n.labelX = snap(n.x - 24);
    n.labelY = snap(n.y - 20);
  });
  elements.forEach((e) => {
    const a = nodeMap.get(key(e.from));
    const b = nodeMap.get(key(e.to));
    if (!a || !b) return;
    const dx = num(b.x) - num(a.x);
    const dy = num(b.y) - num(a.y);
    const vertical = Math.abs(dy) > Math.abs(dx);
    e.x = snap((num(a.x) + num(b.x)) / 2);
    e.y = snap((num(a.y) + num(b.y)) / 2);
    e.rotation = vertical ? 90 : 0;
    e.orientation = vertical ? 'vertical' : 'horizontal';
    e.labelX = snap(vertical ? e.x + 16 : e.x - 26);
    e.labelY = snap(vertical ? e.y - 26 : e.y - 30);
  });
  return { ...(ir || {}), nodes, elements, tidyLayout: true };
}

/** 两点之间的正交折线（水平 → 垂直 → 水平），对齐到网格中线 */
export function elbowPath(a, b) {
  const x1 = num(a?.x); const y1 = num(a?.y);
  const x2 = num(b?.x); const y2 = num(b?.y);
  if (Math.abs(x1 - x2) < 1) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const mx = (x1 + x2) / 2;
  return `M ${x1} ${y1} H ${mx} V ${y2} H ${x2}`;
}

export function elementRotation(element) {
  if (element?.rotation !== undefined && Number.isFinite(Number(element.rotation))) return Number(element.rotation);
  return element?.orientation === 'vertical' ? 90 : 0;
}

/** 元件两个端点的绝对坐标；端点随旋转角转动，画布与缩略图共用同一套几何 */
export function elementTerminals(element) {
  const cx = num(element?.x);
  const cy = num(element?.y);
  const rad = elementRotation(element) * Math.PI / 180;
  const dx = 44 * Math.cos(rad);
  const dy = 44 * Math.sin(rad);
  return {
    left: { x: cx - dx, y: cy - dy },
    right: { x: cx + dx, y: cy + dy },
    top: { x: cx - dx, y: cy - dy },
    bottom: { x: cx + dx, y: cy + dy },
    center: { x: cx, y: cy },
  };
}

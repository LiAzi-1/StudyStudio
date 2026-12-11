export function makeScale({ domain, range, type = 'linear' }) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  const forward = type === 'log' ? (value) => Math.log10(Math.max(Number(value) || 1e-12, 1e-12)) : (value) => Number(value);
  const a = forward(d0);
  const b = forward(d1);
  const span = Math.abs(b - a) < 1e-12 ? 1 : b - a;
  return (value) => {
    const t = (forward(value) - a) / span;
    return r0 + t * (r1 - r0);
  };
}

function niceStep(span, count) {
  if (!Number.isFinite(span) || span <= 0) return 1;
  const rough = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(rough));
  const ratio = rough / power;
  const factor = ratio <= 1 ? 1 : ratio <= 2 ? 2 : ratio <= 5 ? 5 : 10;
  return factor * power;
}

export function ticksFor({ domain, count = 5, type = 'linear' }) {
  const [d0, d1] = domain;
  if (!Number.isFinite(d0) || !Number.isFinite(d1)) return [];
  if (type === 'log') {
    const start = Math.floor(Math.log10(Math.max(d0, 1e-12)));
    const end = Math.ceil(Math.log10(Math.max(d1, 1e-12)));
    const out = [];
    for (let exponent = start; exponent <= end; exponent += 1) {
      const value = 10 ** exponent;
      if (value < d0 / 1.5 || value > d1 * 1.5) continue;
      out.push({ value, label: value >= 1 ? String(value) : value.toPrecision(1) });
    }
    return out;
  }
  const step = niceStep(Math.abs(d1 - d0), count);
  const start = Math.ceil(d0 / step) * step;
  const out = [];
  for (let value = start; value <= d1 + step * 0.5; value += step) {
    const clean = Math.abs(value) < step * 1e-6 ? 0 : Number(value.toPrecision(6));
    out.push({ value: clean, label: String(clean) });
  }
  return out;
}

export function padBounds({ min, max, padding = 0.1, symmetric = false, minimumSpan = 1 }) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: -1, max: 1 };
  if (symmetric) {
    const span = Math.max(Math.abs(min), Math.abs(max), minimumSpan / 2) * (1 + padding);
    return { min: -span, max: span };
  }
  if (Math.abs(max - min) < minimumSpan) {
    const center = (min + max) / 2;
    return { min: center - minimumSpan / 2, max: center + minimumSpan / 2 };
  }
  const span = max - min;
  return { min: min - span * padding, max: max + span * padding };
}

export function extentOf(points, keys) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  (points || []).forEach((point) => {
    if (!point) return;
    const x = Number(point[keys.x]);
    const y = Number(point[keys.y]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  });
  if (!Number.isFinite(minX)) return { minX: -1, maxX: 1, minY: -1, maxY: 1 };
  return { minX, maxX, minY, maxY };
}

/** 等比例坐标：保证圆不会被拉成椭圆（奈奎斯特 / 根轨迹 / 零极点）。 */
export function makeEqualScales({ xDomain, yDomain, box }) {
  const xSpan = Math.abs(xDomain.max - xDomain.min) || 1;
  const ySpan = Math.abs(yDomain.max - yDomain.min) || 1;
  const scale = Math.min(box.width / xSpan, box.height / ySpan);
  const cx = (box.left + box.left + box.width) / 2;
  const cy = (box.top + box.top + box.height) / 2;
  const xMid = (xDomain.min + xDomain.max) / 2;
  const yMid = (yDomain.min + yDomain.max) / 2;
  return {
    x: (value) => cx + (value - xMid) * scale,
    y: (value) => cy - (value - yMid) * scale,
  };
}
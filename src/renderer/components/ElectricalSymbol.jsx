import React from 'react';
import { elbowPath, elementTerminals, elementRotation } from '../utils/powerLayout.js';
import { EDA_COLOR } from '../utils/powerTheme.js';

/**
 * 电力系统元件符号：纯 SVG。
 * 视觉规范对齐嘉立创 EDA / Simulink：
 *   - 统一线宽、引脚两端带实心端点；
 *   - 元件图形居中，标注与图形分离（由画布的独立标注节点负责）；
 *   - 水平符号固定 88×40，端点 (0,20)/(88,20)；竖向旋转 90° 后端点 (20,0)/(20,88)。
 * 这里只负责"长什么样"，不参与任何计算。
 */
export const SYMBOL_W = 88;
export const SYMBOL_H = 40;
export const TERMINAL_Y = 20;

const { wire: WIRE, symbol: INK, bus: BUS, accent: ACCENT, label: MUTED, warn: WARN, surface: SURFACE } = EDA_COLOR;
const LW = 1.7;

function Terminals() {
  return (
    <g fill={INK}>
      <circle cx="0" cy="20" r="2.1" />
      <circle cx="88" cy="20" r="2.1" />
    </g>
  );
}

/* ------------------------------------------------ 等值电路专用图元 */
const numOr = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

/** 该元件是否已经做过等量变换（参数里带 transformed 标记） */
export const isEquivalent = (params) => Boolean(params && params.transformed);

/** 对地导纳总量：精确模型里 Y_T / Y_L 不为 0，近似模型忽略为 0 */
export const shuntMagnitude = (params) => {
  const p = params || {};
  return Math.abs(numOr(p.Gpu)) + Math.abs(numOr(p.Bpu))
    + Math.abs(numOr(p.Ypu?.re)) + Math.abs(numOr(p.Ypu?.im))
    // 潮流计算走有名值：G/B（变压器励磁）与 Yohm（线路电纳）
    + Math.abs(numOr(p.G)) + Math.abs(numOr(p.B))
    + Math.abs(numOr(p.Yohm?.re)) + Math.abs(numOr(p.Yohm?.im));
};

/** 阻抗框：教材图 2-19(b) / 2-20 里 Z_T、Z_L 的画法 */
function ImpedanceBox({ x, width, label, counterRotate = 0 }) {
  const cx = x + width / 2;
  return (
    <g>
      <rect x={x} y={12} width={width} height={16} rx={2} fill={SURFACE} stroke={INK} strokeWidth={LW} />
      {/* 竖放元件整组被旋转 90°，框里的字要反向转回来才不是躺着的 */}
      <text
        x={cx} y={24.6} textAnchor="middle" fontSize="9" fontWeight="600" fill={INK}
        transform={counterRotate ? `rotate(${-counterRotate} ${cx} 20)` : undefined}
      >{label}</text>
    </g>
  );
}

/** 接地符号：对地导纳支路末端 */
function Ground({ x }) {
  return (
    <g stroke={INK} strokeWidth="1.3" fill="none" strokeLinecap="round">
      <path d={`M ${x} 20 V 30`} />
      <path d={`M ${x - 7} 30 H ${x + 7}`} />
      <path d={`M ${x - 4.5} 33.5 H ${x + 4.5}`} />
      <path d={`M ${x - 2} 37 H ${x + 2}`} />
    </g>
  );
}

/**
 * 等值电路图元（教材第 2.6 节配图的画法）：
 *   发电机 → 电压源 Ė + 串联电抗 jX″d，不再画 G 圆圈；
 *   变压器 → 串联阻抗 Z_T，精确模型再加对地 Y_T（Π 形）；
 *   线路   → 串联阻抗 Z_L，有电纳时两端各挂 Y/2。
 * 返回 null 表示该类型不需要替换，继续用原图符号。
 */
function EquivalentShape({ type, params, counterRotate = 0 }) {
  const shunt = shuntMagnitude(params) > 1e-9;
  if (type === 'generator') {
    return (
      <g>
        <path d="M 0 20 H 6" stroke={WIRE} strokeWidth={LW} fill="none" />
        <circle cx="16" cy="20" r="10" fill={SURFACE} stroke={INK} strokeWidth={LW} />
        {/* 电压源箭头，教材里 Ė 的画法 */}
        <path d="M 16 25 V 15 M 12.6 18.4 L 16 14.4 L 19.4 18.4" fill="none" stroke={INK} strokeWidth="1.3" strokeLinejoin="round" />
        <path d="M 26 20 H 34" stroke={WIRE} strokeWidth={LW} fill="none" />
        <ImpedanceBox x={34} width={36} label="jX" counterRotate={counterRotate} />
        <path d="M 70 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
        <Terminals />
      </g>
    );
  }
  if (type === 'transformer2' || type === 'autotransformer') {
    return (
      <g>
        <path d="M 0 20 H 26" stroke={WIRE} strokeWidth={LW} fill="none" />
        <ImpedanceBox x={26} width={36} label="Z_T" counterRotate={counterRotate} />
        <path d="M 62 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
        {shunt ? <Ground x={18} /> : null}
        <Terminals />
      </g>
    );
  }
  if (type === 'transformer3') {
    return (
      <g>
        <path d="M 0 20 H 26" stroke={WIRE} strokeWidth={LW} fill="none" />
        <ImpedanceBox x={26} width={36} label="Z" counterRotate={counterRotate} />
        <path d="M 62 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
        {shunt ? <Ground x={18} /> : null}
        <Terminals />
      </g>
    );
  }
  if (type === 'line') {
    return (
      <g>
        <path d="M 0 20 H 24" stroke={WIRE} strokeWidth={LW} fill="none" />
        <ImpedanceBox x={24} width={40} label="Z_L" counterRotate={counterRotate} />
        <path d="M 64 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
        {shunt ? <><Ground x={10} /><Ground x={78} /></> : null}
        <Terminals />
      </g>
    );
  }
  return null;
}

function SymbolShape({ type, params, counterRotate = 0 }) {
  if (isEquivalent(params)) {
    const equivalent = EquivalentShape({ type, params, counterRotate });
    if (equivalent) return equivalent;
  }
  switch (type) {
    case 'generator':
      return (
        <g>
          <path d="M 0 20 H 30 M 58 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <circle cx="44" cy="20" r="14" fill={SURFACE} stroke={INK} strokeWidth={LW} />
          <path d="M 35 20 q 4.5 -7 9 0 t 9 0" fill="none" stroke={INK} strokeWidth="1.5" />
          <Terminals />
        </g>
      );
    case 'transformer2':
      return (
        <g>
          <path d="M 0 20 H 23 M 65 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <circle cx="35" cy="20" r="11.5" fill={SURFACE} stroke={INK} strokeWidth={LW} />
          <circle cx="53" cy="20" r="11.5" fill={SURFACE} stroke={INK} strokeWidth={LW} />
          <path d="M 44 8.5 V 31.5" stroke={INK} strokeWidth="1.3" fill="none" />
          <Terminals />
        </g>
      );
    case 'autotransformer':
      return (
        <g>
          <path d="M 0 20 H 23 M 65 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <circle cx="35" cy="20" r="11.5" fill={SURFACE} stroke={INK} strokeWidth={LW} />
          <circle cx="53" cy="20" r="11.5" fill={SURFACE} stroke={INK} strokeWidth={LW} />
          <path d="M 53 31 L 68 36 M 68 36 V 40" fill="none" stroke={INK} strokeWidth="1.4" />
          <Terminals />
        </g>
      );
    case 'transformer3':
      return (
        <g>
          <path d="M 0 20 H 26 M 62 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <circle cx="44" cy="9" r="9.5" fill={SURFACE} stroke={INK} strokeWidth="1.5" />
          <circle cx="35" cy="28" r="9.5" fill={SURFACE} stroke={INK} strokeWidth="1.5" />
          <circle cx="53" cy="28" r="9.5" fill={SURFACE} stroke={INK} strokeWidth="1.5" />
          <Terminals />
        </g>
      );
    case 'line':
      return (
        <g>
          <path d="M 0 20 H 22 M 66 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <path d="M 22 20 L 29 12 L 36 28 L 43 12 L 50 28 L 57 12 L 64 20" fill="none" stroke={INK} strokeWidth={LW} strokeLinejoin="round" />
          <Terminals />
        </g>
      );
    case 'load':
      return (
        <g>
          <path d="M 0 20 H 44" stroke={WIRE} strokeWidth={LW} fill="none" />
          <path d="M 44 20 V 33 M 38 30 L 44 37 L 50 30 Z" fill={INK} stroke={INK} strokeWidth="1.2" />
          <circle cx="0" cy="20" r="2.1" fill={INK} />
        </g>
      );
    case 'bus':
      return (
        <g>
          <path d="M 4 20 H 84" stroke={BUS} strokeWidth="5" strokeLinecap="round" fill="none" />
          <circle cx="44" cy="20" r="3" fill={SURFACE} stroke={BUS} strokeWidth="1.6" />
        </g>
      );
    case 'reactor':
      return (
        <g>
          <path d="M 0 20 H 22 M 66 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <path d="M 22 20 q 5.5 -10 11 0 q 5.5 -10 11 0 q 5.5 -10 11 0 q 5.5 -10 11 0" fill="none" stroke={INK} strokeWidth={LW} />
          <Terminals />
        </g>
      );
    case 'capacitor':
      return (
        <g>
          <path d="M 0 20 H 39 M 49 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <path d="M 39 10 V 30 M 49 10 V 30" stroke={INK} strokeWidth="2" fill="none" />
          <Terminals />
        </g>
      );
    default:
      return (
        <g>
          <path d="M 0 20 H 28 M 60 20 H 88" stroke={WIRE} strokeWidth={LW} fill="none" />
          <rect x="28" y="9" width="32" height="22" rx="3" fill={SURFACE} stroke={MUTED} strokeWidth="1.3" />
          <text x="44" y="25" textAnchor="middle" fontSize="13" fill={MUTED}>?</text>
          <Terminals />
        </g>
      );
  }
}

const fmtPu = (value, digits = 4) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return String(Number(n.toFixed(digits)));
};

/** 复数标幺值：0.0085+j0.14 / j0.2083 */
export function puComplex(z) {
  if (!z) return '';
  const re = numOr(z.re);
  const im = numOr(z.im);
  if (Math.abs(re) < 5e-5) return `j${fmtPu(im)}`;
  return `${fmtPu(re)}${im < 0 ? '−' : '+'}j${fmtPu(Math.abs(im))}`;
}

const SUP = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
/** 科学计数法的紧凑写法：4.959e-6 → 4.959×10⁻⁶ */
const sciText = (value, digits = 3) => {
  const v = numOr(value);
  if (Math.abs(v) < 1e-12) return '0';
  const exp = Math.floor(Math.log10(Math.abs(v)));
  const mant = v / 10 ** exp;
  const power = String(exp).split('').map((ch) => SUP[ch] || ch).join('');
  return `${fmtPu(mant, digits)}×10${power}`;
};

/**
 * 等值电路里元件该显示的「等值参数」，与教材图 2-19(b)/2-27 的标注一致。
 * 原图（未变换）返回空串，由调用方继续用铭牌参数。
 */
export function equivalentValue(element) {
  const p = element?.params || {};
  if (!p.transformed) return '';
  const type = String(element?.type || '');
  if (type === 'generator') {
    const x = p.XdPu ?? p.Xpu;
    return `E″=1.0，X″=${fmtPu(x) === '—' ? '—' : `j${fmtPu(x)}`}`;
  }
  // 潮流计算给的是归算后的有名值：Zohm 是 {re,im} 且不带 Zpu；
  // 第 2 章等值变换给的是标幺值：带 Zpu（变压器的 Zohm 只是数字）。
  const ohmZ = !p.Zpu && p.Zohm && typeof p.Zohm === 'object' ? p.Zohm : null;
  if (type === 'transformer2' || type === 'autotransformer') {
    const hasY = shuntMagnitude(p) > 1e-9;
    if (ohmZ) {
      const z = puComplex(ohmZ);
      if (!hasY) return `Z_T=${z}Ω`;
      return `Z_T=${z}Ω，Y_T=${sciText(p.G)}−j${sciText(Math.abs(numOr(p.B)))}S`;
    }
    const z = p.Zpu ? puComplex(p.Zpu) : `j${fmtPu(p.Xohm)}Ω`;
    return hasY ? `Z_T=${z}，Y_T=${fmtPu(p.Gpu, 6)}−j${fmtPu(p.Bpu, 6)}` : `Z_T=${z}`;
  }
  if (type === 'transformer3') {
    return `Z₁=${fmtPu(p.Z1pu)}，Z₂=${fmtPu(p.Z2pu)}，Z₃=${fmtPu(p.Z3pu)}`;
  }
  if (type === 'line') {
    const hasY = shuntMagnitude(p) > 1e-9;
    if (ohmZ) {
      const z = puComplex(ohmZ);
      if (!hasY) return `Z_L=${z}Ω`;
      const half = numOr(p.Yohm?.im) / 2;
      const yText = `${half < 0 ? '−' : ''}j${sciText(Math.abs(half))}S`;
      return `Z_L=${z}Ω，Y/2=${yText}`;
    }
    const z = p.Zpu ? puComplex(p.Zpu) : '';
    if (!hasY) return `Z_L=${z}`;
    const y2 = p.Ypu ? puComplex({ re: numOr(p.Ypu.re) / 2, im: numOr(p.Ypu.im) / 2 }) : '';
    return `Z_L=${z}，Y/2=${y2}`;
  }
  return '';
}

export function shortParams(element) {
  const p = element?.params || {};
  if (p.transformed) {
    const eq = equivalentValue(element);
    if (eq) return eq;
  }
  const parts = [];
  if (p.ratio) parts.push(String(p.ratio));
  if (p.length) parts.push(`${p.length}km`);
  if (p.x !== undefined && p.x !== null && element?.type === 'line') parts.push(`x=${p.x}`);
  if (p.S) parts.push(`${p.S}MVA`);
  if (p.Uk) parts.push(`Uk=${p.Uk}%`);
  if (p.Xd) parts.push(`Xd=${p.Xd}`);
  if (p.Zpu) parts.push(`Z=${Number(p.Zpu.im ?? 0).toFixed(3)}pu`);
  if (p.Xpu !== undefined) parts.push(`X=${Number(p.Xpu).toFixed(4)}pu`);
  return parts.join(' · ');
}

/** 只画符号本身；按 rotation 任意角度旋转，端点随之转动 */
export default function ElectricalSymbol({ element, highlighted = false, lowConfidence = false, rotation = 0, counterRotate = 0 }) {
  const type = String(element?.type || '');
  const label = element?.label || element?.id || '';
  const angle = Number.isFinite(Number(rotation)) ? Number(rotation) : 0;
  return (
    <svg
      width={SYMBOL_W}
      height={SYMBOL_H}
      viewBox={`0 0 ${SYMBOL_W} ${SYMBOL_H}`}
      role="img"
      aria-label={label || type}
      style={{ display: 'block', overflow: 'visible', transform: angle ? `rotate(${angle}deg)` : undefined }}
    >
      {highlighted ? (
        <rect x="2" y="0" width="84" height="40" rx="5" fill="none" stroke={ACCENT} strokeWidth="1.6" strokeDasharray="4 3" />
      ) : null}
      <SymbolShape type={type} params={element?.params} counterRotate={counterRotate} />
      {lowConfidence ? <circle cx="80" cy="8" r="3.6" fill={WARN} /> : null}
    </svg>
  );
}

/** 端口：一段横/竖短线 + 端点方块，符合 EDA 端口画法 */
export function PortStub({ vertical = false, highlighted = false }) {
  const color = highlighted ? ACCENT : INK;
  return vertical ? (
    <svg width="12" height="40" viewBox="0 0 12 40" style={{ display: 'block' }}>
      <path d="M 6 0 V 40" stroke={color} strokeWidth={LW} fill="none" />
      <rect x="3" y="17" width="6" height="6" rx="1" fill={color} />
    </svg>
  ) : (
    <svg width="40" height="12" viewBox="0 0 40 12" style={{ display: 'block' }}>
      <path d="M 0 6 H 40" stroke={color} strokeWidth={LW} fill="none" />
      <rect x="17" y="3" width="6" height="6" rx="1" fill={color} />
    </svg>
  );
}

/** 分步图 / 缩略图：同一套几何与符号，直角走线、圆点节点、灰色虚线牵引标注 */
export function PowerSystemMini({ ir, height = 120, showLabels = true }) {
  const nodes = Array.isArray(ir?.nodes) ? ir.nodes : [];
  const elements = Array.isArray(ir?.elements) ? ir.elements : [];
  const highlight = new Set(ir?.highlight || []);
  const nodeMap = new Map(nodes.map((n) => [String(n.id), n]));
  const degree = new Map(nodes.map((n) => [String(n.id), 0]));
  elements.forEach((e) => {
    [e?.from, e?.to].forEach((id) => {
      const k = String(id || '');
      if (degree.has(k)) degree.set(k, degree.get(k) + 1);
    });
  });
  const points = [];
  nodes.forEach((n) => points.push({ x: num(n.x), y: num(n.y) }));
  elements.forEach((e) => {
    const t = elementTerminals(e);
    [t.left, t.right, t.top, t.bottom].forEach((p) => { if (p) points.push(p); });
  });
  if (!points.length) points.push({ x: 0, y: 0 }, { x: 200, y: 100 });
  const xs = points.map((p) => p.x); const ys = points.map((p) => p.y);
  const minX = Math.min(...xs) - 40; const maxX = Math.max(...xs) + 40;
  const minY = Math.min(...ys) - 34; const maxY = Math.max(...ys) + 38;

  const infoOf = (item, isNode) => {
    // 缩略图只有一百多像素高，12px 的标注缩放后不到 5px，只会糊成一团；
    // 这一步的数值在卡片右侧的步骤文字里已经写全，图上只保留拓扑。
    if (!showLabels) return '';
    const text = String(item.label || item.id || '');
    const extra = isNode && item.type === 'bus' && item.voltageKV
      ? `${item.voltageKV}kV` : shortParams(item);
    return extra ? `${text} · ${extra}` : text;
  };

  return (
    <svg viewBox={`${minX} ${minY} ${Math.max(1, maxX - minX)} ${Math.max(1, maxY - minY)}`} style={{ width: '100%', height, display: 'block' }} role="img" aria-label="电力系统原理图">
      {elements.map((element) => {
        const a = nodeMap.get(String(element.from || ''));
        const b = nodeMap.get(String(element.to || ''));
        // 负荷这类只有一个端子的元件（to 为空）也要画出来，否则等值图会缺负荷
        if (!a && !b) return null;
        const t = elementTerminals(element);
        const on = highlight.has(element.id);
        const wire = on ? ACCENT : WIRE;
        const angle = elementRotation(element);
        return (
          <g key={element.id || element.label}>
            {a ? <path d={elbowPath({ x: num(a.x), y: num(a.y) }, t.left)} stroke={wire} strokeWidth="1.6" fill="none" /> : null}
            {b ? <path d={elbowPath(t.right, { x: num(b.x), y: num(b.y) })} stroke={wire} strokeWidth="1.6" fill="none" /> : null}
            <svg x={t.left.x} y={t.left.y} width="88" height="40" viewBox="0 0 88 40" style={{ overflow: 'visible' }}>
              <g transform={angle ? `rotate(${angle} 44 20)` : undefined}><SymbolShape type={String(element.type || '')} params={element.params} counterRotate={angle || 0} /></g>
            </svg>
            {(() => {
              const lx = num(element.labelX, t.center.x - 24);
              const ly = num(element.labelY, t.center.y - 26);
              const text = infoOf(element, false);
              return text ? (
                <g>
                  <path d={`M ${lx + 2} ${ly + 3} L ${t.center.x} ${t.center.y}`} stroke={MUTED} strokeWidth="0.8" strokeDasharray="3 3" fill="none" />
                  <text x={lx} y={ly} fontSize="13" fill={wire}>{text}</text>
                </g>
              ) : null;
            })()}
          </g>
        );
      })}
      {nodes.map((node) => {
        const x = num(node.x); const y = num(node.y);
        const text = infoOf(node, true);
        const lx = num(node.labelX, x + 12); const ly = num(node.labelY, y - 12);
        const isPort = node.port || (degree.get(String(node.id)) || 0) <= 1;
        const vertical = node.orientation === 'vertical'
          || elements.some((e) => (String(e.from) === String(node.id) || String(e.to) === String(node.id))
            && Math.abs(num(e.y) - y) > Math.abs(num(e.x) - x));
        return (
          <g key={node.id}>
            {isPort ? (
              <path d={vertical ? `M ${x} ${y - 18} V ${y + 18}` : `M ${x - 18} ${y} H ${x + 18}`} stroke={INK} strokeWidth={LW} fill="none" />
            ) : null}
            {node.type === 'bus'
              ? <><path d={`M ${x - 16} ${y} H ${x + 16}`} stroke={BUS} strokeWidth="4" strokeLinecap="round" fill="none" /><circle cx={x} cy={y} r="2.6" fill={SURFACE} stroke={BUS} strokeWidth="1.5" /></>
              : <circle cx={x} cy={y} r="3.6" fill={INK} />}
            {text ? (
              <g>
                <path d={`M ${lx} ${ly + 4} L ${x} ${y}`} stroke={MUTED} strokeWidth="0.8" strokeDasharray="3 3" fill="none" />
                <text x={lx} y={ly} fontSize="9.5" fill={MUTED}>{text}</text>
              </g>
            ) : null}
          </g>
        );
      })}
    </svg>
  );
}

function num(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

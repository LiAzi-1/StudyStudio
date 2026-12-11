/**
 * 电力系统原理图的显示设置（嘉立创 EDA / Simulink 风格）。
 * 设置写入 localStorage，跨会话保持；不参与 IR / 计算，只影响呈现。
 */
const STORAGE_KEY = 'studystudio.power.eda.v1';

export const DEFAULT_EDA = Object.freeze({
  showGrid: true,
  gridSize: 20,
  snap: true,
  roundWire: true,
  showLabels: true,
  wireWidth: 2,
});

/** 统一配色：全部走 CSS 变量，浅色/深色主题自动适配 */
export const EDA_COLOR = Object.freeze({
  wire: 'var(--eda-wire, var(--text, #334155))',
  symbol: 'var(--eda-symbol, var(--text, #0f172a))',
  bus: 'var(--eda-bus, var(--accent, #2563eb))',
  junction: 'var(--eda-junction, var(--text, #0f172a))',
  label: 'var(--eda-label, var(--muted, #64748b))',
  accent: 'var(--accent, #2563eb)',
  surface: 'var(--surface, #fff)',
  grid: 'var(--eda-grid, var(--line, #cbd5e1))',
  warn: 'var(--warning, #b45309)',
});

export function loadEda() {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_EDA };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_EDA };
    const out = { ...DEFAULT_EDA };
    Object.keys(DEFAULT_EDA).forEach((key) => {
      const value = parsed[key];
      if (typeof DEFAULT_EDA[key] === 'boolean') {
        out[key] = typeof value === 'boolean' ? value : DEFAULT_EDA[key];
      } else if (typeof DEFAULT_EDA[key] === 'number') {
        const n = Number(value);
        out[key] = Number.isFinite(n) && n > 0 ? n : DEFAULT_EDA[key];
      }
    });
    return out;
  } catch {
    return { ...DEFAULT_EDA };
  }
}

export function saveEda(settings) {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch { /* 隐私模式下忽略 */ }
}

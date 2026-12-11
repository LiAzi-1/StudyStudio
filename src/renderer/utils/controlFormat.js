const BLANK = '—';

export function isBlank(value) {
  return value === null || value === undefined || (typeof value === 'number' && !Number.isFinite(value));
}

export function formatValue(value, { digits = 4, unit = '' } = {}) {
  if (isBlank(value)) return BLANK;
  const number = Number(value);
  if (!Number.isFinite(number)) return BLANK;
  const text = String(Number(number.toPrecision(digits)));
  return unit ? `${text} ${unit}` : text;
}

export function formatPair(re, im, digits = 4) {
  if (isBlank(re) || isBlank(im)) return BLANK;
  const r = Number(re);
  const i = Number(im);
  const sign = i < 0 ? '−' : '+';
  return `${formatValue(r, { digits })} ${sign} j${formatValue(Math.abs(i), { digits })}`;
}

export function formatDeg(value, digits = 2) {
  if (isBlank(value)) return BLANK;
  return `${Number(value).toFixed(digits)}°`;
}

export function formatHz(value, digits = 4) {
  if (isBlank(value)) return BLANK;
  return `${formatValue(value, { digits })} rad/s`;
}

export function formatPercent(value, digits = 2) {
  if (isBlank(value)) return BLANK;
  return `${Number(value).toFixed(digits)}%`;
}

export function copyTextForResult(result) {
  if (!result) return '';
  const lines = [];
  if (Array.isArray(result.summary) && result.summary.length) {
    lines.push('【结论】');
    result.summary.forEach((item) => lines.push(`- ${item}`));
  }
  if (Array.isArray(result.steps) && result.steps.length) {
    lines.push('', '【步骤】');
    result.steps.slice(0, 12).forEach((step, index) => {
      const value = step.value ? `：${step.value}` : '';
      lines.push(`${index + 1}. ${step.title || ''}${value}`);
    });
  }
  if (Array.isArray(result.assumptions) && result.assumptions.length) {
    lines.push('', '【假设】');
    result.assumptions.forEach((item) => lines.push(`- ${item}`));
  }
  if (result.delayApprox === 'pade1') lines.push('', '延迟按一阶 Padé 近似，图中近似曲线为虚线。');
  return lines.join('\n');
}
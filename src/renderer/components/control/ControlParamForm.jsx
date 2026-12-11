import React, { useEffect, useMemo, useRef, useState } from 'react';

const NUM_MODES = ['bode', 'nyquist', 'rootLocus', 'step', 'poleZero'];

function toDraft(ir) {
  const tf = (ir && ir.tf) || {};
  const range = (ir && ir.range) || {};
  return {
    num: Array.isArray(tf.num) ? tf.num.join(', ') : '1',
    den: Array.isArray(tf.den) ? tf.den.join(', ') : '1, 1',
    gain: tf.gain === undefined ? '1' : String(tf.gain),
    delay: tf.delay === undefined ? '0' : String(tf.delay),
    omegaMin: range.omegaMin === undefined ? '0.1' : String(range.omegaMin),
    omegaMax: range.omegaMax === undefined ? '100' : String(range.omegaMax),
    points: range.points === undefined ? '400' : String(range.points),
    kMin: range.kMin === undefined ? '0' : String(range.kMin),
    kMax: range.kMax === undefined ? '50' : String(range.kMax),
    samples: range.samples === undefined ? '200' : String(range.samples),
    T: range.T === undefined ? '10' : String(range.T),
    dt: range.dt === undefined ? '0.005' : String(range.dt),
    amplitude: range.amplitude === undefined ? '1' : String(range.amplitude),
    pOverride: ir && ir.pOverride !== null && ir.pOverride !== undefined ? String(ir.pOverride) : '',
    showMirror: !(ir && ir.display && ir.display.showMirror === false),
    gridSize: ir && ir.gridSize !== undefined ? String(ir.gridSize) : '20',
    snap: true,
  };
}

function parseCoefficients(text) {
  const list = String(text || '')
    .split(/[,，\s]+/)
    .map((item) => item.trim())
    .filter(Boolean)
    .map((item) => Number(item));
  if (!list.length) return null;
  if (list.some((item) => !Number.isFinite(item))) return null;
  return list;
}

export default function ControlParamForm({ mode, ir, onChange }) {
  const [draft, setDraft] = useState(() => toDraft(ir));
  const [errors, setErrors] = useState({});
  const timer = useRef(null);
  const latest = useRef(draft);
  const lastSent = useRef('');

  useEffect(() => {
    latest.current = draft;
  }, [draft]);

  useEffect(() => {
    const serialized = JSON.stringify({ tf: ir?.tf, range: ir?.range });
    if (serialized === lastSent.current) return;
    setDraft(toDraft(ir));
  }, [ir]);

  const fields = useMemo(() => {
    if (mode === 'bode') return ['omegaMin', 'omegaMax', 'points'];
    if (mode === 'nyquist') return ['omegaMin', 'omegaMax', 'points', 'pOverride'];
    if (mode === 'rootLocus') return ['kMin', 'kMax', 'samples'];
    if (mode === 'step') return ['T', 'dt', 'amplitude'];
    return [];
  }, [mode]);

  const commit = (next) => {
    if (!NUM_MODES.includes(mode)) return;
    const nextErrors = {};
    const num = parseCoefficients(next.num);
    const den = parseCoefficients(next.den);
    if (!num) nextErrors.num = '系数必须是数字，用逗号分隔';
    if (!den) nextErrors.den = '系数必须是数字，用逗号分隔';
    if (den && den.every((item) => Math.abs(item) < 1e-12)) nextErrors.den = '分母不能全为 0';
    const gain = Number(next.gain);
    if (!Number.isFinite(gain)) nextErrors.gain = '增益必须是有限数';
    const delay = Number(next.delay);
    if (!Number.isFinite(delay) || delay < 0) nextErrors.delay = '延迟必须是非负数';
    const range = {};
    const numeric = {};
    fields.forEach((key) => {
      const value = Number(next[key]);
      if (!Number.isFinite(value)) nextErrors[key] = '必须是数字';
      else numeric[key] = value;
    });
    if (mode === 'bode' && numeric.omegaMin !== undefined && numeric.omegaMin <= 0) nextErrors.omegaMin = '必须大于 0';
    if (mode === 'nyquist' && numeric.omegaMin !== undefined && numeric.omegaMin < 0) nextErrors.omegaMin = '不能为负';
    if (numeric.omegaMin !== undefined && numeric.omegaMax !== undefined && numeric.omegaMax <= numeric.omegaMin) {
      nextErrors.omegaMax = '必须大于下限';
    }
    if (mode === 'rootLocus' && numeric.kMin !== undefined && numeric.kMin < 0) nextErrors.kMin = '本期只支持 K ≥ 0';
    if (mode === 'rootLocus' && numeric.kMin !== undefined && numeric.kMax !== undefined && numeric.kMax <= numeric.kMin) {
      nextErrors.kMax = '必须大于下限';
    }
    if (numeric.points !== undefined && (numeric.points < 100 || numeric.points > 2000)) nextErrors.points = '点数需在 100–2000';
    if (numeric.samples !== undefined && (numeric.samples < 50 || numeric.samples > 1000)) nextErrors.samples = '采样需在 50–1000';
    if (mode === 'step') {
      if (numeric.T !== undefined && numeric.T <= 0) nextErrors.T = '必须大于 0';
      if (numeric.dt !== undefined && numeric.dt <= 0) nextErrors.dt = '必须大于 0';
      if (numeric.amplitude !== undefined && numeric.amplitude < 0) nextErrors.amplitude = '不能为负';
    }
    let pOverride = null;
    if (mode === 'nyquist') {
      const text = String(next.pOverride).trim();
      if (text !== '') {
        const parsed = Number(text);
        if (!Number.isInteger(parsed) || parsed < 0) nextErrors.pOverride = 'P 必须是非负整数';
        else pOverride = parsed;
      }
    }
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;
    const rangeKeys = ['omegaMin', 'omegaMax', 'points', 'kMin', 'kMax', 'samples', 'T', 'dt', 'amplitude'];
    rangeKeys.forEach((key) => {
      if (numeric[key] !== undefined) range[key] = numeric[key];
    });
    const nextIr = {
      ...ir,
      tf: { ...(ir.tf || {}), num, den, gain, delay },
      range: { ...(ir.range || {}), ...range },
      display: { ...(ir.display || {}), showMirror: next.showMirror },
      pOverride,
    };
    // 记住本次回写，父组件把 ir 传回来时不要重置正在编辑的草稿
    lastSent.current = JSON.stringify({ tf: nextIr.tf, range: nextIr.range });
    onChange(nextIr);
  };

  const update = (key, value) => {
    const next = { ...latest.current, [key]: value };
    setDraft(next);
    latest.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => commit(next), 300);
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const input = (key, label, placeholder = '') => (
    <label className="ctrl-field" key={key}>
      <span>{label}</span>
      <input
        className={errors[key] ? 'invalid' : ''}
        value={draft[key]}
        placeholder={placeholder}
        inputMode="decimal"
        onChange={(event) => update(key, event.target.value)}
      />
      {errors[key] ? <span className="ctrl-field-note">{errors[key]}</span> : null}
    </label>
  );

  if (mode === 'block' || mode === 'signalFlow') {
    return (
      <div className="control-diagram">
        <div className="ctrl-form">
          <label className="ctrl-field">
            <span>网格大小 / px（5–100）</span>
            <input
              value={draft.gridSize}
              inputMode="numeric"
              onChange={(event) => {
                const value = event.target.value;
                setDraft({ ...draft, gridSize: value });
                const parsed = Number(value);
                if (Number.isInteger(parsed) && parsed >= 5 && parsed <= 100) {
                  onChange?.({ ...ir, gridSize: parsed });
                }
              }}
            />
          </label>
        </div>
      </div>
    );
  }

  return (
    <div className="control-diagram">
      <div className="ctrl-form">
        {input('num', '分子系数（降幂，逗号分隔）', '1')}
        {input('den', '分母系数（降幂，逗号分隔）', '1, 2, 1')}
        {input('gain', '增益 K', '1')}
        {input('delay', '延迟 τ / s', '0')}
        {fields.map((key) => input(key, key, ''))}
        {mode === 'nyquist' ? (
          <label className="ctrl-field">
            <span>显示镜像段</span>
            <input
              value={draft.showMirror ? '开' : '关'}
              readOnly
              onClick={() => update('showMirror', !draft.showMirror)}
              style={{ cursor: 'pointer' }}
            />
          </label>
        ) : null}
      </div>
      <div style={{ fontSize: 11, color: 'var(--muted)', padding: '4px 2px' }}>
        修改参数后请点击工作台上方「求解」重新计算；系数按降幂书写，缺项补 0。
      </div>
    </div>
  );
}
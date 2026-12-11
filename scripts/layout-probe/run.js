'use strict';
/**
 * 排版可读性探针：把一批不同拓扑的电力系统 IR 渲染进真实 CircuitEditor，
 * 逐个量化「标注重叠 / 标注被裁切 / 字号过小」，用来回答「别的题是否也可读」。
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = __dirname;
const SHOTS = path.join(__dirname, 'out');
require('fs').mkdirSync(SHOTS, { recursive: true });
const flow = require(path.join(ROOT, 'src/shared/plugins/powerFlow.js'));
const layout = require(path.join(ROOT, 'src/shared/circuit/layout.cjs'));

const line = (id, from, to, o = {}) => ({
  id, label: o.label || id, type: 'line', from, to, x: 0, y: 0,
  params: { length: o.length ?? 50, r: o.r ?? 0.27, x: o.x ?? 0.412, b: o.b ?? 2.76e-6, uKV: o.uKV ?? 110 },
});
const tf = (id, from, to, o = {}) => ({
  id, label: o.label || id, type: 'transformer2', from, to, x: 0, y: 0,
  params: { S: o.S ?? 20, ratio: o.ratio ?? '110/38.5', Uk: o.Uk ?? 10.5, P0: o.P0 ?? 60, I0: o.I0 ?? 3, Pk: o.Pk ?? 163 },
});
const load = (id, bus, p, q, label) => ({
  id, label: label || `负荷 ${p}+j${q} MVA`, type: 'load', from: bus, to: '', x: 0, y: 0,
  params: { p, q, unit: 'MVA' },
});
const bus = (id, kv) => ({ id, label: id, type: 'bus', voltageKV: kv, x: 0, y: 0 });

const CASES = [
  {
    name: 'A 单线单负荷（无变压器）',
    ir: {
      nodes: [bus('S', 35), bus('b', 35)],
      elements: [line('L1', 'S', 'b', { length: 30, uKV: 35 }), load('LD1', 'b', 4, 3)],
      given: [{ symbol: 'U_b', value: 33, unit: 'kV' }],
      ask: ['求首端电压'],
    },
  },
  {
    name: 'B 线路 + 变压器 + 单负荷（第 26 题）',
    ir: {
      nodes: [bus('A', 110), bus('a', 110), bus('b', 38.5)],
      elements: [
        line('L1', 'A', 'a', { length: 80 }),
        tf('T1', 'a', 'b'),
        load('LD1', 'b', 15, 11.25),
      ],
      given: [{ symbol: 'U_b', value: 36, unit: 'kV' }],
      ask: ['求电源处母线电压和功率'],
    },
  },
  {
    name: 'C 两个负荷挂不同母线',
    ir: {
      nodes: [bus('S', 10), bus('m', 10), bus('n', 10)],
      elements: [
        line('L1', 'S', 'm', { length: 8, uKV: 10, r: 0.17, x: 0.38 }),
        line('L2', 'm', 'n', { length: 6, uKV: 10, r: 0.17, x: 0.38 }),
        load('D1', 'm', 2, 1.2),
        load('D2', 'n', 1.5, 0.9),
      ],
      given: [{ symbol: 'U_n', value: 9.8, unit: 'kV' }],
      ask: ['求首端电压'],
    },
  },
  {
    name: 'D T 接：一条母线两个分支各带负荷',
    ir: {
      nodes: [bus('S', 35), bus('m', 35), bus('n', 35), bus('p', 35)],
      elements: [
        line('L1', 'S', 'm', { length: 12, uKV: 35 }),
        line('L2', 'm', 'n', { length: 9, uKV: 35 }),
        line('L3', 'm', 'p', { length: 7, uKV: 35 }),
        load('D1', 'n', 3, 2),
        load('D2', 'p', 2, 1.5),
      ],
      given: [{ symbol: 'U_n', value: 33, unit: 'kV' }],
      ask: ['求首端电压'],
    },
  },
  {
    name: 'E 三级电压：220/110/10.5 两台变压器',
    ir: {
      nodes: [bus('G', 220), bus('m', 220), bus('n', 110), bus('p', 110), bus('q', 10.5)],
      elements: [
        line('L1', 'G', 'm', { length: 120, uKV: 220, r: 0.08, x: 0.4, b: 2.8e-6 }),
        tf('T1', 'm', 'n', { S: 120, ratio: '220/121', Uk: 14, P0: 100, I0: 0.5, Pk: 500 }),
        line('L2', 'n', 'p', { length: 60, uKV: 110 }),
        tf('T2', 'p', 'q', { S: 31.5, ratio: '110/10.5', Uk: 10.5, P0: 40, I0: 1, Pk: 150 }),
        load('LD1', 'q', 12, 8),
      ],
      given: [{ symbol: 'U_q', value: 10, unit: 'kV' }],
      ask: ['求发电机母线电压'],
    },
  },
  {
    name: 'F 线路无对地电纳（不应出现接地符号）',
    ir: {
      nodes: [bus('S', 35), bus('b', 35)],
      elements: [line('L1', 'S', 'b', { length: 20, uKV: 35, b: 0 }), load('LD1', 'b', 5, 3)],
      given: [{ symbol: 'U_b', value: 34, unit: 'kV' }],
      ask: ['求首端电压'],
    },
  },
  {
    name: 'G 同一母线两个负荷（合并显示）',
    ir: {
      nodes: [bus('S', 35), bus('b', 35)],
      elements: [
        line('L1', 'S', 'b', { length: 15, uKV: 35 }),
        load('D1', 'b', 2, 1, '动力负荷'),
        load('D2', 'b', 3, 2, '照明负荷'),
      ],
      given: [{ symbol: 'U_b', value: 33, unit: 'kV' }],
      ask: ['求首端电压'],
    },
  },
  {
    name: 'H 已知首端电压（正推迭代）',
    ir: {
      nodes: [bus('S', 35), bus('m', 35), bus('n', 35)],
      elements: [
        line('L1', 'S', 'm', { length: 10, uKV: 35 }),
        line('L2', 'm', 'n', { length: 10, uKV: 35 }),
        load('D1', 'm', 3, 2),
        load('D2', 'n', 2, 1.5),
      ],
      given: [{ symbol: 'U_S', value: 35, unit: 'kV' }],
      ask: ['求各母线电压和功率分布'],
    },
  },
  {
    name: 'I 一条母线扇出 4 个分支（竖排）',
    ir: {
      nodes: [bus('S', 35), bus('m', 35), bus('a', 35), bus('b', 35), bus('c', 35), bus('d', 35)],
      elements: [
        line('L0', 'S', 'm', { length: 10, uKV: 35 }),
        line('L1', 'm', 'a', { length: 8, uKV: 35 }),
        line('L2', 'm', 'b', { length: 8, uKV: 35 }),
        line('L3', 'm', 'c', { length: 8, uKV: 35 }),
        line('L4', 'm', 'd', { length: 8, uKV: 35 }),
        load('D1', 'a', 1, 0.6),
        load('D2', 'b', 1, 0.6),
        load('D3', 'c', 1, 0.6),
        load('D4', 'd', 1, 0.6),
      ],
      given: [{ symbol: 'U_a', value: 33, unit: 'kV' }],
      ask: ['求首端电压'],
    },
  },
  {
    name: 'J 中间母线既挂负荷又有出线',
    ir: {
      nodes: [bus('S', 35), bus('m', 35), bus('n', 35)],
      elements: [
        line('L1', 'S', 'm', { length: 10, uKV: 35 }),
        line('L2', 'm', 'n', { length: 10, uKV: 35 }),
        load('D1', 'm', 2, 1),
        load('D2', 'n', 3, 2),
      ],
      given: [{ symbol: 'U_n', value: 33, unit: 'kV' }],
      ask: ['求首端电压'],
    },
  },
  {
    name: 'K 超长元件名与多参数变压器',
    ir: {
      nodes: [bus('A', 110), bus('a', 110), bus('b', 38.5)],
      elements: [
        { id: 'L1', label: '110kV 架空线路（双回并列运行）', type: 'line', from: 'A', to: 'a', x: 0, y: 0,
          params: { length: 80, r: 0.27, x: 0.412, b: 2.76e-6, uKV: 110 } },
        { id: 'T1', label: '主变压器 SF-20000/110', type: 'transformer2', from: 'a', to: 'b', x: 0, y: 0,
          params: { S: 20, ratio: '110/38.5', Uk: 10.5, P0: 60, I0: 3, Pk: 163 } },
        load('LD1', 'b', 15, 11.25),
      ],
      given: [{ symbol: 'U_b', value: 36, unit: 'kV' }],
      ask: ['求电源处母线电压和功率'],
    },
  },
];

async function buildBundle() {
  const esbuild = require('esbuild');
  await esbuild.build({
    entryPoints: [path.join(OUT, 'entry.jsx')],
    bundle: true,
    format: 'iife',
    platform: 'browser',
    outfile: path.join(OUT, 'bundle.js'),
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'silent',
  });
}

const MEASURE = () => {
  const svg = Array.from(document.querySelectorAll('svg'))
    .map((s) => ({ s, r: s.getBoundingClientRect() }))
    .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height)[0];
  if (!svg) return { error: '没有画布' };
  const host = svg.r;
  const items = Array.from(svg.s.querySelectorAll('text')).map((t) => {
    const r = t.getBoundingClientRect();
    return {
      text: (t.textContent || '').trim().replace(/\s+/g, ' '),
      x: r.x, y: r.y, w: r.width, h: r.height,
    };
  }).filter((i) => i.w > 0 && i.h > 0);
  const overlaps = [];
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]; const b = items[j];
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > 2 && oy > 2) overlaps.push({ a: a.text.slice(0, 30), b: b.text.slice(0, 30), ox: Math.round(ox), oy: Math.round(oy) });
    }
  }
  const clipped = items.filter((i) => i.x < host.x - 2 || i.y < host.y - 2
    || i.x + i.w > host.x + host.width + 2 || i.y + i.h > host.y + host.height + 2)
    .map((i) => i.text.slice(0, 30));
  const minH = items.length ? Math.min(...items.map((i) => i.h)) : 0;
  return { count: items.length, overlaps, clipped, minTextHeight: Math.round(minH * 10) / 10, texts: items.map((i) => i.text) };
};

(async () => {
  await buildBundle();
  const browser = await chromium.launch({ channel: 'msedge' });
  const page = await browser.newPage({ viewport: { width: 1220, height: 900 } });
  await page.goto(`file:///${path.join(OUT, 'index.html').replace(/\\/g, '/')}`);
  await page.waitForTimeout(500);

  const rows = [];
  for (const item of CASES) {
    let ir = null;
    let note = '';
    try {
      const base = { kind: 'powerSystem', phase: 'original', ambiguities: [], ...item.ir };
      const solved = flow.solvePowerFlow(base);
      if (!solved.ok) {
        note = `潮流未解出：${(solved.errors || []).join('；')}`;
      } else {
        const described = flow.describePowerFlow(solved, base);
        ir = described.finalIr;
      }
    } catch (error) {
      note = `异常：${error.message}`;
    }
    if (!ir) {
      rows.push({ name: item.name, note });
      continue;
    }
    const laid = layout.layoutPowerIr(ir);
    await page.evaluate((payload) => window.__mount(payload), laid);
    await page.waitForTimeout(450);
    const measured = await page.evaluate(MEASURE);
    rows.push({ name: item.name, note, ...measured });
    {
      const host = await page.evaluate(() => {
        const top = Array.from(document.querySelectorAll('svg')).map((sv)=>({sv,r:sv.getBoundingClientRect()})).sort((a,b)=>b.r.width*b.r.height-a.r.width*a.r.height)[0];
        return top ? { x: Math.round(top.r.x), y: Math.round(top.r.y), w: Math.round(top.r.width), h: Math.round(top.r.height) } : null;
      });
      if (host) await page.screenshot({ path: require('path').join(SHOTS, item.name.slice(0,1) + '.png'), clip: { x: host.x, y: host.y, width: host.w, height: host.h } });
    }
  }

  // 输出
  let bad = 0;
  rows.forEach((row) => {
    if (row.note) {
      console.log(`\n[跳过] ${row.name} —— ${row.note}`);
      bad += 1;
      return;
    }
    const flag = row.overlaps.length || row.clipped.length || row.minTextHeight < 9 ? '❌' : '✅';
    if (flag === '❌') bad += 1;
    console.log(`\n${flag} ${row.name}`);
    console.log(`   标注 ${row.count} 个 · 最小字高 ${row.minTextHeight}px · 重叠 ${row.overlaps.length} · 越界 ${row.clipped.length}`);
    if (row.overlaps.length) console.log('   重叠:', JSON.stringify(row.overlaps));
    if (row.clipped.length) console.log('   越界:', JSON.stringify(row.clipped));
    console.log('   文本:', row.texts.join(' | '));
  });
  console.log(`\n合计 ${rows.length} 个拓扑，${bad} 个有问题`);

  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(rows, null, 2), 'utf8');
  await browser.close();
})().catch((error) => {
  console.error('探针失败:', error.message);
  process.exit(1);
});

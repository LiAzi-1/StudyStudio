import React from 'react';
import { createRoot } from 'react-dom/client';
import LectureView from '../../src/renderer/components/LectureView.jsx';
import data from './control-data.json';

const tfText = {
  q1: 'G(s)H(s) = 2 / [(2s+1)(8s+1)]',
  q2: 'G(s)H(s) = 50 / [s²(s²+s+1)(6s+1)]',
  q3: 'G(s)H(s) = 8(s+0.1) / [s²(s²+s+1)(s²+4s+25)]',
};

// 多小题：每个小题的讲解用 c{i}final 前缀锚点，让 LectureView 把本小题的图插到本节内。
function makeExplanation(key, result, prefix) {
  const m = result.margins || {};
  const stable = m.stability === 'stable';
  const pm = Number(m.PM);
  const gm = Number(m.GM);
  const omegaC = Number(m.omegaC);
  const omegaG = Number(m.omegaG);
  return [
    `这道小题要求画开环对数幅频 / 相频特性（Bode 图），并由稳定裕度判别闭环稳定性。开环传递函数为 $${tfText[key]}$。`,
    '按各环节转折频率逐段绘制对数幅频与相频曲线，得到伯德图如下：',
    `[[fig:${prefix}final]]`,
    `由伯德图读出：幅值穿越频率 ω_c ≈ ${Number.isFinite(omegaC) ? omegaC.toFixed(3) : '—'} rad/s，相位裕度 PM ≈ ${Number.isFinite(pm) ? pm : '—'}°；相位穿越频率 ω_g ≈ ${Number.isFinite(omegaG) ? omegaG.toFixed(2) : '—'} rad/s，增益裕度 GM ≈ ${Number.isFinite(gm) ? gm : '—'} dB。`,
    `结论：PM ${pm >= 0 ? '＞' : '＜'} 0 且 GM ${gm >= 0 ? '＞' : '＜'} 0，闭环系统**${stable ? '稳定' : '不稳定'}**。`,
  ].join('\n\n');
}

const order = ['q1', 'q2', 'q3'];

function App() {
  const cases = order.map((key, index) => {
    const item = data[key];
    return {
      label: item?.label || `(${index + 1})`,
      ir: item?.ir,
      result: item?.result,
      stepEntries: [],
      isPhasor: false,
      explanation: '',
    };
  }).filter((c) => c.ir);

  return (
    <div style={{ maxWidth: 920, margin: '0 auto', padding: '8px 4px' }}>
      <LectureView
        ir={cases[0]?.ir}
        result={cases[0]?.result}
        stepEntries={[]}
        explanation=""
        isPhasor={false}
        cases={cases}
        pluginName="自动控制原理绘图 · 第 6-8 题"
        text="画出下列开环传递函数的对数幅频特性和对数相频特性，并判别闭环系统的稳定性。（1）2/(2s+1)(8s+1) （2）50/[s²(s²+s+1)(6s+1)] （3）8(s+0.1)/[s²(s²+s+1)(s²+4s+25)]"
        images={[]}
        busy={false}
        error=""
        onGenerate={() => {}}
        onExportFigure={() => {}}
        onZoomImage={() => {}}
      />
    </div>
  );
}

createRoot(document.getElementById('root')).render(<App />);

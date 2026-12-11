import React from 'react';
import { createRoot } from 'react-dom/client';
import LectureView from '../../src/renderer/components/LectureView.jsx';
import data from './data.json';

const { ir, result } = data;

// 模拟「plugins.explain 带 figures 锚点」的输出：讲解文字里用 [[fig:id]] 指明插图位置。
const explanation = [
  '这是一道典型的戴维南等效题：把端口 a–b 左侧的含源一端口网络，等效为一个电压源 U_oc 串联一个内阻 R_eq。下面按化简顺序推导。',
  '**第一步：并联化简。** 节点 a、C 之间并排着 R_a 与 R_b 两条支路，先合并成一个电阻：',
  '[[fig:s0]]',
  '合并后，R_a∥R_b 与 R₂ 在节点 C 处串联，再合并：',
  '[[fig:s1]]',
  '化简到端口只剩「(R_a∥R_b + R₂) ∥ R₁」。把独立电压源置零（短路）后求得等效电阻 R_eq = 3Ω；再求端口开路电压，得到等效电路：',
  '[[fig:final]]',
  '**结论：** 端口 a–b 的戴维南等效为一个 U_oc = 18V 的电压源串联 R_eq = 3Ω 的内阻（短路电流 I_sc = 6A）。',
].join('\n\n');

const stepEntries = (result.steps || [])
  .map((step, index) => ({ step, index }))
  .filter(({ step }) => step.diagram);

const question = '如图所示直流电阻网络，求端口 a–b 的戴维南等效电路（开路电压 U_oc、等效电阻 R_eq）。已知 U_S=24V，R₁=4Ω，R_a=10Ω，R_b=15Ω，R₂=6Ω。';

createRoot(document.getElementById('root')).render(
  <LectureView
    ir={ir}
    result={result}
    stepEntries={stepEntries}
    explanation={explanation}
    isPhasor={false}
    pluginName="电路（元件 + 连接）"
    text={question}
    images={[]}
    busy={false}
    error=""
    onGenerate={() => {}}
    onExportFigure={() => {}}
    onZoomImage={() => {}}
  />
);

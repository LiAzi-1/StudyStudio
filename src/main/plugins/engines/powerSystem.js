'use strict';
/**
 * engine: powerSystem —— 电力系统题目（稳态 1-6 章）。
 * 首轮只把题图还原成「原题电路图 IR」，带画布坐标与识别置信度；
 * 等量变换由 shared/plugins/powerTransforms.js 在用户确认原图之后执行。
 */

const SCHEMA = `{
  "kind": "powerSystem",
  "phase": "original",
  "title": "一句话概括题目（可选）",
  "gridSize": 20,
  "circuit": {
    "version": 1,
    "gridSize": 20,
    "components": [
      { "id": "G1", "type": "generator", "label": "G", "position": { "x": 100, "y": 200 }, "rotation": 0,
        "ports": ["G1:in", "G1:out"], "properties": { "S": 60, "U": 10.5, "Xd": 0.15 } },
      { "id": "B220", "type": "bus", "label": "220kV母线", "position": { "x": 380, "y": 200 }, "rotation": 0,
        "ports": ["B220:in", "B220:out"], "properties": { "voltageKV": 220 } }
    ],
    "ports": [
      { "id": "G1:in", "direction": "in", "index": 0, "relativePos": { "x": -44, "y": 0 } },
      { "id": "G1:out", "direction": "out", "index": 1, "relativePos": { "x": 44, "y": 0 } }
    ],
    "wires": [
      { "id": "W_G1_B220", "sourcePortId": "G1:out", "targetPortId": "B220:in",
        "waypoints": [{ "x": 160, "y": 200 }], "manual": false, "locked": false }
    ]
  },
  "nodes": [ "兼容旧缓存时才需要；有 circuit 时系统会自动派生，可省略" ],
  "elements": [ "同上，有 circuit 时可省略" ],
  "bases": { "S": 100, "uKV": [10.5, 220, 110, 35] },
  "given": [ { "symbol": "x", "value": 0.4, "unit": "Ω/km", "text": "单位长度线路电抗" } ],
  "ask": [ "分别用精确计算和近似计算作该系统的等值电路" ],
  "ambiguities": [],
  "provenance": { "imageUrl": "openexam-asset://question-assets/..." }
}`;

const RULES = `电力系统原题图 IR 规则（优先级最高）：
0. 优先输出完整 circuit：components / ports / wires / waypoints / gridSize 一次给全，打开就是一张连好线的完整图。所有 id 必须稳定、可读、全局唯一（如 G1、T1、W_G1_T1、T1:out），同一道题再次生成也沿用同一套 id，禁止每次重新编号。component.ports 写端口 id 数组；wire.waypoints 只写中间折点（不含端口端点），走直角，不超过 6 个。manual/locked 默认 false。
0a. 端口 direction 只能是 in/out；连线必须从 out 接到 in，不能自连，一个 in 端口只能接一根线。relativePos 是相对元件中心的未旋转坐标：普通元件左端 (-44,0) 为 in、右端 (44,0) 为 out；母线/节点用 (-12,0)/(12,0)。rotation 只允许 0/90/180/270。
0b. component.type 用 generator / transformer2 / transformer3 / autotransformer / line / load / bus / reactor / capacitor；母线用 type=bus 的元件或节点表示，电压等级放 properties.voltageKV；题图外部端口用 type=port。
1. 这一轮**只还原题目给出的原始接线图 / 电路图**，不解题、不计算、不写任何变换后的等值参数，也不要给出结论；所有求解目标原样写进 ask。
2. 元件 type 只能是 generator / transformer2 / transformer3 / autotransformer / line / load / bus / reactor / capacitor。母线用节点表示（节点 type=bus、voltageKV 填电压等级），不要在 elements 里再画一条母线元件。
3. 参数只放 params，value 必须是纯数字，不带单位；line 用 length(km)、r(Ω/km)、x(Ω/km)、b(S/km)、uKV(kV)；transformer2/3 用 S(MVA)、Uk(百分数，如 12.5 表示 12.5%)、P0(kW)、I0(百分数)、ratio("220/10.5")；generator 用 S(MVA)、U(kV)、Xd(标幺)。题目没给的参数不要写，更不要猜。
4. from/to 必须是已声明节点的 id；节点 id 用英文字母数字（如 nG、B220、B110），label 用题图上的标号。
5. x/y 是画布坐标（建议范围 0–1200 × 0–800），按题图上的相对位置摆放：元件放在两个节点连线中点附近，节点放在母线/交汇点位置。labelX/labelY 是标注文字的独立坐标；rotation 是元件旋转角（度，0=水平、90=竖直），斜放的线路填对应角度。外部端口节点用 port:true 与 orientation("horizontal"/"vertical")，画布会把端口画成一段横/竖短线。坐标是给用户校对用的，尽量与题图布局一致，用户也可在画布上旋转元件、点「整理摆位」整理。
6. 每个从图片识别出的元件都要写 confidence（0–1）与 candidates（候选标号数组）；有条件时写 source（page 与 box=[x,y,w,h]）。看不清、被遮挡、数值模糊的元件给低置信度，并在 ambiguities 里逐条写 { "question": "……？", "options": ["选项A","选项B"], "about": "元件id" }。
7. 题目明确给了基准值就填 bases（S 为 MVA，uKV 为数组）；没给就写 null。不要自行指定基准。
8. 同一道题里图和文字冲突时以图为主，把冲突写进 ambiguities。
9. 输出必须是能被 JSON.parse 直接解析的单个对象，不要 Markdown 代码块、注释、尾逗号或解释文字。`;

module.exports = {
  id: 'powerSystem',
  label: '电力系统（稳态原图）',
  kind: 'powerSystem',
  description: '还原电力系统接线图：发电机、变压器、线路、母线、负荷；首轮不做计算',
  describeSchema: () => `${SCHEMA}\n\n${RULES}`,
  // 电力系统题不调用 solve：工作台在用户确认原图后走 plugins:transform。
  solve: () => ({ ok: false, errors: ['电力系统题请确认原图后执行等量变换'] }),
};

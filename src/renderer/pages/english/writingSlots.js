// 主题词（替换位）配色：每个挖空一个颜色，正文高光 / 侧栏卡片 / 练习拼写共用同一份映射。
// 顺序取自 template.slots（A、B、U、S、收获、G…），保证同一篇模板每次打开颜色一致。

export const SLOT_PALETTE = [
  "#4f86e8", // 蓝
  "#d99a3d", // 琥珀
  "#43a273", // 绿
  "#a06be0", // 紫
  "#d9636f", // 玫红
  "#2f9fb5", // 青
  "#8a9b3a", // 橄榄
  "#c4719e", // 粉
];

// 金句是整句替换，视觉上不参与「一词一色」的对照，给一个中性色
export const GOLD_SLOT_COLOR = "#7c8aa5";

/** 按模板里出现的顺序收集替换位 key（先 slots 定义，再正文里实际用到的） */
export function slotKeysOf(template) {
  const keys = [];
  const push = (key) => {
    const value = String(key || "").trim();
    if (value && !keys.includes(value)) keys.push(value);
  };
  (template?.slots || []).forEach((slot) => push(typeof slot === "string" ? slot : slot?.key));
  (template?.sentences || []).forEach((sentence) => {
    const found = String(sentence?.advanced || "").match(/【([^】]+)】/g) || [];
    found.forEach((item) => push(item.slice(1, -1)));
  });
  if (!keys.length) Object.keys(template?.demo?.mapping || {}).forEach(push);
  return keys;
}

/** key -> 颜色 */
export function buildSlotColors(template) {
  const colors = {};
  let index = 0;
  slotKeysOf(template).forEach((key) => {
    if (key === "金句") {
      colors[key] = GOLD_SLOT_COLOR;
      return;
    }
    colors[key] = SLOT_PALETTE[index % SLOT_PALETTE.length];
    index += 1;
  });
  return colors;
}

/** 内联 style：把颜色交给 CSS 变量，样式表统一读 --wp-slot */
export function slotStyle(color) {
  return color ? { "--wp-slot": color } : undefined;
}

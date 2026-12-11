/**
 * 讲义里的“配图建议占位”解析。
 *
 * 旧的函数图占位（保持兼容）：
 *   <!--figure:{"mode":"function","var":"x","expr":"sin(x)","caption":"正弦函数图像"}-->
 * 插件图示占位（kind + ir）：
 *   <!--figure:{"kind":"control","ir":{"kind":"control","mode":"bode",...},"caption":"伯德图"}-->
 *   <!--figure:{"kind":"circuit","ir":{"kind":"circuit","elements":[...]},"caption":"等效电路"}-->
 * 编辑器识别到占位后提示用户「生成讲义配图」，确认预览后渲染成图片写入笔记。
 */

export const FIGURE_SLOT_RE = /<!--figure:(\{[\s\S]*?\})-->/g;

const FIGURE_KINDS = new Set(['math', 'control', 'circuit', 'one-line', 'phasor', 'powerSystem']);

export function parseFigureSlots(text) {
  const src = String(text || '');
  const re = new RegExp(FIGURE_SLOT_RE.source, 'g');
  const out = [];
  let match;
  while ((match = re.exec(src))) {
    let parsed = null;
    try {
      parsed = JSON.parse(match[1]);
    } catch {
      parsed = null;
    }
    if (!parsed || typeof parsed !== 'object') continue;
    const source = parsed.ir && typeof parsed.ir === 'object' ? parsed.ir : parsed;
    const kind = String(parsed.kind || source.kind || (source.mode ? 'math' : '')).trim();
    if (!FIGURE_KINDS.has(kind)) continue;
    const caption = String(parsed.caption || source.caption || '');
    if (kind === 'math') {
      const mode = String(source.mode || '').trim();
      const expr = String(source.expr || '').trim();
      if (!mode || !expr) continue;
      out.push({
        raw: match[0],
        ir: {
          kind: 'math',
          mode,
          var: String(source.var || parsed.var || 'x'),
          expr,
          params: source.params && typeof source.params === 'object' ? source.params : {},
          caption,
        },
      });
      continue;
    }
    out.push({ raw: match[0], ir: { ...source, kind, caption } });
  }
  return out;
}

export function hasFigureSlots(text) {
  return parseFigureSlots(text).length > 0;
}

export function replaceFirstSlot(text, raw, replacement) {
  const src = String(text || '');
  const idx = src.indexOf(raw);
  if (idx < 0) return src;
  return src.slice(0, idx) + replacement + src.slice(idx + raw.length);
}
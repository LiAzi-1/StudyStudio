'use strict';
/**
 * 斜杠并列拆卡（纯函数）。
 * 例如 focus = "promote / advance the green economy"
 *   → ["promote the green economy", "advance the green economy"]
 * 规则：按 "/" 切分；最后一段视为「动词(短语) + 共享宾语」，共享宾语回填到前面各段。
 * 短语动词（roll out / carry out 等）按常见小品词识别为两词动词。
 */

const PARTICLES = new Set([
  'out', 'up', 'off', 'on', 'down', 'through', 'over', 'away', 'back', 'forward', 'around', 'about', 'in', 'to', 'for',
]);

function shareTail(lastSegment) {
  const words = String(lastSegment || '').trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return '';
  const verbLen = words.length >= 2 && PARTICLES.has(words[1].toLowerCase()) ? 2 : 1;
  const tail = words.slice(verbLen).join(' ');
  return tail;
}

function splitSlashFocus(focus) {
  const text = String(focus || '').trim();
  if (!text.includes('/')) return [text];
  const parts = text.split('/').map((part) => part.trim()).filter(Boolean);
  if (parts.length < 2) return [text];
  const tail = shareTail(parts[parts.length - 1]);
  const output = [];
  const seen = new Set();
  parts.forEach((part, index) => {
    let variant;
    if (index === parts.length - 1) variant = part;
    else if (tail) variant = `${part} ${tail}`.trim();
    else variant = part;
    const key = variant.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!variant || seen.has(key)) return;
    seen.add(key);
    output.push(variant);
  });
  return output.length ? output : [text];
}

module.exports = { splitSlashFocus, shareTail };
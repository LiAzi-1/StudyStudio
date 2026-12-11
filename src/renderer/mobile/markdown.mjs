/**
 * 移动端轻量 Markdown（ESM）。
 * 只处理阅读场景需要的块：标题 / 列表 / 引用 / 代码块 / 段落；
 * 行内只处理粗体、斜体、行内代码与 http(s) 链接，交给 RichQuestionContent 渲染公式。
 */

export function parseMarkdownBlocks(input) {
  const lines = String(input || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let index = 0;

  const isFence = (line) => /^```/.test(line.trim());
  const isHeading = (line) => /^#{1,3}\s+/.test(line.trim());
  const isQuote = (line) => /^>\s?/.test(line.trim());
  const isUl = (line) => /^[-*+]\s+/.test(line.trim());
  const isOl = (line) => /^\d+[.)]\s+/.test(line.trim());

  while (index < lines.length) {
    const raw = lines[index];
    const trimmed = raw.trim();

    if (!trimmed) {
      index += 1;
      continue;
    }

    if (isFence(raw)) {
      const lang = trimmed.slice(3).trim();
      index += 1;
      const code = [];
      while (index < lines.length && !isFence(lines[index])) {
        code.push(lines[index]);
        index += 1;
      }
      index += 1;
      blocks.push({ type: 'code', lang, text: code.join('\n') });
      continue;
    }

    const heading = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (heading) {
      blocks.push({ type: 'heading', level: heading[1].length, text: heading[2].trim() });
      index += 1;
      continue;
    }

    if (isQuote(raw)) {
      const quote = [];
      while (index < lines.length && isQuote(lines[index])) {
        quote.push(lines[index].trim().replace(/^>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'quote', text: quote.join('\n') });
      continue;
    }

    if (isUl(raw)) {
      const items = [];
      while (index < lines.length && isUl(lines[index])) {
        items.push(lines[index].trim().replace(/^[-*+]\s+/, ''));
        index += 1;
      }
      blocks.push({ type: 'ul', items });
      continue;
    }

    if (isOl(raw)) {
      const items = [];
      while (index < lines.length && isOl(lines[index])) {
        items.push(lines[index].trim().replace(/^\d+[.)]\s+/, ''));
        index += 1;
      }
      blocks.push({ type: 'ol', items });
      continue;
    }

    const paragraph = [];
    while (index < lines.length && lines[index].trim()
      && !isFence(lines[index]) && !isHeading(lines[index]) && !isQuote(lines[index])
      && !isUl(lines[index]) && !isOl(lines[index])) {
      paragraph.push(lines[index]);
      index += 1;
    }
    blocks.push({ type: 'paragraph', text: paragraph.join('\n') });
  }

  return blocks;
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function inlineMarkup(text) {
  let out = escapeHtml(text);
  out = out.replace(/`([^`]+)`/g, '<code>$1</code>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/(^|[\s(])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  out = out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return out;
}
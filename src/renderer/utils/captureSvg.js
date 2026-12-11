/**
 * 把分析工作台里渲染出来的图示（SVG）导出成 PNG dataURL，供存进笔记资产。
 *
 * 分析图由 AnalysisDiagram 用 React 实时画成内联 SVG（颜色多为 var(--x, fallback)），
 * 这里克隆主图、补白底与命名空间后序列化，再用 canvas 栅格化成 PNG。
 */

function svgArea(svg) {
  const vb = svg.viewBox && svg.viewBox.baseVal;
  if (vb && vb.width && vb.height) return vb.width * vb.height;
  try {
    const rect = svg.getBoundingClientRect();
    if (rect && rect.width && rect.height) return rect.width * rect.height;
  } catch {
    /* ignore */
  }
  return 0;
}

/** 取容器里面积最大的 svg 作为主图，避免抓到图例/小图标 */
export function pickMainSvg(container) {
  if (!container) return null;
  // 优先用显式标记的可导出 SVG：方框图等交互画布（ReactFlow）是 DOM，
  // 直接序列化只能拿到连线/背景点，因此另外渲染了一份带 data-export-main 的静态 SVG。
  const preferred = container.querySelector('svg[data-export-main]');
  if (preferred) return preferred;
  const svgs = Array.from(container.querySelectorAll('svg'));
  let best = null;
  let bestArea = -1;
  for (const svg of svgs) {
    const area = svgArea(svg);
    if (area > bestArea) {
      bestArea = area;
      best = svg;
    }
  }
  return best;
}

/**
 * @param {HTMLElement} container 图所在的容器（如 diagramCardRef.current）
 * @param {{ scale?: number, background?: string }} [options]
 * @returns {Promise<string>} PNG dataURL
 */
export async function svgToPngDataUrl(container, { scale = 2, background = '#ffffff' } = {}) {
  const svg = pickMainSvg(container);
  if (!svg) throw new Error('这张图还没有可导出的内容');

  const vb = svg.viewBox && svg.viewBox.baseVal;
  let width = (vb && vb.width) || svg.clientWidth || 640;
  let height = (vb && vb.height) || svg.clientHeight || 420;
  if (!width || !height) {
    const rect = svg.getBoundingClientRect();
    width = rect.width || 640;
    height = rect.height || 420;
  }

  const clone = svg.cloneNode(true);
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));

  // 关键：把「计算后的样式」内联到克隆节点。图的颜色多用 CSS 变量（stroke: var(--ctrl-...)），
  // 脱离页面后这些变量无法解析，曲线会变透明、只剩坐标轴——之前"存进笔记的图是空的"就是这个原因。
  // 逐节点 copy 已解析的颜色/线宽/字体等，栅格化时就能画出曲线。
  try {
    const PROPS = [
      'stroke', 'stroke-width', 'stroke-dasharray', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
      'fill', 'fill-opacity', 'fill-rule', 'opacity', 'color',
      'font-family', 'font-size', 'font-weight', 'font-style', 'text-anchor', 'dominant-baseline', 'letter-spacing',
      'visibility', 'display',
    ];
    const originals = [svg, ...svg.querySelectorAll('*')];
    const clones = [clone, ...clone.querySelectorAll('*')];
    const count = Math.min(originals.length, clones.length);
    for (let i = 0; i < count; i += 1) {
      let cs;
      try { cs = getComputedStyle(originals[i]); } catch { cs = null; }
      if (!cs) continue;
      let inline = '';
      for (const prop of PROPS) {
        let value = '';
        try { value = cs.getPropertyValue(prop); } catch { value = ''; }
        if (value) inline += `${prop}:${value};`;
      }
      if (inline) {
        const prev = clones[i].getAttribute('style');
        clones[i].setAttribute('style', `${prev ? `${prev};` : ''}${inline}`);
      }
    }
  } catch { /* 内联失败则按原样序列化，至少不至于报错 */ }

  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', String((vb && vb.x) || 0));
  bg.setAttribute('y', String((vb && vb.y) || 0));
  bg.setAttribute('width', String(width));
  bg.setAttribute('height', String(height));
  bg.setAttribute('fill', background);
  clone.insertBefore(bg, clone.firstChild);

  const xml = new XMLSerializer().serializeToString(clone);
  const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;

  const img = new Image();
  await new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('图示渲染失败，无法导出'));
    img.src = svgUrl;
  });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/png');
}
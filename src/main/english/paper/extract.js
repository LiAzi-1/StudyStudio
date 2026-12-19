'use strict';
/**
 * 真题卷 / 外刊文章文本抽取：PDF（pdfjs-dist）/ Word（docx 的 word/document.xml）/ TXT。
 * 只负责把文件变成有序段落，不做 OCR；扫描版 PDF 抽不到文字时由上层提示用户。
 * 同时抽取内嵌插图（PDF 位图 / DOCX media），按版面纵向位置锚定到段落之间，
 * 供文章阅读保留原布局（插图位置固定）。
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const { encodePng } = require('./png.js');

function decodeXml(text) {
  return String(text || '')
    .replace(/&#x([0-9a-f]+);/gi, (_m, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tidyParagraph(text) {
  return String(text || '')
    .replace(/\u00ad/g, '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\u3000]+/g, ' ')
    .replace(/[ ]{2,}/g, ' ')
    .trim();
}

/** PDF 换行拼接：行尾连字符且下一行小写开头时恢复成一个词（复合词在连字符处断行则保留连字符），其余情况补空格。 */
function joinPdfLines(lines) {
  let output = '';
  for (const raw of lines) {
    const line = tidyParagraph(raw);
    if (!line) continue;
    if (!output) {
      output = line;
    } else if (/[A-Za-z][-\u00ad]$/.test(output) && /^[a-z]/.test(line)) {
      const lastToken = output.slice(output.lastIndexOf(' ') + 1);
      if (/[A-Za-z]+-[A-Za-z]+[-\u00ad]$/.test(lastToken)) {
        output = `${output}${line}`;
      } else {
        output = `${output.slice(0, -1)}${line}`;
      }
    } else {
      output += ` ${line}`;
    }
  }
  return tidyParagraph(output);
}

function looksLikeHeading(text) {
  const value = String(text || '').trim();
  if (!value || value.length > 42) return false;
  return !/[.!?。！？,，;；:：]$/.test(value);
}

/* ----------------------------- 图片工具 ----------------------------- */

function bufferToDataUrl(buffer, mime) {
  return `data:${mime};base64,${buffer.toString('base64')}`;
}

/** 大图用 Electron nativeImage 压成 JPEG，避免内嵌 data URL 过大；非 Electron 环境原样返回。 */
function shrinkImage(buffer, mime) {
  try {
    // eslint-disable-next-line global-require
    const { nativeImage } = require('electron');
    if (!nativeImage) return { buffer, mime };
    const img = nativeImage.createFromBuffer(buffer);
    if (img.isEmpty()) return { buffer, mime };
    const size = img.getSize();
    if (Math.max(size.width, size.height) <= 1000 && buffer.length <= 400 * 1024) return { buffer, mime };
    const resized = img.resize({ width: Math.min(900, size.width) });
    return { buffer: resized.toJPEG(82), mime: 'image/jpeg' };
  } catch {
    return { buffer, mime };
  }
}

/** 读图片自然尺寸（PNG / GIF / JPEG）；失败返回 0。 */
function imageSize(buffer, ext) {
  try {
    if (ext === 'png' && buffer.length >= 24) {
      return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
    }
    if (ext === 'gif' && buffer.length >= 10) {
      return { width: buffer.readUInt16LE(6), height: buffer.readUInt16LE(8) };
    }
    if ((ext === 'jpg' || ext === 'jpeg') && buffer.length > 4) {
      let offset = 2;
      while (offset + 9 < buffer.length) {
        if (buffer[offset] !== 0xff) { offset += 1; continue; }
        const marker = buffer[offset + 1];
        const length = buffer.readUInt16BE(offset + 2);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { width: buffer.readUInt16BE(offset + 7), height: buffer.readUInt16BE(offset + 5) };
        }
        offset += 2 + length;
      }
    }
  } catch { /* 解析失败按未知尺寸处理 */ }
  return { width: 0, height: 0 };
}

/* ------------------------------- PDF ------------------------------- */

/* 外刊文章模式（options.article）：学术 / 杂志 PDF 常见双栏、首字下沉、页眉页脚、引用编号、
 * 重复页、中文笔记页与乱码文字层；真题卷模式保持原有单栏顺序抽取逻辑不变。 */

const PDF_ARTICLE_HEADER_Y = 0.955; // 页眉基线高于页面高度的该比例
const PDF_ARTICLE_FOOTER_Y = 0.04; // 页脚基线低于页面高度的该比例

/** 去掉 PDF 文字层里的乱码字符（控制符、非字符、康熙部首等字形映射错位产物）。 */
function cleanPdfText(str) {
  let out = '';
  for (const ch of String(str || '')) {
    const code = ch.codePointAt(0);
    if (code < 0x20 && code !== 0x09) continue;
    if (code === 0xfffd || code === 0xfffe || code === 0xffff) continue;
    if (code >= 0x2e80 && code <= 0x2fdf) continue; // 康熙部首 / CJK 部首补充
    if (code >= 0xe000 && code <= 0xf8ff) continue; // 私有区
    out += ch;
  }
  return out;
}

function isRotatedPdfItem(transform) {
  const a = Math.abs(Number(transform?.[0]) || 0);
  const b = Math.abs(Number(transform?.[1]) || 0);
  const c = Math.abs(Number(transform?.[2]) || 0);
  const d = Math.abs(Number(transform?.[3]) || 0);
  return b > a * 0.5 + 1e-6 || c > d * 0.5 + 1e-6;
}

function asciiRatio(text) {
  let total = 0;
  let ascii = 0;
  for (const ch of String(text || '')) {
    if (/\s/.test(ch)) continue;
    total += 1;
    const code = ch.codePointAt(0);
    if (code >= 0x20 && code <= 0x7e) ascii += 1;
  }
  return { total, ascii };
}

function isAllCapsHeading(text) {
  const value = String(text || '').trim();
  if (value.length < 3 || value.length > 90) return false;
  if (!/[A-Z]/.test(value) || /[a-z]/.test(value)) return false;
  return !/[.!?。！？,，;；:：]$/.test(value);
}

function isPdfPhotoCredit(text) {
  return /^(PHOTO|IMAGE|CREDIT|ILLUSTRATION|PHOTOGRAPHY|SOURCE)\s*[:：]/i.test(String(text || '').trim());
}

function normalizeRowKey(text) {
  return String(text || '').toLowerCase().replace(/[^a-z]+/g, '');
}

/** 检测双栏版式：在页面中部找一条竖向空白带，两侧都有足够多的行才算双栏。 */
function detectPdfColumns(items, pageWidth) {
  const wide = items.filter((item) => item.width >= 24);
  if (wide.length < 8) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  for (const item of wide) {
    minX = Math.min(minX, item.x);
    maxX = Math.max(maxX, item.x + item.width);
  }
  const span = maxX - minX;
  if (span < pageWidth * 0.45) return null;
  const center = (minX + maxX) / 2;
  let best = null;
  for (let g = minX + span * 0.35; g <= minX + span * 0.65; g += 1) {
    let left = 0;
    let right = 0;
    for (const item of wide) {
      if (item.x + item.width <= g - 1) left += 1;
      else if (item.x >= g + 1) right += 1;
    }
    const score = Math.min(left, right);
    if (!best || score > best.score || (score === best.score && Math.abs(g - center) < Math.abs(best.g - center))) {
      best = { g, score, left, right };
    }
  }
  if (!best || best.left < 4 || best.right < 4) return null;
  if (best.score < wide.length * 0.18) return null;
  let gutterLeft = -Infinity;
  let gutterRight = Infinity;
  for (const item of wide) {
    if (item.x + item.width <= best.g - 1) gutterLeft = Math.max(gutterLeft, item.x + item.width);
    if (item.x >= best.g + 1) gutterRight = Math.min(gutterRight, item.x);
  }
  if (!(gutterRight - gutterLeft >= 4)) return null;
  return { mid: (gutterLeft + gutterRight) / 2, gutterLeft, gutterRight };
}

/** 按 y 聚行；双栏页在同一基线上把左右两栏切成两段（跨过栏间空白的间隙视为栏分隔）。 */
function groupPdfRows(items, columns) {
  const rawRows = [];
  for (const item of items) {
    let row = null;
    for (const candidate of rawRows) {
      const tol = Math.max(2, Math.max(candidate.height, item.height) * 0.4);
      if (Math.abs(candidate.y - item.y) <= tol) { row = candidate; break; }
    }
    if (!row) {
      row = { y: item.y, height: item.height, items: [] };
      rawRows.push(row);
    }
    row.items.push(item);
    row.height = Math.max(row.height, item.height);
    row.y = Math.max(row.y, item.y);
  }
  const rows = [];
  for (const raw of rawRows) {
    raw.items.sort((a, b) => a.x - b.x);
    const runs = [];
    let current = null;
    let runEnd = -Infinity;
    for (const item of raw.items) {
      if (columns && current && runEnd <= columns.gutterLeft + 2 && item.x >= columns.gutterRight - 2) {
        runs.push(current);
        current = null;
      }
      if (!current) { current = []; runEnd = -Infinity; }
      current.push(item);
      runEnd = Math.max(runEnd, item.x + item.width);
    }
    if (current) runs.push(current);
    for (const run of runs) {
      let text = '';
      let prevEnd = null;
      for (const item of run) {
        if (prevEnd != null && item.x - prevEnd > 0.8 && !/\s$/.test(text) && !/^\s/.test(item.str)) text += ' ';
        text += item.str;
        prevEnd = item.x + item.width;
      }
      text = tidyParagraph(text);
      if (!text) continue;
      const x0 = Math.min(...run.map((it) => it.x));
      const x1 = Math.max(...run.map((it) => it.x + it.width));
      let stream = 'full';
      if (columns) {
        if (x0 < columns.mid - 1 && x1 > columns.mid + 1) stream = 'full';
        else stream = x1 <= columns.mid ? 'left' : 'right';
      }
      rows.push({
        y: Math.max(...run.map((it) => it.y)),
        height: Math.max(...run.map((it) => it.height)),
        x0,
        x1,
        text,
        stream,
      });
    }
  }
  rows.sort((a, b) => b.y - a.y);
  return rows;
}

/** 统计某栏左边界（行首 x0 的众数），跳过被首字下沉字母顶开的行。 */
function columnLeftOf(rows) {
  const counts = new Map();
  for (const row of rows) {
    if (row.dropCapLine) continue;
    const key = Math.round(row.x0);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let colLeft = 0;
  let bestCount = -1;
  for (const [key, count] of counts) {
    if (count > bestCount || (count === bestCount && key < colLeft)) { colLeft = key; bestCount = count; }
  }
  return colLeft;
}

/** 栏内按行距 / 首行缩进 / 全大写小标题聚段。 */
function assemblePdfStreamParagraphs(rows, colLeft) {
  const paragraphs = [];
  let bucket = [];
  let prev = null;
  const flush = () => {
    if (!bucket.length) return;
    paragraphs.push({
      text: tidyParagraph(joinPdfLines(bucket.map((row) => row.text))),
      topY: bucket[0].y,
      height: bucket[0].height,
      x0: Math.min(...bucket.map((row) => row.x0)),
      x1: Math.max(...bucket.map((row) => row.x1)),
    });
    bucket = [];
  };
  for (const row of rows) {
    if (row.repeated) continue;
    const gap = prev ? prev.y - row.y : 0;
    const big = prev ? Math.max(prev.height, row.height) : 0;
    const small = prev ? Math.min(prev.height, row.height) : 0;
    const breakGap = Boolean(prev) && (gap > big * 1.75
      || (gap > small * 1.45 && gap > big * 0.5 && big / Math.max(small, 1) > 1.25));
    const indented = !row.dropCapLine && row.x0 >= colLeft + 4;
    const heading = isAllCapsHeading(row.text);
    if (bucket.length && (breakGap || indented || heading || prev?.heading)) flush();
    bucket.push(row);
    prev = row;
    prev.heading = heading;
  }
  flush();
  return paragraphs;
}

/**
 * 单页布局：剔除页眉页脚 / 旋转文字 / 乱码字符 / 上标引用数字 → 分栏 → 聚行 →
 * 首字下沉字母并回正文首行 → 按栏统计左边界。返回 { columns, streams: { full, left, right: { rows, colLeft } } }。
 */
function layoutPdfArticlePage(rawItems, pageInfo) {
  const items = [];
  for (const item of rawItems) {
    const str = cleanPdfText(item?.str || '');
    if (!str.trim()) continue;
    if (isRotatedPdfItem(item.transform)) continue;
    const x = Number(item.transform?.[4]) || 0;
    const y = Number(item.transform?.[5]) || 0;
    const height = Math.abs(Number(item.transform?.[3])) || Number(item.height) || 12;
    const width = Number(item.width) || 0;
    items.push({ str, x, y, width, height });
  }
  // 正文字号：用较宽文本项的中位数估计，字号明显偏小的项是上标引用 / 脚注标记（且其字形映射常为乱码）
  const heights = items.filter((item) => item.width >= 24).map((item) => item.height).sort((a, b) => a - b);
  const bodyHeight = heights.length ? heights[Math.floor(heights.length / 2)] : 0;
  const sized = bodyHeight > 0 ? items.filter((item) => item.height >= bodyHeight * 0.8) : items;
  const usable = sized.filter((item) => item.y >= pageInfo.height * PDF_ARTICLE_FOOTER_Y && item.y <= pageInfo.height * PDF_ARTICLE_HEADER_Y);
  const columns = detectPdfColumns(usable, pageInfo.width);

  const dropCaps = bodyHeight > 0
    ? usable.filter((item) => /^[A-Z]$/.test(item.str.trim()) && item.height >= bodyHeight * 2 && item.width >= bodyHeight)
    : [];
  const bodyItems = dropCaps.length ? usable.filter((item) => !dropCaps.includes(item)) : usable;
  const allRows = groupPdfRows(bodyItems, columns);
  for (const cap of dropCaps) {
    let capStream = 'full';
    if (columns) {
      if (cap.x + cap.width <= columns.mid) capStream = 'left';
      else if (cap.x >= columns.mid) capStream = 'right';
    }
    const inRange = (row) => row.stream === capStream
      && row.y >= cap.y - 1 && row.y <= cap.y + cap.height * 0.85 && row.x0 >= cap.x + cap.width - 2;
    const target = allRows.filter(inRange).sort((a, b) => b.y - a.y)[0];
    if (!target) continue;
    target.text = `${cap.str.trim()}${target.text}`;
    target.dropCap = true;
    for (const row of allRows) {
      if (inRange(row)) row.dropCapLine = true;
    }
  }
  const streams = { full: [], left: [], right: [] };
  for (const row of allRows) {
    if (!streams[row.stream]) streams[row.stream] = [];
    streams[row.stream].push(row);
  }
  const built = {};
  for (const name of ['full', 'left', 'right']) built[name] = { rows: streams[name], colLeft: columnLeftOf(streams[name]) };
  return { columns, streams: built };
}

/** 把一页的栏内段落按阅读顺序排列（全宽块分隔上下两栏；先左栏后右栏），并标记栏尾段落。 */
function orderPdfPageParagraphs(layout) {
  if (!layout) return [];
  const full = assemblePdfStreamParagraphs(layout.streams.full.rows, layout.streams.full.colLeft)
    .map((para) => ({ ...para, col: 'full' }));
  const left = layout.columns
    ? assemblePdfStreamParagraphs(layout.streams.left.rows, layout.streams.left.colLeft).map((para) => ({ ...para, col: 'left' }))
    : [];
  const right = layout.columns
    ? assemblePdfStreamParagraphs(layout.streams.right.rows, layout.streams.right.colLeft).map((para) => ({ ...para, col: 'right' }))
    : [];
  const ordered = [];
  let li = 0;
  let ri = 0;
  for (const para of full) {
    while (li < left.length && left[li].topY > para.topY) ordered.push(left[li++]);
    while (ri < right.length && right[ri].topY > para.topY) ordered.push(right[ri++]);
    ordered.push(para);
  }
  while (li < left.length) ordered.push(left[li++]);
  while (ri < right.length) ordered.push(right[ri++]);
  ordered.forEach((para, index) => {
    const next = ordered[index + 1];
    para.colEnd = index === ordered.length - 1 || Boolean(next && next.col !== para.col);
  });
  return ordered;
}

/** 同一页文本项按 y 聚成行，再按行距聚成段；返回 { text, topY }（topY 为 PDF 坐标系下段落顶边 y）。 */
function pdfPageParagraphs(items) {
  const lines = [];
  for (const item of items) {
    const str = String(item?.str || '');
    if (!str.trim()) continue;
    const x = Number(item.transform?.[4]) || 0;
    const y = Number(item.transform?.[5]) || 0;
    const height = Math.abs(Number(item.transform?.[3])) || Number(item.height) || 12;
    const width = Number(item.width) || 0;
    let line = lines.find((row) => Math.abs(row.y - y) <= Math.max(2, height * 0.4));
    if (!line) {
      line = { y, height, items: [] };
      lines.push(line);
    }
    line.items.push({ str, x, width });
    line.height = Math.max(line.height, height);
  }

  lines.sort((a, b) => b.y - a.y);
  const rows = lines.map((line) => {
    line.items.sort((a, b) => a.x - b.x);
    let text = '';
    let prevEnd = null;
    for (const item of line.items) {
      if (prevEnd != null && item.x - prevEnd > 0.8 && !/\s$/.test(text) && !/^\s/.test(item.str)) text += ' ';
      text += item.str;
      prevEnd = item.x + item.width;
    }
    return { text: tidyParagraph(text), y: line.y, height: line.height };
  }).filter((row) => row.text);

  const paragraphs = [];
  let bucket = [];
  let bucketTop = null;
  let prev = null;
  for (const row of rows) {
    const gap = prev ? prev.y - row.y : 0;
    const breakByGap = prev && gap > Math.max(prev.height, row.height) * 1.75;
    if (breakByGap && bucket.length) {
      paragraphs.push({ text: joinPdfLines(bucket), topY: bucketTop });
      bucket = [];
      bucketTop = null;
    }
    if (bucketTop == null) bucketTop = row.y;
    bucket.push(row.text);
    prev = row;
  }
  if (bucket.length) paragraphs.push({ text: joinPdfLines(bucket), topY: bucketTop });
  return paragraphs
    .map((para) => ({ text: tidyParagraph(para.text), topY: para.topY }))
    .filter((para) => para.text);
}

function matrixMul(m, n) {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

/** 遍历页面绘制指令，记录位图绘制位置（CTM 决定版面位置与显示尺寸）。 */
function collectPdfImageOps(ops, OPS, pageNo) {
  const { fnArray = [], argsArray = [] } = ops || {};
  const out = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const paintOps = new Set([
    OPS?.paintImageXObject,
    OPS?.paintJpegXObject,
    OPS?.paintImageXObjectRepeat,
  ].filter((value) => value !== undefined));
  for (let i = 0; i < fnArray.length; i += 1) {
    const fn = fnArray[i];
    const args = argsArray[i];
    if (fn === OPS?.save) {
      stack.push(ctm);
    } else if (fn === OPS?.restore) {
      ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    } else if (fn === OPS?.transform && Array.isArray(args) && args.length >= 6) {
      ctm = matrixMul(ctm, args.slice(0, 6));
    } else if (paintOps.has(fn)) {
      const id = args?.[0];
      if (typeof id !== 'string') continue;
      const imgW = Number(args?.[1]) || 0;
      const imgH = Number(args?.[2]) || 0;
      const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [
        ctm[0] * x + ctm[2] * y + ctm[4],
        ctm[1] * x + ctm[3] * y + ctm[5],
      ]);
      const xs = corners.map((corner) => corner[0]);
      const ys = corners.map((corner) => corner[1]);
      const minX = Math.min(...xs);
      const maxX = Math.max(...xs);
      const minY = Math.min(...ys);
      const maxY = Math.max(...ys);
      const dispW = maxX - minX;
      const dispH = maxY - minY;
      if (dispW < 24 || dispH < 24) continue; // 跳过小图标 / 分隔线
      out.push({ pageNo, objId: id, imgW, imgH, dispW, dispH, minX, maxX, topY: maxY, order: out.length });
    }
  }
  return out;
}

function resolvePdfObject(page, id) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (value) => { if (!settled) { settled = true; resolve(value); } };
    try {
      const immediate = page.objs.get(id, done);
      if (immediate) done(immediate);
    } catch { /* 图片对象解析失败则跳过 */ }
    setTimeout(() => done(null), 2500);
  });
}

function imageObjectToPng(obj) {
  if (!obj || !obj.width || !obj.height || !obj.data) return null;
  const w = Number(obj.width);
  const h = Number(obj.height);
  const len = obj.data.length || 0;
  if (Number(obj.kind) === 1) return null; // 1bpp 掩码（线条/装饰）跳过
  let channels = 0;
  if (len >= w * h * 4) channels = 4;
  else if (len >= w * h * 3) channels = 3;
  else if (len >= w * h) channels = 1;
  else return null;
  return encodePng({ width: w, height: h, data: obj.data, channels });
}

/** 真题卷模式：按原有单栏顺序抽取（保持既有行为不变）。 */
async function extractPdfPaper(doc, OPS) {
  const paragraphs = [];
  const items = [];
  const rawImages = [];
  for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
    const page = await doc.getPage(pageNo);
    const content = await page.getTextContent();
    const pageParagraphs = pdfPageParagraphs(content.items || []);
    pageParagraphs.forEach((para, pageIndex) => {
      const text = para.text;
      const item = {
        pageNo,
        pageIndex,
        lineIndex: null,
        inPageFirst: pageIndex === 0,
        inPageLast: pageIndex === pageParagraphs.length - 1,
        rotation: Number(page.rotate) || null,
        topY: para.topY,
      };
      const previous = paragraphs[paragraphs.length - 1] || '';
      const previousItem = items[items.length - 1];
      // 一页末尾没有句末标点、下一页开头也不是标题时，拼回被分页截开的段落。
      const continuesAcrossPage = item.inPageFirst
        && previousItem?.inPageLast
        && previousItem.pageNo !== item.pageNo
        && previous.length > 40
        && !/[.!?。！？:：;；]$/.test(previous)
        && !looksLikeHeading(text);
      if (continuesAcrossPage) {
        paragraphs[paragraphs.length - 1] = joinPdfLines([previous, text]);
        items[items.length - 1] = { ...previousItem, inPageLast: item.inPageLast };
      } else {
        paragraphs.push(text);
        items.push(item);
      }
    });

    // 内嵌插图：按绘制位置还原到段落之间
    try {
      const ops = await page.getOperatorList();
      for (const op of collectPdfImageOps(ops, OPS, pageNo)) {
        const obj = await resolvePdfObject(page, op.objId);
        const png = imageObjectToPng(obj);
        if (!png) continue;
        const shrunk = shrinkImage(png, 'image/png');
        const dataUrl = bufferToDataUrl(shrunk.buffer, shrunk.mime);
        if (dataUrl.length > 2_000_000) continue;
        rawImages.push({
          pageNo,
          topY: op.topY,
          width: Math.round(op.dispW),
          height: Math.round(op.dispH),
          data: dataUrl,
          order: rawImages.length,
        });
      }
    } catch { /* 单页图片解析失败不影响正文抽取 */ }
    page.cleanup();
  }

  // 把图片锚定到「其后第一个段落」之前（按页内纵向位置比较）
  const images = rawImages.map((img) => {
    let insertBefore = paragraphs.length;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (it.pageNo == null) continue;
      if (it.pageNo > img.pageNo || (it.pageNo === img.pageNo && (it.topY ?? -Infinity) < img.topY)) {
        insertBefore = i;
        break;
      }
    }
    return { insertBefore, width: img.width, height: img.height, data: img.data, pageNo: img.pageNo };
  });
  return { kind: 'pdf', pageCount: doc.numPages, paragraphs, items, images };
}

/** 外刊文章模式：双栏阅读顺序、跨栏 / 跨页续段、重复页与页眉页脚过滤、乱码页跳过、插图去重。 */
async function extractPdfArticle(doc, OPS) {
  const pageInfos = [];
  for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
    const page = await doc.getPage(pageNo);
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    pageInfos.push({
      pageNo,
      page,
      width: viewport.width,
      height: viewport.height,
      rotation: Number(page.rotate) || null,
      rawItems: content.items || [],
    });
  }

  // 1) 逐页布局：乱码 / 非英文文字层的页面（例如中文笔记页）整页跳过
  const layouts = [];
  let skippedNonEnglishPages = 0;
  for (const info of pageInfos) {
    const ratio = asciiRatio((info.rawItems || []).map((it) => String(it?.str || '')).join(''));
    if (ratio.total >= 20 && ratio.ascii / ratio.total < 0.8) {
      info.garbled = true;
      skippedNonEnglishPages += 1;
      layouts.push(null);
      continue;
    }
    layouts.push(layoutPdfArticlePage(info.rawItems, info));
  }

  // 2) 跨页重复行（重复页 / 重复页眉）：只保留首次出现的页面
  const firstSeen = new Map();
  for (let p = 0; p < layouts.length; p += 1) {
    const layout = layouts[p];
    if (!layout) continue;
    const pageNo = pageInfos[p].pageNo;
    for (const name of ['full', 'left', 'right']) {
      for (const row of layout.streams[name].rows) {
        const key = normalizeRowKey(row.text);
        if (key.length < 20) continue;
        if (!firstSeen.has(key)) firstSeen.set(key, pageNo);
        else if (firstSeen.get(key) !== pageNo) row.repeated = true;
      }
    }
  }

  // 3) 逐页聚段并按阅读顺序排列（全宽块分隔上下两栏；先左栏后右栏）
  const pageParagraphs = layouts.map((layout) => orderPdfPageParagraphs(layout));

  // 4) 跨栏 / 跨页续段拼接 + 噪声过滤（引用编号、乱码段、图片署名、参考文献截断、重复段）
  const paragraphs = [];
  const items = [];
  const seenParagraphs = new Set();
  let referencesStarted = false;
  for (let p = 0; p < layouts.length; p += 1) {
    const info = pageInfos[p];
    if (info.garbled) continue;
    const list = pageParagraphs[p];
    for (let index = 0; index < list.length; index += 1) {
      const para = list[index];
      let text = tidyParagraph(para.text).replace(/^\d{1,2}\s+(?=[A-Z])/, '');
      if (!text || text.length < 3 || !/[A-Za-z]/.test(text)) continue;
      if (isPdfPhotoCredit(text)) continue;
      if (/^(REFERENCES?( AND NOTES)?|NOTES AND REFERENCES|BIBLIOGRAPHY|WORKS CITED)$/i.test(text)) {
        referencesStarted = true;
        continue;
      }
      if (referencesStarted) continue;
      const key = text.toLowerCase().replace(/\s+/g, ' ');
      if (text.length >= 40 && seenParagraphs.has(key)) continue;
      if (text.length >= 40) seenParagraphs.add(key);
      const item = {
        pageNo: info.pageNo,
        pageIndex: index,
        lineIndex: null,
        inPageFirst: index === 0,
        inPageLast: index === list.length - 1,
        rotation: info.rotation,
        topY: para.topY,
        col: para.col,
        colEnd: Boolean(para.colEnd),
      };
      const previous = paragraphs[paragraphs.length - 1] || '';
      const previousItem = items[items.length - 1];
      const continues = previousItem?.colEnd
        && previous.length > 40
        && !/[.!?。！？:：;；]$/.test(previous)
        && !looksLikeHeading(text);
      if (continues) {
        paragraphs[paragraphs.length - 1] = joinPdfLines([previous, text]);
        items[items.length - 1] = { ...previousItem, inPageLast: item.inPageLast, colEnd: item.colEnd };
      } else {
        paragraphs.push(text);
        items.push(item);
      }
    }
  }

  // 5) 插图：只保留有正文的页面上的图（无文字页多为扫描页 / 笔记截图），同位置重复绘制只留一份
  const textPages = new Set(items.map((it) => it.pageNo).filter((pageNo) => pageNo != null));
  const columnsByPage = new Map();
  layouts.forEach((layout, p) => {
    if (layout) columnsByPage.set(pageInfos[p].pageNo, layout.columns);
  });
  const rawImages = [];
  for (const info of pageInfos) {
    if (!textPages.has(info.pageNo)) { info.page.cleanup(); continue; }
    try {
      const ops = collectPdfImageOps(await info.page.getOperatorList(), OPS, info.pageNo);
      const groups = new Map();
      for (const op of ops) {
        const geomKey = `${Math.round(op.dispW)}x${Math.round(op.dispH)}@${Math.round(op.topY)},${Math.round(op.minX)}`;
        if (!groups.has(geomKey)) groups.set(geomKey, []);
        groups.get(geomKey).push(op);
      }
      const columns = columnsByPage.get(info.pageNo);
      for (const group of groups.values()) {
        let best = null;
        for (const op of group) {
          const obj = await resolvePdfObject(info.page, op.objId);
          const png = imageObjectToPng(obj);
          if (!png) continue;
          const shrunk = shrinkImage(png, 'image/png');
          const dataUrl = bufferToDataUrl(shrunk.buffer, shrunk.mime);
          if (dataUrl.length > 2_000_000) continue;
          if (!best || dataUrl.length > best.dataUrl.length) best = { op, dataUrl };
        }
        if (!best) continue;
        const { op, dataUrl } = best;
        let col = 'full';
        if (columns) {
          const spans = op.minX < columns.mid - 1 && op.maxX > columns.mid + 1;
          if (!spans) col = (op.minX + op.maxX) / 2 < columns.mid ? 'left' : 'right';
        }
        rawImages.push({
          pageNo: info.pageNo,
          topY: op.topY,
          col,
          width: Math.round(op.dispW),
          height: Math.round(op.dispH),
          data: dataUrl,
          order: rawImages.length,
        });
      }
    } catch { /* 单页图片解析失败不影响正文抽取 */ }
    info.page.cleanup();
  }
  const images = rawImages.map((img) => {
    let insertBefore = paragraphs.length;
    for (let i = 0; i < items.length; i += 1) {
      const it = items[i];
      if (it.pageNo == null) continue;
      if (it.pageNo > img.pageNo) { insertBefore = i; break; }
      if (it.pageNo !== img.pageNo) continue;
      if ((it.topY ?? -Infinity) >= img.topY) continue;
      if (img.col !== 'full' && it.col !== img.col) continue;
      insertBefore = i;
      break;
    }
    return { insertBefore, width: img.width, height: img.height, data: img.data, pageNo: img.pageNo };
  });
  return { kind: 'pdf', pageCount: doc.numPages, paragraphs, items, images, skippedNonEnglishPages };
}

async function extractPdf(filePath, options = {}) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const OPS = pdfjs.OPS || {};
  const data = new Uint8Array(fs.readFileSync(filePath));
  const doc = await pdfjs.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise;
  try {
    return await (options.article ? extractPdfArticle(doc, OPS) : extractPdfPaper(doc, OPS));
  } finally {
    await doc.destroy().catch(() => {});
  }
}

/* ------------------------------- DOCX ------------------------------ */

function docxRels(zip) {
  const map = new Map();
  const entry = zip.getEntry('word/_rels/document.xml.rels');
  if (!entry) return map;
  const xml = zip.readAsText(entry);
  const tagRe = /<Relationship\b[^>]*>/g;
  let tag;
  while ((tag = tagRe.exec(xml))) {
    const id = (tag[0].match(/\bId="([^"]+)"/) || [])[1];
    const target = (tag[0].match(/\bTarget="([^"]+)"/) || [])[1];
    if (id && target) map.set(id, target);
  }
  return map;
}

function readDocxImage(zip, target) {
  const clean = String(target || '').replace(/^\/+/, '');
  const ext = path.extname(clean).toLowerCase().replace('.', '');
  const mimeMap = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
  const mime = mimeMap[ext];
  if (!mime) return null;
  const candidates = clean.startsWith('word/') ? [clean] : [`word/${clean.replace(/^\.\.\//, '')}`, clean];
  let entry = null;
  for (const name of candidates) {
    entry = zip.getEntry(name);
    if (entry) break;
  }
  if (!entry) return null;
  const raw = zip.readFile(entry);
  if (!raw || raw.length < 200) return null;
  const size = imageSize(raw, ext);
  if (size.width && size.height && (size.width < 40 || size.height < 40)) return null; // 跳过小图标
  const shrunk = shrinkImage(raw, mime);
  const data = bufferToDataUrl(shrunk.buffer, shrunk.mime);
  if (data.length > 2_000_000) return null;
  return { width: size.width, height: size.height, data };
}

function extractDocx(filePath) {
  const zip = new AdmZip(filePath);
  const entry = zip.getEntry('word/document.xml');
  if (!entry) throw new Error('不是有效的 Word 文档（缺少 word/document.xml）');
  const xml = zip.readAsText(entry);
  const rels = docxRels(zip);
  const paragraphs = [];
  const headings = [];
  const images = [];

  // 先抽取表格行（答案卷常以表格排版：题号|答案|解析），单元格用制表符连接，再从正文移除表格节点避免重复
  const tableRows = [];
  const body = xml.replace(/<w:tbl\b[\s\S]*?<\/w:tbl>/g, (tblBlock) => {
    const trRe = /<w:tr\b[^>]*>([\s\S]*?)<\/w:tr>/g;
    let tr;
    while ((tr = trRe.exec(tblBlock))) {
      const cells = [];
      const tcRe = /<w:tc\b[^>]*>([\s\S]*?)<\/w:tc>/g;
      let tc;
      while ((tc = tcRe.exec(tr[1]))) {
        let cell = '';
        const runRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
        let run;
        while ((run = runRe.exec(tc[1]))) cell += decodeXml(run[1]);
        cells.push(tidyParagraph(cell));
      }
      if (cells.some((c) => c)) tableRows.push(cells.join('\t'));
    }
    return '';
  });

  const paraRe = /<w:p\b[^>]*>([\s\S]*?)<\/w:p>/g;
  let match;
  while ((match = paraRe.exec(body))) {
    const opening = match[0].slice(0, match[0].indexOf('>') + 1);
    const inner = match[1]
      .replace(/<w:tab\b[^>]*\/>/g, ' ')
      .replace(/<w:br\b[^>]*\/>/g, ' ')
      .replace(/<w:cr\b[^>]*\/>/g, ' ');
    // 段落内嵌图片（DrawingML / VML）
    const embeds = [];
    const embedRe = /<a:blip\b[^>]*\br:embed="([^"]+)"|<v:imagedata\b[^>]*\br:id="([^"]+)"/g;
    let em;
    while ((em = embedRe.exec(inner))) embeds.push(em[1] || em[2]);
    let text = '';
    const runRe = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g;
    let run;
    while ((run = runRe.exec(inner))) text += decodeXml(run[1]);
    text = tidyParagraph(text);
    if (text) {
      paragraphs.push(text);
      headings.push(/<w:pStyle\b[^>]*w:val\s*=\s*["'](?:Heading[1-9]|Title|Subtitle|标题\s*[1-9]?|标题|副标题)["']/i.test(opening)
        || looksLikeHeading(text));
    }
    if (embeds.length) {
      const insertBefore = text ? paragraphs.length - 1 : paragraphs.length;
      for (const rid of embeds) {
        const target = rels.get(rid);
        if (!target) continue;
        const figure = readDocxImage(zip, target);
        if (figure) images.push({ insertBefore, ...figure });
      }
    }
  }
  // 表格行作为段落追加（题号/答案/解析以制表符分隔）
  for (const row of tableRows) {
    paragraphs.push(row);
    headings.push(false);
  }
  const items = paragraphs.map((_, index) => ({
    pageNo: null,
    pageIndex: index,
    lineIndex: null,
    inPageFirst: false,
    inPageLast: false,
    rotation: null,
  }));
  return { kind: 'docx', pageCount: null, paragraphs, headings, items, images };
}

/* -------------------------------- TXT ------------------------------ */

function extractTxt(filePath) {
  const raw = fs.readFileSync(filePath);
  let text = raw.toString('utf8');
  if (text.includes('\ufffd')) {
    // Windows 常见 GBK：Node 没有内置解码器，尽量用 latin1 保住可读字符之外的部分
    text = raw.toString('latin1');
  }
  const paragraphs = text
    .split(/\r?\n\s*\r?\n/)
    .flatMap((block) => (block.trim() ? [block] : []))
    .flatMap((block) => (block.includes('\n') && block.length > 600 ? block.split(/\r?\n/) : [block]))
    .map(tidyParagraph)
    .filter(Boolean);
  const items = paragraphs.map((_, index) => ({
    pageNo: null,
    pageIndex: index,
    lineIndex: null,
    inPageFirst: false,
    inPageLast: false,
    rotation: null,
  }));
  return { kind: 'txt', pageCount: null, paragraphs, items, images: [] };
}

/* ------------------------------- 入口 ------------------------------ */

/**
 * @param {string} filePath
 * @param {{ article?: boolean }} [options] article=true 时按外刊文章模式解析 PDF（双栏顺序、过滤页眉页脚 / 乱码页 / 重复页）
 */
async function extractPaper(filePath, options = {}) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('文件不存在');
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  if (ext === 'pdf') {
    const result = await extractPdf(filePath, options);
    return { ...result, title: path.basename(filePath, path.extname(filePath)), headings: result.headings || markHeadings(result.paragraphs) };
  }
  if (ext === 'docx') {
    const result = extractDocx(filePath);
    return { ...result, title: path.basename(filePath, path.extname(filePath)), headings: result.headings || markHeadings(result.paragraphs) };
  }
  if (ext === 'txt' || ext === 'md') {
    const result = extractTxt(filePath);
    return { ...result, title: path.basename(filePath, path.extname(filePath)), headings: result.headings || markHeadings(result.paragraphs) };
  }
  throw new Error('暂不支持该文件类型，请选择 PDF、Word(.docx) 或 TXT');
}

function markHeadings(paragraphs) {
  return paragraphs.map((text) => looksLikeHeading(text));
}

module.exports = {
  extractPaper,
  extractPdf,
  extractDocx,
  extractTxt,
  joinPdfLines,
  imageSize,
  bufferToDataUrl,
  shrinkImage,
  layoutPdfArticlePage,
  orderPdfPageParagraphs,
};

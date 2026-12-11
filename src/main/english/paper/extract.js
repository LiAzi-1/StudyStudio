'use strict';
/**
 * 真题卷文本抽取：PDF（pdfjs-dist）/ Word（docx 的 word/document.xml）/ TXT。
 * 只负责把文件变成有序段落，不做 OCR；扫描版 PDF 抽不到文字时由上层提示用户。
 */
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');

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

/** PDF 换行拼接：行尾连字符且下一行小写开头时恢复成一个词，其余情况补空格。 */
function joinPdfLines(lines) {
  let output = '';
  for (const raw of lines) {
    const line = tidyParagraph(raw);
    if (!line) continue;
    if (!output) {
      output = line;
    } else if (/[A-Za-z][-\u00ad]$/.test(output) && /^[a-z]/.test(line)) {
      output = `${output.slice(0, -1)}${line}`;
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

/* ------------------------------- PDF ------------------------------- */

/** 同一页文本项按 y 聚成行，再按行距聚成段 */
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
  let prev = null;
  for (const row of rows) {
    const gap = prev ? prev.y - row.y : 0;
    const breakByGap = prev && gap > Math.max(prev.height, row.height) * 1.75;
    if (breakByGap && bucket.length) {
      paragraphs.push(joinPdfLines(bucket));
      bucket = [];
    }
    bucket.push(row.text);
    prev = row;
  }
  if (bucket.length) paragraphs.push(joinPdfLines(bucket));
  return paragraphs.map(tidyParagraph).filter(Boolean);
}

async function extractPdf(filePath) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(filePath));
  const doc = await pdfjs.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    useSystemFonts: true,
  }).promise;
  const paragraphs = [];
  const items = [];
  try {
    for (let pageNo = 1; pageNo <= doc.numPages; pageNo += 1) {
      const page = await doc.getPage(pageNo);
      const content = await page.getTextContent();
      const pageParagraphs = pdfPageParagraphs(content.items || []);
      pageParagraphs.forEach((text, pageIndex) => {
        const item = {
          pageNo,
          pageIndex,
          lineIndex: null,
          inPageFirst: pageIndex === 0,
          inPageLast: pageIndex === pageParagraphs.length - 1,
          rotation: Number(page.rotate) || null,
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
      page.cleanup();
    }
  } finally {
    await doc.destroy().catch(() => {});
  }
  return { kind: 'pdf', pageCount: doc.numPages, paragraphs, items };
}

/* ------------------------------- DOCX ------------------------------ */

function extractDocx(filePath) {
  const zip = new AdmZip(filePath);
  const entry = zip.getEntry('word/document.xml');
  if (!entry) throw new Error('不是有效的 Word 文档（缺少 word/document.xml）');
  const xml = zip.readAsText(entry);
  const paragraphs = [];
  const headings = [];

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
  return { kind: 'docx', pageCount: null, paragraphs, headings, items };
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
  return { kind: 'txt', pageCount: null, paragraphs, items };
}

/* ------------------------------- 入口 ------------------------------ */

async function extractPaper(filePath) {
  if (!filePath || !fs.existsSync(filePath)) throw new Error('文件不存在');
  const ext = path.extname(filePath).toLowerCase().replace('.', '');
  if (ext === 'pdf') {
    const result = await extractPdf(filePath);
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

module.exports = { extractPaper, extractPdf, extractDocx, extractTxt, joinPdfLines };

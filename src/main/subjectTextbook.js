/**
 * 教材解析流水线（主进程）
 *
 * 用户上传教材 → 渲染层逐页取文本/识图 → 这里负责逐页落盘、生成知识清单
 * （写进笔记库 / Obsidian）、把课本例题与习题提取进题库。
 *
 * 每一步独立成函数，渲染层串行/并发调用并展示进度；任何一步失败都能重试，
 * 逐页结果先落盘，中断后重新上传同一本书可以接着上次的页码继续。
 */

const fs = require('fs');
const path = require('path');
const aiService = require('./ai/index.js');
const subjectManager = require('./subjectManager.js');
const materialManager = require('./materialManager.js');
const knowledgeInventory = require('./knowledgeInventory.js');
const { normalizeMath } = require('../shared/mathStyle.js');
const { repairGhostText } = require('./textRepair.js');

/** 教材文本疑似损坏（幽灵文字层 / Tofu）时，返回给用户的可执行提示 */
function corruptTextMessage(quality, action) {
  const pct = quality.topShare ? ` 占正文约 ${Math.round(quality.topShare * 100)}%` : '';
  const ghost = quality.topChar ? `（检测到大量重复乱码字符「${quality.topChar}」${pct}）` : '';
  const where = action === 'inventory' ? '无法生成知识清单' : '无法提取题目写入题库';
  return `教材文本疑似损坏/乱码${ghost}，${where}。请到「科目」页点击「重新解析」重跑，或到「资料管理」重新上传一份清晰版主教材 PDF（避免从带隐藏文字层的扫描件直接转 PDF）。`;
}

const PAGE_FILE_RE = /^页-(\d+)\.md$/;
const META_FILE = '解析进度.json';
const PAGE_DIR_NAME = '教材';

/* ------------------------------------------------------------------ 逐页落盘 */

function textbookDir(subjectId) {
  const dir = subjectManager.getSubjectDir(subjectId);
  if (!dir) throw new Error('科目不存在');
  const pageDir = path.join(dir, PAGE_DIR_NAME);
  fs.mkdirSync(pageDir, { recursive: true });
  return pageDir;
}

function emptyMeta() {
  return { fileName: null, pages: [], total: 0, status: null, error: null, updatedAt: null, noteId: null };
}

function readParseMeta(subjectId) {
  try {
    const file = path.join(textbookDir(subjectId), META_FILE);
    if (!fs.existsSync(file)) return emptyMeta();
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return {
      fileName: parsed.fileName || null,
      pages: Array.isArray(parsed.pages) ? parsed.pages.map((n) => Number(n)).filter((n) => n > 0) : [],
      total: Number(parsed.total) || 0,
      status: parsed.status || null,
      error: parsed.error || null,
      updatedAt: parsed.updatedAt || null,
      // 分批解析时用来原地更新知识清单笔记，别让 noteId 在读写之间丢掉
      noteId: parsed.noteId || null,
    };
  } catch (error) {
    console.warn('[Subjects] 读取解析进度失败:', error?.message || error);
    return emptyMeta();
  }
}

function writeParseMeta(subjectId, patch = {}) {
  try {
    const dir = textbookDir(subjectId);
    const next = { ...readParseMeta(subjectId), ...patch, updatedAt: new Date().toISOString() };
    fs.writeFileSync(path.join(dir, META_FILE), JSON.stringify(next, null, 2), 'utf8');
    return next;
  } catch (error) {
    console.warn('[Subjects] 写入解析进度失败:', error?.message || error);
    return null;
  }
}

/** 扫描已落盘的页码，meta 丢了也能从文件名恢复 */
function readPageFiles(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((name) => PAGE_FILE_RE.test(name));
  } catch {
    return [];
  }
  return files
    .map((name) => ({
      page: Number(name.match(PAGE_FILE_RE)[1]),
      markdown: fs.readFileSync(path.join(dir, name), 'utf8'),
    }))
    .sort((a, b) => a.page - b.page);
}

function clearPageFiles(dir) {
  let files = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of files) {
    if (PAGE_FILE_RE.test(name) || name === META_FILE) {
      try {
        fs.unlinkSync(path.join(dir, name));
      } catch (error) {
        console.warn('[Subjects] 清理旧页失败:', name, error?.message || error);
      }
    }
  }
}

/**
 * 单页结果落盘：subjects/<id>/教材/页-0001.md
 * 换教材（文件名不同）时清空旧页，避免两本书的转写混进同一份全文。
 */
function saveTextbookPage({ subjectId, page, markdown, source = 'vision', fileName, total } = {}) {
  const subject = subjectManager.getSubject(subjectId);
  if (!subject) throw new Error('科目不存在');
  const pageNo = Number(page);
  if (!Number.isFinite(pageNo) || pageNo <= 0) throw new Error('页码不合法');

  const dir = textbookDir(subjectId);
  const meta = readParseMeta(subjectId);
  if (fileName && meta.fileName && meta.fileName !== fileName) {
    clearPageFiles(dir);
    meta.pages = [];
  }

  const label = source === 'text' ? 'PDF 文字层' : 'AI 识图';
  // MinerU 本地解析与 API 识图的产物都可能带「幽灵文字层」（每个字之间夹一个乱码字）；
  // 落盘前统一剔除，让教材全文、知识清单、题目提取、助教检索共用一份干净正文
  const cleaned = repairGhostText(String(markdown || '')).text;
  // 逐页转写会喂给知识清单模型，也会随笔记同步进 Obsidian，公式先统一成 MathJax 写法
  const pageBody = normalizeMath(cleaned.trim()).text;
  const body = `<!-- 第 ${pageNo} 页 · ${label} -->\n\n${pageBody}\n`;
  fs.writeFileSync(path.join(dir, `页-${String(pageNo).padStart(4, '0')}.md`), body, 'utf8');

  const pages = new Set(meta.pages);
  pages.add(pageNo);
  writeParseMeta(subjectId, {
    fileName: fileName || meta.fileName,
    pages: [...pages].sort((a, b) => a - b),
    total: Number(total) || meta.total || 0,
    status: 'parsing',
    error: null,
  });
  return { page: pageNo, saved: pages.size };
}

/** 断点续传：返回已完成的页码与上次的教材文件名 */
function getTextbookProgress(subjectId) {
  const subject = subjectManager.getSubject(subjectId);
  if (!subject) return { pages: [], fileName: null, total: 0, status: 'none' };
  const dir = textbookDir(subjectId);
  const meta = readParseMeta(subjectId);
  const fromFiles = readPageFiles(dir).map((item) => item.page);
  // 新版会把每页原图也落盘；只有「正文 + 页图」都齐的页才算真正可续传，
  // 否则题目会缺配图。旧版本解析过的页在这里会被判为待补跑。
  let figurePages = [];
  try {
    const figures = require('./textbookFigures.js').loadIndex(subjectId);
    if (!figures.fileName || figures.fileName === (meta.fileName || subject.textbookName || '')) {
      figurePages = figures.pageImages.map((item) => Number(item.page)).filter((n) => n > 0);
    }
  } catch { /* 索引不存在就当全部待补 */ }
  return {
    pages: fromFiles.length ? fromFiles : meta.pages,
    figurePages,
    fileName: meta.fileName || subject.textbookName || null,
    total: meta.total || 0,
    status: meta.status || subject.textbookStatus || 'none',
  };
}

/* ------------------------------------------------------------------ 全文落盘 */

/** 拼接逐页结果 → 教材/教材全文.md，状态置 ready */
function saveTranscription({ subjectId, pages, fileName, totalPages } = {}) {
  const subject = subjectManager.getSubject(subjectId);
  if (!subject) throw new Error('科目不存在');

  const dir = textbookDir(subjectId);
  let list = readPageFiles(dir);

  // 兼容旧调用：没有逐页文件时，用渲染层传来的 pages 补写一份
  if (!list.length) {
    const incoming = (Array.isArray(pages) ? pages : [])
      .filter((page) => page && String(page.markdown || '').trim())
      .sort((a, b) => (Number(a.page) || 0) - (Number(b.page) || 0));
    if (!incoming.length) throw new Error('没有可保存的转写内容');
    for (const page of incoming) {
      saveTextbookPage({
        subjectId,
        page: page.page,
        markdown: page.markdown,
        source: page.source || 'vision',
        fileName,
        total: totalPages,
      });
    }
    list = readPageFiles(dir);
  }

  if (!list.length) throw new Error('没有可保存的转写内容');

  const composed = [
    `# ${subject.name} · 教材全文`,
    '',
    `> 来源：${fileName || subject.textbookName || '用户上传教材'}，共 ${list.length} 页转写。`,
    '> 数字版页面直接取 PDF 文字层，扫描页由 AI 识图；个别页面可能识别不全，知识清单中的「范围待核」条目请对照原文核对。',
    list.map((page) => `\n\n<!-- 第 ${page.page} 页 -->\n\n${String(page.markdown).trim()}`).join(''),
  ].join('');

  // 兼容早期版本落下的页文件（落盘前没做幽灵字符修复）：汇总时再修一次，
  // 保证「教材全文.md」始终是干净正文
  const repair = repairGhostText(composed);
  if (repair.repaired) {
    console.warn(`[subjectTextbook] 教材汇总检测到幽灵文字层，已剔除乱码字符「${repair.ghostChar}」共 ${repair.removed} 处`);
  }
  const markdown = repair.text;

  const resolvedName = fileName || subject.textbookName || '';
  subjectManager.saveSubject({
    id: subject.id,
    textbookStatus: 'ready',
    textbookName: resolvedName,
    textbookPages: list.length,
  });
  subjectManager.writeSubjectTextbook(subject.id, resolvedName, markdown, list.length);
  writeParseMeta(subjectId, { fileName: resolvedName, total: Number(totalPages) || list.length, status: 'ready', error: null });

  return { pages: list.length, chars: markdown.length };
}

/**
 * 解析失败原因里可能带 MinerU 服务日志尾部（关键 traceback 在最后几行），
 * 不能直接截到 300 字符。超长时保留开头结论 + 结尾日志，中间省略。
 */
function compactErrorText(reason, max = 6000) {
  const text = String(reason || '解析中断').trim() || '解析中断';
  if (text.length <= max) return text;
  const headLen = 1200;
  const tailLen = max - headLen;
  const omitted = text.length - headLen - tailLen;
  return `${text.slice(0, headLen)}\n…（中间省略 ${omitted} 字符）…\n${text.slice(-tailLen)}`;
}

/** 解析失败 / 取消：状态落成 failed，卡片上可以直接重试，不会再永远停在「解析中」 */
function markTextbookFailed(subjectId, reason) {
  const subject = subjectManager.getSubject(subjectId);
  if (!subject) return { success: false };
  subjectManager.saveSubject({ id: subjectId, textbookStatus: 'failed' });
  writeParseMeta(subjectId, { status: 'failed', error: compactErrorText(reason) });
  return { success: true };
}

/** 清空解析结果，回到未上传状态 */
function resetTextbook(subjectId) {
  const subject = subjectManager.getSubject(subjectId);
  if (!subject) return { success: false };
  const dir = textbookDir(subjectId);
  clearPageFiles(dir);
  try {
    const full = path.join(dir, '教材全文.md');
    if (fs.existsSync(full)) fs.unlinkSync(full);
  } catch (error) {
    console.warn('[Subjects] 清理教材全文失败:', error?.message || error);
  }
  subjectManager.saveSubject({ id: subjectId, textbookStatus: 'none', textbookPages: 0 });
  return { success: true };
}

/* ------------------------------------------------------------------ 知识清单 */

/**
 * 生成 / 更新知识清单：按章节结构逐章分批交给 knowledgeInventory。
 *
 * 旧实现把教材截成「前 42,000 + 后 18,000 字符」一次性生成整篇 Markdown，
 * 已在 knowledgeInventory 中替换为分章分批 + 代码汇总，这里只保留兼容入口。
 */
async function generateKnowledgeInventory(options = {}) {
  const result = await knowledgeInventory.generateKnowledgeInventory(options);
  if (result?.noteId) writeParseMeta(options.subjectId, { noteId: result.noteId });
  return result;
}

/* ------------------------------------------------------------------ 题目提取 */

/**
 * 按标题块切分教材文本，每块独立提取题目，块太大再按长度硬切。
 * 用累计长度而不是每行 join 一次，避免长教材上的 O(n²) 开销。
 */
function splitTextbookChunks(text, targetChars = 6000) {
  const source = String(text || '');
  const lines = source.split('\n');
  const blocks = [];
  let current = [];
  let currentLength = 0;

  const flush = () => {
    if (current.length) blocks.push(current.join('\n'));
    current = [];
    currentLength = 0;
  };

  for (const line of lines) {
    // 一级/二级标题是天然分界
    if (/^#{1,2}\s/.test(line) && currentLength > targetChars * 0.5) {
      flush();
    }
    current.push(line);
    currentLength += line.length + 1;
    if (currentLength >= targetChars) flush();
  }
  flush();

  // 超长块硬切
  const chunks = [];
  for (const block of blocks) {
    if (block.length <= targetChars * 1.8) {
      chunks.push(block);
      continue;
    }
    for (let offset = 0; offset < block.length; offset += targetChars) {
      chunks.push(block.slice(offset, offset + targetChars));
    }
  }
  return chunks.filter((chunk) => /\S/.test(chunk));
}

/** 只有带「例题 / 习题 / 思考题」标记的段落才值得调模型提取题目 */
const EXERCISE_MARKER = /(例\s*\d|例题|习题|练习|思考题|作业题|自测题|复习题|题\s*\d+\s*[.．、])/;

function hasExerciseMarker(chunk) {
  return EXERCISE_MARKER.test(chunk);
}

function withTimeout(promise, ms, label = '请求') {
  let timer = null;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label}超时（${Math.round(ms / 1000)} 秒）`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** 页范围筛选：按章节从教材/资料提取题目时，只把落在指定页码内的块送给模型 */
function chunkPageSpan(chunk) {
  const pages = [...String(chunk).matchAll(/<!--\s*第\s*(\d+)\s*页/g)].map((match) => Number(match[1]));
  if (!pages.length) return null;
  return { from: Math.min(...pages), to: Math.max(...pages) };
}

function filterChunksByPages(chunks, pages) {
  const from = Number(pages?.from) || 0;
  const to = Number(pages?.to) || 0;
  if (!from && !to) return chunks;
  const low = from || 1;
  const high = to || Number.MAX_SAFE_INTEGER;
  return chunks.filter((chunk) => {
    const span = chunkPageSpan(chunk);
    return Boolean(span) && span.to >= low && span.from <= high;
  });
}

/* ------------------------------------------------------- 按题号定位（2-19） */

/** 题号归一化：2‑19 / 2.19 / 第2章第19题 → 2-19 */
function normalizeQuestionNo(value) {
  try {
    return require('./materialContext.js').questionRefs(String(value || ''))[0] || '';
  } catch {
    return '';
  }
}

/**
 * 按「题干开头的题号行」定位页码。
 * 「图2-19」「式(2-19)」这类引用不算，否则会定位到正文插图所在页而不是习题页。
 */
function findQuestionPage(markdown, questionNo) {
  const no = normalizeQuestionNo(questionNo);
  if (!no) return null;
  const [chapter, number] = no.split('-');
  const lineRe = new RegExp(`^[\\s>*_#·-]*${chapter}\\s*[-‑–—‐－.．]\\s*${number}(?!\\d)`, 'm');
  const inlineRe = new RegExp(`^[\\s>*_#·-]*(?:习题|例题|作业|题)\\s*[：:，,]?\\s*${chapter}\\s*[-‑–—‐－.．]\\s*${number}(?!\\d)`, 'm');
  const parts = String(markdown || '').split(/<!--\s*第\s*(\d+)\s*页[^>]*-->/);
  let page = 0;
  let inlinePage = 0;
  for (let index = 0; index < parts.length; index += 1) {
    if (index % 2 === 1) {
      page = Number(parts[index]) || page;
      continue;
    }
    const body = parts[index] || '';
    if (lineRe.test(body)) return page;
    if (!inlinePage && inlineRe.test(body)) inlinePage = page;
  }
  return inlinePage || null;
}

/** 取某一页正文（全文里同一页可能有重复标记，合并即可） */
function readPageText(markdown, targetPage) {
  const parts = String(markdown || '').split(/<!--\s*第\s*(\d+)\s*页[^>]*-->/);
  let page = 0;
  let text = '';
  for (let index = 0; index < parts.length; index += 1) {
    if (index % 2 === 1) {
      page = Number(parts[index]) || page;
      continue;
    }
    if (page === Number(targetPage)) text += parts[index] || '';
  }
  return text.trim();
}

/** 从目标题号行切到下一道题号行：只把这题交给模型，避免同页其它题被一起导入 */
function sliceQuestionText(pageText, questionNo) {
  const no = normalizeQuestionNo(questionNo);
  const source = String(pageText || '');
  if (!no) return source;
  const [chapter, number] = no.split('-');
  const headRe = new RegExp(`^[\\s>*_#·-]*${chapter}\\s*[-‑–—‐－.．]\\s*${number}(?!\\d)`, 'm');
  const head = headRe.exec(source);
  if (!head) return '';
  const lines = source.slice(head.index).split('\n');
  // head 可能从换行符开始（^ 在 m 模式下命中行首）：去掉前置空行，保证 lines[0] 是题号行
  while (lines.length && !lines[0].trim()) lines.shift();
  const nextRe = /^\s*[#>*_·-]*(\d{1,2})\s*[-‑–—‐－.．]\s*(\d{1,3})(?!\d)/;
  let end = lines.length;
  for (let index = 1; index < lines.length; index += 1) {
    if (nextRe.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(0, end).join('\n').trim();
}

/** OCR 转写截断：括号未闭合，或以逗号/分号/冒号/开括号收尾 */
function looksTruncated(text) {
  const source = String(text || '').trim();
  if (!source) return false;
  const open = (source.match(/[（(]/g) || []).length;
  const close = (source.match(/[）)]/g) || []).length;
  return open > close || /[，,、；;：:（(]\s*$/.test(source);
}

/** 题号对应的教材裁图：图注通常是「图2-29题2-19图」 */
function findQuestionFigure(subjectId, page, questionNo) {
  const no = normalizeQuestionNo(questionNo);
  if (!no || !page) return null;
  try {
    const figures = require('./textbookFigures.js').loadIndex(subjectId).figures || [];
    const onPage = figures.filter((figure) => Number(figure.page) === Number(page));
    const captionMatch = onPage.find((figure) => {
      const caption = String(figure.caption || '');
      return caption.includes(`题${no}图`) || caption.includes(`题 ${no} 图`);
    });
    return captionMatch || (onPage.length === 1 ? onPage[0] : null);
  } catch {
    return null;
  }
}

/**
 * 从教材/补充资料提取例题与习题进题库。
 * 有主教材时按主教材走；没有主教材时读全部已就绪的补充资料（可传 materialIds 限定）。
 * 只处理带题目标记的段落，多段并发（默认 2 路）调用现有文本识题管线，最后合并入一份试卷。
 */
async function generateTextbookQuestions({ subjectId, settings, signal, onProgress, concurrency = 2, timeoutMs = 180000, budgetMs = 10 * 60 * 1000, pages = null, title = '', paperId: appendPaperId = null, dryRun = false, materialIds = [], questionNo = '' } = {}) {
  const subject = subjectManager.getSubject(subjectId);
  if (!subject) throw new Error('科目不存在');

  const dir = subjectManager.getSubjectDir(subjectId);
  const textbookFile = path.join(dir, PAGE_DIR_NAME, '教材全文.md');
  const hasPrimary = fs.existsSync(textbookFile);

  // 来源选择：主教材优先；没有主教材时从补充资料里摘题
  const sources = [];
  let sourceMaterials = [];
  if (hasPrimary) {
    sources.push({ name: '', markdown: fs.readFileSync(textbookFile, 'utf8'), fromTextbook: true });
  } else {
    const index = materialManager.listMaterials(subjectId);
    const wanted = (Array.isArray(materialIds) ? materialIds : [])
      .map((id) => String(id || '').trim())
      .filter(Boolean);
    const ready = (index.supplementary || []).filter((item) => item.status === 'ready' && item.hasText && item.textPath
      && (!wanted.length || wanted.includes(String(item.id))));
    if (!ready.length) {
      throw new Error(wanted.length
        ? '指定的补充资料还没有解析完成，无法提取题目'
        : '还没有可提取题目的资料：请先上传主教材，或添加并解析补充资料');
    }
    sourceMaterials = ready;
    for (const item of ready) {
      const markdown = materialManager.readSupplementaryText(subjectId, item.id);
      if (!String(markdown || '').trim()) continue;
      // 资料转写文件自带标题与 `<!-- 第 N 页 -->` 页标记，直接拼接即可保持出处页码
      sources.push({ name: item.name || '补充资料', markdown, fromTextbook: false, item });
    }
    if (!sources.length) throw new Error('补充资料的转写内容为空，无法提取题目');
  }

  // 用户点名题号（如 2-19）时：定位到该题所在页，只把这题的原文交给模型。
  // 不能依赖模型猜页码，也不能把整章几十道题一起扫一遍。
  const targetNo = normalizeQuestionNo(questionNo);
  let targetPage = 0;
  let targetChunk = '';
  if (targetNo && hasPrimary) {
    const primaryText = repairGhostText(sources[0].markdown).text;
    targetPage = findQuestionPage(primaryText, targetNo);
    if (targetPage) {
      pages = { from: targetPage, to: targetPage };
      targetChunk = sliceQuestionText(readPageText(primaryText, targetPage), targetNo);
    } else if (!pages) {
      return {
        success: false,
        questions: 0,
        paperId: null,
        source: 'textbook',
        note: `在教材里没有定位到题号「${targetNo}」的题干：可能该题所在页未转出文字，或题号写法与原文不同。可以改用页码范围重试。`,
        error: `没有定位到题号「${targetNo}」`,
      };
    }
  }
  const questionScope = targetPage && targetChunk
    ? `教材第 ${targetPage} 页的题号 ${targetNo}（只输出这一道题；题干里引用的图号按原文保留）`
    : '';

  // 教材若带「幽灵文字层」，先整体剔除救回原文再拆段；剔除后仍损坏才报错，
  // 避免把乱码喂给模型后静默产出 0 题。补充资料逐份剔除，个别损坏不影响其余资料。
  const hasRange = Boolean(Number(pages?.from) || Number(pages?.to));
  const allChunks = [];
  const corruptSources = [];
  const emptyRangeSources = [];
  let candidateCount = 0;
  for (const source of sources) {
    const repair = repairGhostText(source.markdown);
    if (repair.repaired) {
      console.warn(`[subjectTextbook] ${source.name || '教材'}检测到幽灵文字层，已自动剔除乱码字符「${repair.ghostChar}」共 ${repair.removed} 处`);
    }
    if (repair.quality.corrupt) {
      if (source.fromTextbook) {
        return {
          success: false,
          corrupt: true,
          questions: 0,
          paperId: null,
          source: 'textbook',
          note: corruptTextMessage(repair.quality, 'questions'),
          error: corruptTextMessage(repair.quality, 'questions'),
        };
      }
      corruptSources.push(source.name);
      continue;
    }
    // 点名题号：只把这一题的原文作为一个块，跳过章节切分与题目标记过滤
    if (source.fromTextbook && targetPage) {
      const text = targetChunk || readPageText(repair.text, targetPage);
      if (text) {
        candidateCount += 1;
        allChunks.push({ text: `<!-- 第 ${targetPage} 页 -->\n\n${text}`, source });
        continue;
      }
    }
    const sourceChunks = splitTextbookChunks(repair.text);
    if (!sourceChunks.length) {
      if (source.fromTextbook) throw new Error('教材转写内容为空');
      continue;
    }
    candidateCount += sourceChunks.length;
    const scopedChunks = filterChunksByPages(sourceChunks, pages);
    if (!scopedChunks.length) {
      if (source.fromTextbook) throw new Error('指定页范围内没有可提取的教材内容');
      emptyRangeSources.push(source.name);
      continue;
    }
    const marked = scopedChunks.filter(hasExerciseMarker);
    // 没有题目标记时退回全量（并限流），否则宁可少跑几段也别空手而归；按份限流，保证每份资料都能被扫到
    const picked = (marked.length ? marked : scopedChunks).slice(0, hasRange ? 80 : 60);
    picked.forEach((text) => allChunks.push({ text, source }));
  }
  if (!allChunks.length) {
    const skipped = [...corruptSources, ...emptyRangeSources];
    return {
      success: false,
      questions: 0,
      paperId: null,
      source: hasPrimary ? 'textbook' : 'supplementary',
      corrupt: corruptSources.length > 0,
      note: skipped.length
        ? `可用的资料内容为空或没有落在指定页范围内（${skipped.join('、')}）`
        : '资料转写内容为空',
      error: skipped.length ? `没有可提取的资料内容：${skipped.join('、')}` : '资料转写内容为空',
    };
  }
  const chunks = allChunks;

  const visionSettings = aiService.resolveRoleSettings(settings, 'vision');
  const results = new Array(chunks.length);
  const deadline = Date.now() + budgetMs;
  let cursor = 0;
  let done = 0;
  let collectedCount = 0;
  let budgetHit = false;

  const report = () => {
    if (typeof onProgress !== 'function') return;
    onProgress({
      done,
      total: chunks.length,
      questions: collectedCount,
      skipped: candidateCount - chunks.length,
    });
  };

  const worker = async () => {
    while (true) {
      if (signal?.aborted) return;
      // 总时间预算：宁可少扫几段，也别让一次解析挂上一小时
      if (Date.now() > deadline) {
        budgetHit = true;
        return;
      }
      const index = cursor;
      cursor += 1;
      if (index >= chunks.length) return;
      const chunk = chunks[index];

      try {
        const raw = await withTimeout(
          aiService.structureQuestionsFromText(visionSettings, chunk.text, { signal, scope: questionScope }),
          timeoutMs,
          '题目提取',
        );
        const parsed = aiService.parseAIJson ? aiService.parseAIJson(raw, ['questions']) : null;
        const questions = Array.isArray(parsed?.questions) ? parsed.questions : [];
        // 每个块带上它来自哪一页，题目提到「图 X-Y」时才能定位到该页的插图/整页图。
        // 块可能跨多页：只用模型按「<!-- 第 N 页 -->」标记回报、且落在本块范围内的 page；
        // 拿不到就留空（不挂图），绝不拿块首页硬当题目所在页。
        const span = chunkPageSpan(chunk.text);
        const sourcePageOf = (question) => {
          const reported = Number(question?.page);
          if (Number.isFinite(reported) && reported > 0
            && (!span || (reported >= span.from && reported <= span.to))) {
            return reported;
          }
          // 拿不到确切页码就留空：宁可这道题不挂图，也不能把块首页当成题目所在页挂错
          return null;
        };
        results[index] = questions.map((question) => (question && typeof question === 'object'
          ? {
            ...question,
            __sourcePage: sourcePageOf(question),
            __pageSpan: span,
            __fromTextbook: chunk.source.fromTextbook,
            __sourceName: chunk.source.name || '',
          }
          : question));
        collectedCount += questions.length;
      } catch (error) {
        if (signal?.aborted) return;
        // 单块失败不影响其余章节，最后汇报
        console.warn('[Subjects] 题目提取单块失败:', error?.message || error);
        results[index] = [];
      }
      done += 1;
      report();
    }
  };

  report();
  const lanes = Math.max(1, Math.min(concurrency, chunks.length));
  await Promise.all(Array.from({ length: lanes }, () => worker()));

  if (signal?.aborted) return { cancelled: true, questions: 0, paperId: null };

  const collected = results.flat().filter(Boolean);
  // 点名题号时：把该题对应的教材裁图挂到题上，并在题干转写被 OCR 截断时写清缺了哪部分、可回看原页图
  let truncationNote = '';
  if (targetPage && targetNo && collected.length) {
    const figure = findQuestionFigure(subjectId, targetPage, targetNo);
    const truncated = looksTruncated(targetChunk) || collected.some((question) => looksTruncated(question?.content));
    if (figure?.no) {
      for (const question of collected) {
        question.__figureNos = [figure.no];
      }
    }
    if (truncated) {
      const cutText = String(targetChunk || '').replace(/\s+/g, ' ').trim().slice(-36);
      truncationNote = `题干在第 ${targetPage} 页的 OCR 转写中不完整（约在「…${cutText}」处截断）${figure?.no ? `；已随题附上图 ${figure.no} 的教材裁图` : ''}，缺失的数据可对照教材原页核对。`;
      const noteHtml = `<p>${truncationNote.replace(/[&<>"]/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
      }[ch]))}</p>`;
      for (const question of collected) {
        const existing = String(question.material_html || question.materialHtml || '');
        question.material_html = [existing, noteHtml].filter(Boolean).join('\n');
        question.materialHtml = question.material_html;
      }
    }
  }
  if (!collected.length) {
    return {
      questions: 0,
      paperId: null,
      source: hasPrimary ? 'textbook' : 'supplementary',
      pendingClassification: !hasPrimary,
      note: budgetHit
        ? '例题提取达到时间上限，还没识别出可入库的题目'
        : (hasPrimary ? '教材里没有识别出可入库的例题/习题' : '补充资料里没有识别出可入库的例题/习题'),
      scanned: done,
      total: chunks.length,
      partial: budgetHit,
      truncationNote,
    };
  }

  const database = require('./database.js');
  const sourceMeta = () => ({
    source: hasPrimary ? 'textbook' : 'supplementary',
    sourceNames: sources.map((item) => item.name).filter(Boolean),
    // 没有主教材就没有知识清单，题目先入库、暂不做知识图谱分类
    pendingClassification: !hasPrimary,
    classificationNote: hasPrimary ? '' : '未上传主教材：题目已入库，但还没有知识清单，暂未按知识图谱分类',
    missingPages: sourceMaterials.flatMap((item) => (Array.isArray(item.missingPages)
      ? item.missingPages.map((no) => `《${item.name}》第 ${no} 页`)
      : [])),
    corruptSources,
    emptyRangeSources,
  });
  // 只识别不入库：补图 / 校对时用，避免重复建卷、重复题目
  if (dryRun) {
    let questions = collected;
    let figureStats = { attached: 0, fallback: 0 };
    if (hasPrimary) {
      try {
        const textbookFigures = require('./textbookFigures.js');
        const enriched = textbookFigures.attachFiguresToQuestions(subjectId, collected);
        questions = enriched.questions;
        figureStats = { attached: enriched.attached, fallback: enriched.fallback };
      } catch (error) {
        console.warn('[Subjects] 题目配图失败（dryRun）:', error?.message || error);
      }
    }
    return {
      success: true,
      dryRun: true,
      ...sourceMeta(),
      questions,
      figureStats,
      scanned: done,
      total: chunks.length,
      partial: budgetHit,
      skipped: candidateCount - chunks.length,
      truncationNote,
    };
  }
  // 分批 / 重复解析会反复扫到同一批题目：按题干去重，只入库新题。
  // 纯字符串相等太脆——同一道题两次识别，编号、标点、换行经常有细微差异，
  // 所以先做归一化精确匹配，再用二元组相似度兜一层模糊匹配。
  const DUP_SIMILARITY = 0.8;
  // 短题干不参与模糊匹配：一句话的选择题很容易彼此相似，误杀代价比漏判大
  const FUZZY_MIN_LENGTH = 24;
  const normalize = (value) => String(value || '')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/^[（(【\[]*\d+[)）】\]、.．]\s*/, '')
    .toLowerCase()
    .trim();
  const bigrams = (text) => {
    const grams = new Set();
    for (let i = 0; i < text.length - 1; i += 1) grams.add(text.slice(i, i + 2));
    return grams;
  };
  const similarity = (left, right) => {
    if (left === right) return 1;
    if (left.length < 2 || right.length < 2) return 0;
    const a = bigrams(left);
    const b = bigrams(right);
    if (!a.size || !b.size) return 0;
    let shared = 0;
    for (const gram of a) if (b.has(gram)) shared += 1;
    return (2 * shared) / (a.size + b.size);
  };
  // 图号 / 公式编号不同，基本就是两道不同的题，不做模糊合并。
  // 只认「2-40」「3.5」这类复合编号：单个数字噪声太大，而且识别时漏掉图号很常见，
  // 所以只有两边都带着编号、且编号不一致时才拦下来。
  const figures = (text) => new Set(text.match(/\d+(?:[.\-]\d+)+/g) || []);
  const figuresConflict = (a, b) => {
    if (!a.size || !b.size) return false;
    if (a.size !== b.size) return true;
    for (const item of a) if (!b.has(item)) return true;
    return false;
  };

  const pool = (database.getSubjectQuestionContents?.(subjectId) || [])
    .map(normalize)
    .filter(Boolean);
  const exact = new Set(pool);
  const isDuplicate = (key) => {
    if (exact.has(key)) return true;
    if (key.length < FUZZY_MIN_LENGTH) return false;
    const keyFigures = figures(key);
    for (const candidate of pool) {
      if (candidate.length < FUZZY_MIN_LENGTH) continue;
      // 长度差太多的直接跳过，避免大题库里每条都比一遍二元组
      if (Math.abs(candidate.length - key.length) > Math.max(16, key.length * 0.4)) continue;
      if (figuresConflict(keyFigures, figures(candidate))) continue;
      if (similarity(key, candidate) >= DUP_SIMILARITY) return true;
    }
    return false;
  };

  const fresh = [];
  for (const question of collected) {
    const key = normalize(question?.content || question?.contentHtml || question?.content_html || '');
    if (!key || isDuplicate(key)) continue;
    exact.add(key);
    pool.push(key);
    fresh.push(question);
  }

  if (!fresh.length) {
    return {
      questions: 0,
      paperId: null,
      ...sourceMeta(),
      note: '这批段落里的题目题库里都有了，没有新增',
      scanned: done,
      total: chunks.length,
      partial: budgetHit,
      duplicate: true,
      truncationNote,
    };
  }

  // 补充资料没有教材插图可挂，出处以「资料名 + 页码」写进材料区
  const escapeSource = (value) => String(value || '').replace(/[&<>"]/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;',
  }[ch]));
  const withSourceLabel = (question) => {
    if (question.__fromTextbook) return question;
    const name = String(question.__sourceName || '').trim() || '补充资料';
    const page = Number(question.__sourcePage) || 0;
    const label = `出处：《${name}》${page ? `第 ${page} 页` : ''}`;
    const existingHtml = String(question.material_html || question.materialHtml || '').trim();
    const existingText = String(question.material || '').trim();
    const parts = [`<p>${escapeSource(label)}</p>`];
    if (existingHtml) parts.push(existingHtml);
    else if (existingText) parts.push(`<p>${escapeSource(existingText).replace(/\n/g, '<br />')}</p>`);
    const materialHtml = parts.join('\n');
    return { ...question, material_html: materialHtml, materialHtml };
  };

  // 题干里提到「图 X-Y」时挂上精确裁出的插图；没裁到就退回该页整页扫描图。
  // 图片走 openexam-asset:// 协议，写进 material_html，看题时显示在「材料」区。
  // 补充资料没有教材页图，不参与挂图，避免按相同页码挂到教材插图上。
  let toImport = hasPrimary ? fresh : fresh.map(withSourceLabel);
  let figureStats = { attached: 0, fallback: 0 };
  if (hasPrimary) {
    try {
      const textbookFigures = require('./textbookFigures.js');
      const enriched = textbookFigures.attachFiguresToQuestions(subjectId, fresh);
      toImport = enriched.questions;
      figureStats = { attached: enriched.attached, fallback: enriched.fallback };
    } catch (error) {
      console.warn('[Subjects] 题目配图失败（不影响入库）:', error?.message || error);
    }
  }

  // 一本书只保留一卷「教材例题习题」，重复解析往同一卷里追加，而不是每次都新建；
  // 按章节提取时，允许显式指定要追加的试卷（同一章分页补录）。
  // 无主教材时新建/追加独立的「资料例题习题」卷。
  const existingPaper = String(appendPaperId || '').trim()
    ? { id: String(appendPaperId).trim() }
    : (hasPrimary ? database.getSubjectTextbookPaper?.(subjectId) : null);
  let paperId = existingPaper?.id || null;
  let paperTotal = 0;
  if (paperId) {
    const appended = database.appendImportedQuestions(paperId, toImport);
    paperTotal = Number(appended?.questionCount) || 0;
  } else {
    const created = database.importPaper(
      {
        title: String(title || '').trim().slice(0, 80) || `${subject.name} · ${hasPrimary ? '教材例题习题' : '资料例题习题'}`,
        subject: 'custom',
        subjectId: subject.id,
        type: 'imported',
      },
      toImport,
    );
    paperId = created?.paperId || null;
    paperTotal = Number(created?.questionCount) || fresh.length;
  }

  return {
    questions: fresh.length,
    paperId,
    paperTotal,
    appended: Boolean(existingPaper?.id),
    figures: figureStats,
    scanned: done,
    total: chunks.length,
    partial: budgetHit,
    duplicateSkipped: collected.length - fresh.length,
    truncationNote,
    ...sourceMeta(),
  };
}

module.exports = {
  saveTranscription,
  saveTextbookPage,
  getTextbookProgress,
  markTextbookFailed,
  resetTextbook,
  generateKnowledgeInventory,
  generateTextbookQuestions,
  splitTextbookChunks,
  hasExerciseMarker,
  findQuestionPage,
  sliceQuestionText,
};

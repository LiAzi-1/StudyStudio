'use strict';
/**
 * 科目上下文：Good Learning skill + 科目现状 + 资料分层 + 本轮检索原文。
 *
 * 原来这段逻辑只存在于 AI 老师的 chat 处理器里，AI 助教另走一套提示词。
 * 合并 AI 后把它抽出来，答疑与做事共用同一份上下文。
 */

const subjectManager = require('./subjectManager.js');
const goodLearning = require('../shared/goodLearningSkill.js');
const { parseInventoryModules } = require('./studyPlan.js');

/** 从「第二章 / 第 2 章 / 第2章」里取章号；没有就返回 0 */
function chapterOfQuery(text) {
  const match = /第\s*([一二三四五六七八九十\d]+)\s*章/.exec(String(text || ''));
  if (!match) return 0;
  const cn = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const value = cn[match[1]] || Number(match[1]);
  return Number.isFinite(value) ? value : 0;
}

/** 用户点名教材页码：「教材 217 页 / 第 217 页 / 217 页」 */
function pageOfQuery(text) {
  const match = String(text || '').match(/(?:教材|课本|讲义|书)?\s*第?\s*(\d{2,4})\s*页/);
  return match ? Number(match[1]) : 0;
}

const NOTE_INTENT_RE = /(笔记|整理|总结|梳理|归纳|串讲|复习|知识点)/;
const EXAMPLE_INTENT_RE = /(?:例|习题|练习)\s*\d+\s*[-－—.．]\s*\d+/;

function noteIntentOf(text) {
  return NOTE_INTENT_RE.test(String(text || ''));
}

/**
 * 模块标题与用户原话的最长公共连续片段。
 * 不用 2-gram 覆盖率：所有模块都以「控制系统的」开头，用户只说「频域分析」时
 * 覆盖率会把「数学模型」也判成命中；连续片段能锁定「频域分析」本身。
 */
function commonRunLength(title, text) {
  const a = String(title || '').replace(/\s+/g, '');
  const b = String(text || '').replace(/\s+/g, '');
  if (a.length < 2 || !b) return 0;
  let best = 0;
  const dp = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i += 1) {
    let previous = 0;
    for (let j = 1; j <= b.length; j += 1) {
      const current = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = previous + 1;
        if (dp[j] > best) best = dp[j];
      } else {
        dp[j] = 0;
      }
      previous = current;
    }
  }
  return best;
}

/**
 * 定位本轮说的章节：页码 → 章号 → 模块标题片段。
 * 命中后把知识清单里该模块的页码范围交给教材检索与插图目录，
 * 不再靠「第 6 章」这类词在正文里瞎搜（正文没有「笔记」二字，永远命中不了）。
 */
function moduleScopeOf(subject, text) {
  let modules = [];
  try {
    modules = parseInventoryModules(subject?.knowledgeSummary || subject?.knowledge_summary || '');
  } catch {
    modules = [];
  }
  if (!modules.length) return null;
  const page = pageOfQuery(text);
  if (page) {
    const hit = modules.find((module) => (
      module.fromPage && module.toPage && page >= module.fromPage && page <= module.toPage
    ));
    if (hit) return hit;
  }
  const chapter = chapterOfQuery(text);
  if (chapter) {
    const hit = modules.find((module) => module.no === chapter);
    if (hit) return hit;
  }
  let best = null;
  for (const module of modules) {
    const title = String(module.title || '').replace(/\s+/g, '');
    if (title.length < 2) continue;
    const run = commonRunLength(title, text);
    // 短模块名（如「概述」）允许整名命中；正常模块要求至少连续 3 个字，
    // 避免「分析 / 系统」这类通用词把不相干的章节拉进来。
    const need = Math.min(4, Math.max(2, title.length));
    if (run < need) continue;
    if (!best || run > best.run) best = { module, run };
  }
  return best?.module || null;
}

/** 这条消息值不值得把教材插图目录塞进上下文 */
function wantsFigures(text) {
  const value = String(text || '');
  if (!value) return false;
  if (/图\s*[一二三四五六七八九十\d]|如图|配图|插图|附图/.test(value)) return true;
  if (/笔记|整理|总结|梳理|例题|等值|等效|电路/.test(value)) return true;
  return false;
}

function buildSubjectBlock(subjectId, { digestOnly = false, messages = [], withMaterials = true } = {}) {
  if (!subjectId) return { text: '', citations: [], images: [] };
  try {
    const subject = subjectManager.getSubject(subjectId);
    if (!subject) return { text: '', citations: [], images: [] };
    const opts = { digestOnly };
    let citations = [];
    let images = [];
    let figureBlock = '';
    let scopeBlock = '';
    let query = '';
    let scope = null;
    let noteIntent = false;
    if (withMaterials) {
      const materialContext = require('./materialContext.js');
      // 用最近一条用户消息做轻量检索，避免把整本教材塞进 system
      const list = Array.isArray(messages) ? messages : [];
      const last = [...list].reverse()
        .find((message) => (message?.role === 'user' || message?.type === 'user')
          && typeof (message?.content || message?.text) === 'string');
      query = String(last?.content || last?.text || '').slice(0, 500);
      noteIntent = noteIntentOf(query);
      scope = moduleScopeOf(subject, query);
      opts.materials = materialContext.describe(subjectId);
      const retrieved = materialContext.buildMaterialContext(subjectId, query, {
        pageFrom: scope?.fromPage || 0,
        pageTo: scope?.toPage || 0,
        wantExamples: noteIntent || EXAMPLE_INTENT_RE.test(query),
      });
      if (retrieved.text) {
        opts.materialContext = retrieved.text;
        citations = retrieved.citations || [];
      }
      // 用户点名题号时，把该题对应的教材插图一起送进模型，避免只看到「如图2-29所示」却没有图
      images = (retrieved.questionFigures || []).map((figure) => ({
        base64: figure.base64,
        mimeType: figure.mimeType || 'image/jpeg',
        name: figure.caption || `图 ${figure.no || ''}`.trim(),
      }));
      if (noteIntent && scope) {
        const pages = scope.fromPage
          ? `教材第 ${scope.fromPage}–${scope.toPage || '末'} 页`
          : '教材对应章节';
        scopeBlock = `\n\n## 本次笔记 / 整理范围
第 ${scope.no} 章 ${scope.title}（${pages}）。
- 写笔记只覆盖这个范围；概念、公式、插图和例题都优先取这个范围的教材内容。
- 笔记必须包含至少一道本范围教材例题（保留题干、配图与原题数据），用来说明这些知识点怎么做题；只有知识点罗列、没有例题的笔记不合格。
- 范围里有图示的内容（极坐标图、奈氏图、电路图、曲线图等）必须引用教材原图，不能只用文字描述。`;
      }
    }
    // 写笔记 / 讲题 / 整理章节时，把本学科教材里「可引用的插图」列成清单：
    // 模型只看到图号却没有 URL 时，只能自己用文字描述图形，笔记里就永远没有原图。
    const figureWanted = withMaterials && (wantsFigures(query) || noteIntent);
    if (figureWanted) {
      try {
        const figures = require('./textbookFigures.js');
        const catalog = figures.renderFigureCatalog(subjectId, {
          query,
          chapterNo: scope?.no || chapterOfQuery(query),
          pageFrom: scope?.fromPage || 0,
          pageTo: scope?.toPage || 0,
          // 写笔记要覆盖整章：前 18 张通常只到本章开头的示意图，
          // 217 页这种靠后的极坐标图 / 奈氏图会被截掉。
          limit: noteIntent ? 30 : 18,
        });
        if (catalog) {
          figureBlock = `\n\n## 教材插图目录（本学科教材原图，可直接引用）
下面每张图都是教材里已经裁好的原图。需要配图时**直接照抄对应的 Markdown**，URL 必须原样使用：
- 不要改写 URL、不要自己拼图号路径、不要编造清单里没有的图；
- 不要用文字描述或 ASCII 图代替本来就有原图的电路图、等值电路、相量图、极坐标图、奈氏图；
- 引用时保留图注，例如「图 2-19 某多电压等级电力系统及其等值电路」；
- 写笔记时，图示类知识点必须配对应原图；找不到对应图时要在正文里说明「教材此处无图」，不要用文字假装图示。

${catalog}`;
        }
      } catch (error) {
        console.warn('[SubjectContext] 教材插图目录构建失败:', error?.message || error);
      }
    }
    const text = `${goodLearning.buildSubjectSkillBlock(subject, opts)}${scopeBlock}${figureBlock}`;
    return { text, citations, images };
  } catch (error) {
    console.warn('[SubjectContext] 科目上下文构建失败:', error?.message || error);
    return { text: '', citations: [], images: [] };
  }
}

module.exports = {
  buildSubjectBlock,
  chapterOfQuery,
  pageOfQuery,
  moduleScopeOf,
  noteIntentOf,
};

/**
 * AI 助教（合并后）的上下文拼装。
 *
 * 答疑与“帮我做事”共用同一份题目上下文描述，渲染层和主进程都从这里取，
 * 避免两套文案漂移。
 */

/** 从题目材料 HTML / 字段里摘出持久化的图片地址（data: 不持久，不往笔记里写） */
function collectFigureUrls(context) {
  const sources = [
    context?.materialHtml,
    context?.material_html,
    context?.contentHtml,
    context?.content_html,
  ].filter(Boolean);
  const urls = [];
  for (const html of sources) {
    for (const match of String(html).matchAll(/<img[^>]+src=["'](openexam-asset:\/\/[^"']+)["'][^>]*>/gi)) {
      const url = match[1];
      if (!urls.includes(url)) urls.push(url);
    }
  }
  // 单独的 figure 字段：可能是数组、也可能是已拼好的 HTML 片段
  const figure = context?.figure;
  const extras = Array.isArray(figure) ? figure : [figure];
  for (const item of extras) {
    const text = typeof item === 'string' ? item : '';
    for (const match of text.matchAll(/openexam-asset:\/\/[^\s"'<>)]+/g)) {
      if (!urls.includes(match[0])) urls.push(match[0]);
    }
  }
  return urls;
}

function buildQuestionContextPrompt(context) {
  if (!context) return '';
  const options = Array.isArray(context.options)
    ? context.options.map((opt) => `${opt.key}. ${opt.content}`).join('\n')
    : '';
  const figures = collectFigureUrls(context);
  const figureBlock = figures.length
    ? `本题附图（原题图，写笔记/讲解时原样引用，不要自己描述图形代替）:\n${figures
      .map((url, index) => `![原题图${figures.length > 1 ? index + 1 : ''}](${url})`)
      .join('\n')}`
    : '';

  return [
    '[当前题目上下文]',
    `试卷: ${context.paperTitle || '未知试卷'}`,
    `题号: 第${context.index || '?'}题 / 共${context.total || '?'}题`,
    `分类: ${context.category || '未分类'} ${context.subCategory || ''}`.trim(),
    `题干: ${context.content || ''}`,
    options ? `选项:\n${options}` : '选项: 无',
    `我的答案: ${context.userAnswer || '未作答'}`,
    `参考答案: ${context.answer || '未知'}`,
    context.analysis ? `解析: ${context.analysis}` : '解析: 暂无',
    figureBlock,
  ].filter(Boolean).join('\n');
}

module.exports = { buildQuestionContextPrompt };

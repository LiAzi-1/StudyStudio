'use strict';

/**
 * 解题插件候选打分（纯函数，无外部依赖）。
 *
 * 只做「推荐」：返回排好序的候选与命中原因，不触发任何执行。
 * 评分：priority 为主序，题干命中关键词数量为次序；同分按名称稳定排序。
 */

function pluginModes(plugin) {
  if (Array.isArray(plugin && plugin.entry && plugin.entry.modes)) return plugin.entry.modes;
  return [plugin && plugin.kind === 'practice' ? 'tab' : 'workbench'];
}

function keywordHits(plugin, text) {
  const keywords = Array.isArray(plugin && plugin.match && plugin.match.keywords)
    ? plugin.match.keywords
    : [];
  if (!text) return [];
  const hits = [];
  for (const keyword of keywords) {
    if (keyword && text.includes(keyword) && !hits.includes(keyword)) hits.push(keyword);
  }
  return hits;
}

function scorePlugins(plugins, options = {}) {
  const text = String(options.questionText || '');
  const ranked = (Array.isArray(plugins) ? plugins : [])
    .filter((plugin) => pluginModes(plugin).includes('workbench'))
    .map((plugin) => {
      const priority = Number(plugin && plugin.match && plugin.match.priority) || 0;
      const matchedKeywords = keywordHits(plugin, text);
      return {
        plugin,
        priority,
        hits: matchedKeywords.length,
        matchedKeywords,
        score: priority * 100 + matchedKeywords.length,
      };
    });

  ranked.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    const an = String((a.plugin && (a.plugin.name || a.plugin.id)) || '');
    const bn = String((b.plugin && (b.plugin.name || b.plugin.id)) || '');
    return an.localeCompare(bn, 'zh');
  });

  return ranked;
}

module.exports = { scorePlugins, pluginModes };
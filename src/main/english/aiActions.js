'use strict';
/**
 * 英语学习插件向平台注册的 AI 动作。
 * 由 main.js 在英语插件初始化成功后 register 到 aiActionRegistry；
 * 插件未启用/初始化失败时，这些动作不会出现在 AI 助教能力里。
 */
const translationReview = require('../translationReview.js');
const quizSession = require('./practice/quizSession.js');

const FIELDS = ['tag', 'note', 'hint_zh', 'focus_en'];

function categoryOf(value) {
  return ['new', 'writing', 'phrase'].includes(String(value || '')) ? String(value) : '';
}

function normBase(action) {
  const field = FIELDS.includes(String(action.field || '')) ? String(action.field) : 'tag';
  const contains = String(action.contains ?? action.tagContains ?? '').trim().slice(0, 40);
  const deckName = String(action.deckName || '').trim().slice(0, 60);
  return { field, contains, deckName };
}

function matchCards(action) {
  const all = translationReview.listCards({ limit: 5000 }) || [];
  const deckName = String(action.deckName || '').trim();
  let deckIds = null;
  if (deckName) {
    const decks = translationReview.listDecks() || [];
    const ids = decks.filter((d) => String(d.name || '').includes(deckName)).map((d) => d.id);
    if (!ids.length) throw new Error(`找不到词库「${deckName}」`);
    deckIds = new Set(ids);
  }
  const field = FIELDS.includes(action.field) ? action.field : 'tag';
  const contains = String(action.contains || '').trim().toLowerCase();
  const cards = all.filter((card) => {
    if (deckIds && !deckIds.has(card.deck_id)) return false;
    if (!contains) return true;
    const value = String(card[field] ?? card.tag ?? card.note ?? card.hint_zh ?? card.focus_en ?? '').toLowerCase();
    return value.includes(contains);
  });
  return { cards, field, contains, deckName };
}

const actions = [
  {
    type: 'english_cards',
    label: '调整英语词库分类',
    prompt: [
      '### 操作英语词库分类',
      '{"type":"english_cards","op":"classify","deckName":"四六级考前救命词","field":"tag","contains":"B","category":"writing"}',
      '- op=classify 批量改分类 / list 只统计；field∈tag/note/hint_zh/focus_en；contains 为子串；category∈new/writing/phrase',
    ].join('\n'),
    normalize(action) {
      const op = ['list', 'classify'].includes(String(action.op || 'list')) ? String(action.op || 'list') : 'list';
      const base = normBase(action);
      const category = categoryOf(action.category);
      if (op === 'classify' && (!base.contains || !category)) return null;
      return { type: 'english_cards', op, ...base, category };
    },
    describe(action) {
      return `${action.op === 'list' ? '查询' : '改分类'} ${action.deckName || '全部词库'} · ${action.field || 'tag'} 含「${action.contains || ''}」`;
    },
    execute(action) {
      const { cards, field, contains, deckName } = matchCards(action);
      if (action.op === 'list') {
        return { message: `匹配 ${cards.length} 张：${cards.slice(0, 8).map((c) => c.focus_en).join('、')}` };
      }
      let updated = 0;
      for (const card of cards) { translationReview.setCardCategory({ cardId: card.id, primary: action.category }); updated += 1; }
      return { message: `「${deckName || '全部词库'}」中 ${field} 含「${contains}」的 ${updated} 张卡已归为「${action.category}」` };
    },
  },
  {
    type: 'english_stats',
    label: '英语词库统计',
    prompt: [
      '### 英语词库统计（只读）',
      '{"type":"english_stats","deckName":"四六级考前救命词"}',
    ].join('\n'),
    normalize(action) {
      return { type: 'english_stats', deckName: String(action.deckName || '').trim().slice(0, 60) };
    },
    describe(action) { return `统计 ${action.deckName || '全部词库'}`; },
    execute(action) {
      const all = translationReview.listCards({ limit: 5000 }) || [];
      const decks = translationReview.listDecks() || [];
      let cards = all;
      if (action.deckName) {
        const ids = new Set(decks.filter((d) => String(d.name || '').includes(action.deckName)).map((d) => d.id));
        cards = all.filter((c) => ids.has(c.deck_id));
      }
      const distribution = {};
      cards.forEach((c) => { const key = c.primary_category || 'new'; distribution[key] = (distribution[key] || 0) + 1; });
      const noExample = cards.filter((c) => !c.answer_en || String(c.answer_en).trim().toLowerCase() === String(c.focus_en || '').trim().toLowerCase()).length;
      return { message: `${action.deckName || '全部词库'}：${cards.length} 张；分类分布 ${JSON.stringify(distribution)}；缺例句约 ${noExample} 张` };
    },
  },
  {
    type: 'english_query',
    label: '筛选英语词条',
    prompt: [
      '### 筛选英语词条（只读）',
      '{"type":"english_query","deckName":"四六级考前救命词","field":"hint_zh","contains":"缓解"}',
    ].join('\n'),
    normalize(action) { return { type: 'english_query', ...normBase(action) }; },
    describe(action) { return `查询 ${action.deckName || '全部词库'} · ${action.field || 'tag'} 含「${action.contains || ''}」`; },
    execute(action) {
      const { cards } = matchCards(action);
      return { message: `匹配 ${cards.length} 张：${cards.slice(0, 10).map((c) => `${c.focus_en}（${c.hint_zh || ''}）`).join('、')}` };
    },
  },
  {
    type: 'english_delete',
    label: '删除英语词库词',
    prompt: [
      '### 删除英语词库词（务必先向用户确认）',
      '{"type":"english_delete","deckName":"四六级考前救命词","field":"tag","contains":"C"}',
    ].join('\n'),
    normalize(action) {
      const base = normBase(action);
      if (!base.contains) return null;
      return { type: 'english_delete', ...base };
    },
    describe(action) { return `删除 ${action.deckName || '全部词库'} · ${action.field || 'tag'} 含「${action.contains || ''}」的词`; },
    execute(action) {
      const { cards, field, contains } = matchCards(action);
      let removed = 0;
      for (const card of cards) { translationReview.deleteCard({ cardId: card.id }); removed += 1; }
      return { message: `已删除 ${removed} 张（${field} 含「${contains}」）` };
    },
  },
  {
    type: 'english_star',
    label: '星标英语词条',
    prompt: [
      '### 星标/取消星标英语词条',
      '{"type":"english_star","deckName":"四六级考前救命词","field":"tag","contains":"A","starred":true}',
    ].join('\n'),
    normalize(action) {
      const base = normBase(action);
      if (!base.contains) return null;
      return { type: 'english_star', ...base, starred: action.starred !== false };
    },
    describe(action) { return `${action.starred === false ? '取消星标' : '星标'} ${action.deckName || '全部词库'} · ${action.field || 'tag'} 含「${action.contains || ''}」`; },
    execute(action) {
      const { cards, contains } = matchCards(action);
      const starred = action.starred !== false;
      let count = 0;
      for (const card of cards) { translationReview.setCardStar({ cardId: card.id, starred }); count += 1; }
      return { message: `已${starred ? '星标' : '取消星标'} ${count} 张（含「${contains}」）` };
    },
  },
{
    type: 'english_deck_create',
    label: '新建英语词库',
    prompt: [
      '### 新建英语词库',
      '{"type":"english_deck_create","name":"四六级救命词·写作"}',
      '- 新建一个英语词库；同名已存在则复用。',
    ].join('\n'),
    normalize(action) {
      const name = String(action.name || action.deckName || '').trim().slice(0, 60);
      if (!name) return null;
      return { type: 'english_deck_create', name };
    },
    describe(action) { return `新建词库「${action.name}」`; },
    execute(action) {
      const deck = translationReview.createDeck({ name: action.name });
      return { message: deck.existed ? `词库「${deck.name}」已存在` : `已新建词库「${deck.name}」`, deckId: deck.id };
    },
  },
  {
    type: 'english_cards_move',
    label: '移动词条到词库',
    prompt: [
      '### 把匹配词条移动到目标词库（目标不存在会自动新建）',
      '{"type":"english_cards_move","deckName":"四六级考前救命词","field":"tag","contains":"B","targetDeck":"四六级救命词·写作"}',
      '- 将匹配的词条移动到 targetDeck；原词库不再保留这些词。',
    ].join('\n'),
    normalize(action) {
      const base = normBase(action);
      const targetDeck = String(action.targetDeck || action.toDeck || '').trim().slice(0, 60);
      if (!base.contains || !targetDeck) return null;
      return { type: 'english_cards_move', ...base, targetDeck };
    },
    describe(action) { return `移动 ${action.deckName || '全部词库'} · ${action.field || 'tag'} 含「${action.contains || ''}」→「${action.targetDeck}」`; },
    execute(action) {
      const { cards } = matchCards(action);
      const deck = translationReview.createDeck({ name: action.targetDeck });
      const result = translationReview.moveCardsToDeck({ cardIds: cards.map((c) => c.id), deckId: deck.id });
      return { message: `已把 ${result.moved} 张词条移动到「${deck.name}」` };
    },
  },
  {
    type: 'english_review_plan',
    label: '英语复习建议',
    prompt: [
      '### 英语词库复习建议（只读，不写库）',
      '{"type":"english_review_plan","deckName":"四六级考前救命词"}',
      '- 汇总该词库的到期、新词、错词与今日复习情况，给出一条今天的复习安排建议；不修改任何数据。',
    ].join('\n'),
    normalize(action) {
      return { type: 'english_review_plan', deckName: String(action.deckName || '').trim().slice(0, 60) };
    },
    describe(action) { return `查看 ${action.deckName || '全部词库'} 的复习情况`; },
    execute(action) {
      const stats = translationReview.getStats() || {};
      const scope = action.deckName ? `「${action.deckName}」` : '全部词库';
      const parts = [
        `${scope}共 ${stats.total || 0} 张卡`,
        `新词 ${stats.newCount || 0} 张`,
        `到期 ${stats.dueCount || 0} 张`,
        `今日已复习 ${stats.reviewedToday || 0} 张${stats.accuracy === null || stats.accuracy === undefined ? '' : `（正确率 ${stats.accuracy}%）`}`,
        `错词 ${stats.wrongCount || 0} 张`,
      ];
      const due = Number(stats.dueCount) || 0;
      const fresh = Number(stats.newCount) || 0;
      let advice = '今天没有到期的卡，可以按新词节奏积累。';
      if (due > 0) advice = `建议先复习 ${due} 张到期卡，再用「小测」过一遍错词。`;
      else if (fresh > 0) advice = `建议先学 ${Math.min(fresh, 20)} 张新词，再回顾错词本。`;
      return { message: `${parts.join('；')}。${advice}` };
    },
  },
  {
    type: 'english_quiz_create',
    label: '创建英语小测',
    prompt: [
      '### 创建一次英语小测（写入插件库，生成待作答的会话）',
      '{"type":"english_quiz_create","deckName":"四六级考前救命词","category":"new","count":10}',
      '- category∈new/rare/writing/phrase，留空表示不限分类；count 为题目数（默认 10，最多 50）',
      '- 只创建小测会话，不代用户作答；执行后提醒用户到「英语学习插件 → 小测」继续。',
    ].join('\n'),
    normalize(action) {
      const deckName = String(action.deckName || '').trim().slice(0, 60);
      const category = ['new', 'rare', 'writing', 'phrase'].includes(String(action.category || ''))
        ? String(action.category)
        : '';
      const count = Math.min(50, Math.max(1, Number(action.count) || 10));
      return { type: 'english_quiz_create', deckName, category, count };
    },
    describe(action) {
      return `用 ${action.deckName || '全部词库'}${action.category ? ` · ${action.category}` : ''} 出 ${action.count} 道小测`;
    },
    execute(action) {
      const scope = {};
      if (action.deckName) {
        const decks = translationReview.listDecks() || [];
        const ids = decks.filter((d) => String(d.name || '').includes(action.deckName)).map((d) => d.id);
        if (!ids.length) throw new Error(`找不到词库「${action.deckName}」`);
        scope.decks = ids;
      }
      if (action.category) scope.categories = [action.category];
      const result = quizSession.startSession({ scope, count: action.count });
      if (!result?.ok) return { message: result?.message || '没有符合条件的词条，无法创建小测' };
      return {
        message: `已创建 ${result.count} 道英语小测，到「英语学习插件 → 小测」继续作答即可。`,
        sessionId: result.sessionId,
      };
    },
  },
];

module.exports = actions;
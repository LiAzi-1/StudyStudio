'use strict';
/**
 * 老词库内容修复：逐张对齐「例句 ↔ 例句中文 ↔ 词块 ↔ 标签 ↔ 推荐表达」。
 *
 * 用法：
 *   ELECTRON_RUN_AS_NODE=1 npx electron scripts/english-fix-decks.js --dry     # 只看会改什么
 *   ELECTRON_RUN_AS_NODE=1 npx electron scripts/english-fix-decks.js           # 落库（自动备份）
 *
 * 只改内容列（answer_en / prompt_zh / hint_zh / tag / focus_blocks /
 * accepted_answers / recommendations_json），不碰 FSRS 调度字段。
 */
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const ROOT = path.join(__dirname, '..');
const DB_PATH = 'D:/StudyStudio/plugins/english-learning/data/english-learning.db';
const DRY = process.argv.includes('--dry');

const { matchExample } = require(path.join(ROOT, 'src/main/english/practice/exampleMatch.js'));

const VARIANT_NOTE_RE = /〔[^〕]*〕/g;
const VARIANT_NOTE_TEST_RE = /〔[^〕]*〕/;

/**
 * 内容补丁表。
 * - deck：词库名包含匹配
 * - focus：focus_en 精确匹配
 * - set：要覆盖的列
 * 每条都保证「新例句里能挖到考点」「例句中文与新例句一一对应」。
 */
const PATCHES = [
  // ---------- 例句不含考点：换例句（顺带对齐中文） ----------
  {
    deck: '翻译对应考点', focus: 'improve the service system',
    set: {
      answer_en: 'China has improved the service system for elderly care in urban communities.',
      prompt_zh: '中国完善了城市社区的养老服务体系。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'issue policies',
    set: {
      answer_en: 'The government has issued a series of policies to support the private economy.',
      prompt_zh: '政府出台了一系列政策支持民营经济。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'roll out policies',
    set: {
      answer_en: 'The government has rolled out a series of policies to support the private economy.',
      prompt_zh: '政府出台了一系列政策支持民营经济。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'advance the green economy',
    set: {
      answer_en: 'China is advancing the green economy to achieve sustainable development.',
      prompt_zh: '中国正在推进绿色经济以实现可持续发展。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'make great efforts to build...',
    set: {
      answer_en: 'China is making great efforts to build convenient living circles.',
      prompt_zh: '中国正在大力建设便民生活圈。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'Through a series of measures, ...',
    set: {
      answer_en: 'Through a series of measures, many regions have significantly improved their ecological environment.',
      prompt_zh: '通过一系列措施，许多地区的生态环境得到了显著改善。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'reflect traditional values',
    set: {
      answer_en: 'Traditional wedding rituals reflect the traditional values of Chinese families.',
      prompt_zh: '传统婚礼仪式反映了中国家庭的传统价值观。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'be widely recognized',
    set: {
      answer_en: 'The Beidou system is widely recognized around the world.',
      prompt_zh: '北斗系统在全世界得到广泛认可。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'improve service quality',
    set: {
      answer_en: 'The government has improved the service quality of elderly care institutions.',
      prompt_zh: '政府提升了养老机构的服务质量。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'strengthen core competitiveness',
    set: {
      answer_en: 'Private enterprises have continued to strengthen their core competitiveness.',
      prompt_zh: '民营企业持续增强核心竞争力。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'expand coverage',
    set: {
      answer_en: 'China has gradually expanded social security coverage.',
      prompt_zh: '中国逐步扩大了社会保障的覆盖范围。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'demonstrate progress in...',
    set: {
      answer_en: 'This demonstrates China\'s progress in global space research.',
      prompt_zh: '这表明中国在全球太空研究方面取得了进步。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'is becoming...',
    set: {
      answer_en: 'Harbin is becoming a popular destination for ice and snow tourism.',
      prompt_zh: '哈尔滨正在成为受欢迎的冰雪旅游目的地。',
    },
  },

  // ---------- 记忆树：词块 / 标签 ----------
  { deck: '翻译对应考点', focus: 'develop the service system', set: { tag: '建设发展' } },
  { deck: '翻译对应考点', focus: 'improve the service system', set: { tag: '建设发展' } },
  { deck: '翻译对应考点', focus: 'introduce policies', set: { tag: '政策动作' } },
  { deck: '翻译对应考点', focus: 'issue policies', set: { tag: '政策动作' } },
  { deck: '翻译对应考点', focus: 'roll out policies', set: { tag: '政策动作' } },
  { deck: '翻译对应考点', focus: 'promote the green economy', set: { tag: '经济推进' } },
  { deck: '翻译对应考点', focus: 'advance the green economy', set: { tag: '经济推进' } },
  {
    deck: '翻译对应考点', focus: 'By doing A and doing B, ...',
    set: { focus_blocks: JSON.stringify(['by doing', 'and doing']) },
  },
  {
    deck: '翻译对应考点', focus: 'no longer..., but rather...',
    set: { focus_blocks: JSON.stringify(['no longer', 'but rather']) },
  },
  {
    deck: '翻译对应考点', focus: 'On the surface..., but...',
    set: { focus_blocks: JSON.stringify(['on the surface', 'but']) },
  },

  // ---------- 推荐表达（记忆树「同根词」枝为空） ----------
  {
    deck: '翻译对应考点', focus: 'take a series of measures to...',
    set: { recommendations_json: JSON.stringify([
      { en: 'adopt a series of measures to', zh: '采取一系列措施' },
      { en: 'take a range of steps to', zh: '采取一系列举措' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'in an effort to improve...',
    set: { recommendations_json: JSON.stringify([
      { en: 'in a bid to improve', zh: '为了改善' },
      { en: 'with the aim of improving', zh: '旨在改善' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'Through a series of measures, ...',
    set: { recommendations_json: JSON.stringify([
      { en: 'By taking a series of measures', zh: '通过采取一系列措施' },
      { en: 'Thanks to a series of measures', zh: '得益于一系列措施' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'no longer..., but rather...',
    set: { recommendations_json: JSON.stringify([
      { en: 'not... any more; instead, ...', zh: '不再…而是…' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'What once seemed... now...',
    set: { recommendations_json: JSON.stringify([
      { en: 'What used to seem... now...', zh: '曾经…如今…' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'On the surface..., but...',
    set: { recommendations_json: JSON.stringify([
      { en: 'On the face of it, ... but ...', zh: '表面上…但…' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'While X used to..., it is now...',
    set: { recommendations_json: JSON.stringify([
      { en: 'X once..., but now...', zh: '过去…如今…' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: "represent people's longing for...",
    set: { recommendations_json: JSON.stringify([
      { en: "embody people's yearning for", zh: '寄托人们对…的向往' },
      { en: "reflect people's aspiration for", zh: '反映人们对…的追求' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'exceed..., accounting for...',
    set: { recommendations_json: JSON.stringify([
      { en: 'surpass..., making up...', zh: '超过…，占…' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'is becoming...',
    set: { recommendations_json: JSON.stringify([
      { en: 'is emerging as...', zh: '正在成为…' },
      { en: 'is turning into...', zh: '正在转变为…' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'not only..., but also...',
    set: { recommendations_json: JSON.stringify([
      { en: 'both... and...', zh: '既…又…' },
      { en: 'as well as', zh: '以及，还有' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'continue to play an important role in...',
    set: { recommendations_json: JSON.stringify([
      { en: 'keep playing a vital role in', zh: '继续发挥重要作用' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'has long been regarded as...',
    set: { recommendations_json: JSON.stringify([
      { en: 'has long been seen as', zh: '长期以来被视为' },
      { en: 'has long been viewed as', zh: '长期以来被看作' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'contribute to...',
    set: { recommendations_json: JSON.stringify([
      { en: 'make contributions to', zh: '为…做出贡献' },
      { en: 'play a part in', zh: '在…中起作用' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'provide valuable experience for...',
    set: { recommendations_json: JSON.stringify([
      { en: 'offer useful lessons for', zh: '为…提供有益经验' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'provide strong support for...',
    set: { recommendations_json: JSON.stringify([
      { en: 'give strong backing to', zh: '为…提供有力支撑' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'offer reliable safeguards for...',
    set: { recommendations_json: JSON.stringify([
      { en: 'provide a reliable guarantee for', zh: '为…提供可靠保障' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'lay a solid foundation for...',
    set: { recommendations_json: JSON.stringify([
      { en: 'pave the way for', zh: '为…铺平道路' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'create opportunities for...',
    set: { recommendations_json: JSON.stringify([
      { en: 'open up opportunities for', zh: '为…开辟机会' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'have a positive impact on...',
    set: { recommendations_json: JSON.stringify([
      { en: 'exert a positive influence on', zh: '对…产生积极影响' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'lessen the impact of A on B',
    set: { recommendations_json: JSON.stringify([
      { en: 'reduce the impact of A on B', zh: '减少 A 对 B 的影响' },
      { en: 'ease the pressure of A on B', zh: '缓解 A 对 B 的压力' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'be popular among...',
    set: { recommendations_json: JSON.stringify([
      { en: 'be well received among', zh: '在…中广受欢迎' },
      { en: 'enjoy popularity among', zh: '在…中受欢迎' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'be increasingly favored by...',
    set: { recommendations_json: JSON.stringify([
      { en: 'be increasingly preferred by', zh: '日益受到…的偏爱' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'be well received by...',
    set: { recommendations_json: JSON.stringify([
      { en: 'be warmly welcomed by', zh: '受到…的热烈欢迎' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'with red as the dominant color',
    set: { recommendations_json: JSON.stringify([
      { en: 'with red as the main color', zh: '以红色为主色' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'Such efforts have...',
    set: { recommendations_json: JSON.stringify([
      { en: 'These efforts have...', zh: '这些努力…' },
    ]) },
  },
  {
    deck: '翻译对应考点', focus: 'In this way, ...',
    set: { recommendations_json: JSON.stringify([
      { en: 'By doing so,', zh: '这样一来' },
      { en: 'This way,', zh: '这样' },
    ]) },
  },

  // ---------- 真题卷：释义 / 例句文本 / 推荐表达 ----------
  {
    deck: '真题卷', focus: 'soundtrack',
    set: {
      hint_zh: 'n. 电影配乐，原声带',
      answer_en: 'Studies have shown that music can reduce stress and anxiety before surgeries, and we are all attracted toward our own unique life soundtrack.',
      recommendations_json: JSON.stringify([
        { en: 'film score', zh: '电影配乐' },
        { en: 'theme song', zh: '主题曲' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'inducing',
    set: {
      hint_zh: 'vt. 引起，诱导（induce 的现在分词）',
      answer_en: 'The sounds of classical music produce a calming effect, letting pleasure-inducing dopamine in the brain that helps control attention, learning and emotional responses.',
      prompt_zh: '古典音乐的声音产生一种镇静效果，让大脑中诱导愉悦的多巴胺得以发挥作用，这种多巴胺有助于控制注意力、学习和情绪反应。',
      recommendations_json: JSON.stringify([
        { en: 'causing', zh: '引起' },
        { en: 'triggering', zh: '触发' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'dopamine',
    set: {
      hint_zh: 'n. 多巴胺（一种神经递质）',
      answer_en: 'Listening to music releases dopamine, which helps control attention, learning and emotional responses.',
      prompt_zh: '听音乐会释放多巴胺，而多巴胺有助于控制注意力、学习和情绪反应。',
    },
  },
  {
    deck: '真题卷', focus: 'turn down',
    set: {
      hint_zh: '降低，调低；拒绝',
      answer_en: "It can also turn down the body's stress response, resulting in an overall happier mood.",
      recommendations_json: JSON.stringify([
        { en: 'lower', zh: '降低' },
        { en: 'reduce', zh: '减少' },
        { en: 'refuse', zh: '拒绝' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'slept',
    set: {
      hint_zh: 'v. 睡觉（sleep 的过去式和过去分词）',
      recommendations_json: JSON.stringify([
        { en: 'dozed off', zh: '打盹' },
        { en: 'had a rest', zh: '休息了一下' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'distinctive',
    set: {
      hint_zh: 'a. 独特的，有特色的',
      recommendations_json: JSON.stringify([
        { en: 'unique', zh: '独特的' },
        { en: 'characteristic', zh: '特有的' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'alleviate',
    set: {
      answer_en: 'Even if a competent person isn\'t required, supervisors need a broad set of skills to not only identify and alleviate workplace hazards but also build a safety climate within their team that supports intervening and open communication among them.',
      recommendations_json: JSON.stringify([
        { en: 'ease', zh: '缓解' },
        { en: 'relieve', zh: '减轻' },
        { en: 'mitigate', zh: '缓和' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'mandatory',
    set: {
      hint_zh: 'a. 强制的，必须履行的',
      recommendations_json: JSON.stringify([
        { en: 'compulsory', zh: '强制的' },
        { en: 'obligatory', zh: '义务的' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'interrogation',
    set: {
      hint_zh: 'n. 审问，讯问',
      recommendations_json: JSON.stringify([
        { en: 'questioning', zh: '盘问' },
        { en: 'cross-examination', zh: '交叉询问' },
      ]),
    },
  },
  {
    deck: '真题卷', focus: 'intrinsically',
    set: {
      hint_zh: 'adv. 本质上，内在地',
      answer_en: 'The college and the community are intrinsically linked.',
      pron: '/ɪnˈtrɪn.zɪ.kli/ /ɪnˈtrɪn.zɪ.kli/',
      recommendations_json: JSON.stringify([
        { en: 'inherently', zh: '内在地' },
        { en: 'by nature', zh: '本质上' },
      ]),
    },
  },

  // ---------- 考点与例句形式对齐（原来例句用了同义改写，挖空挖的不是考点形态） ----------
  {
    deck: '翻译对应考点', focus: 'be widely applied in...',
    set: {
      answer_en: 'The technology has been widely applied in various fields.',
      prompt_zh: '这项技术已在各个领域得到广泛应用。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'be rich in resources',
    set: {
      answer_en: 'Northeast China is rich in ice and snow resources.',
      prompt_zh: '中国东北地区拥有丰富的冰雪资源。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'be popular among...',
    set: {
      answer_en: 'City walking is becoming increasingly popular among young people.',
      prompt_zh: '城市漫步在年轻人中越来越受欢迎。',
    },
  },
  {
    deck: '翻译对应考点', focus: 'be well received by...',
    set: {
      answer_en: 'Chinese films and television programs have been well received by overseas audiences.',
      prompt_zh: '中国影视作品受到海外观众的欢迎。',
    },
  },

  // ---------- 音标：错标 / 断词 / 串行 ----------
  { deck: '翻译对应考点', focus: 'symbolize...', set: { pron: '/ˈsɪm.bəl.aɪz/ /ˈsɪm.bəl.aɪz/' } },
  { deck: '翻译对应考点', focus: 'embody...', set: { pron: '/ɪmˈbɒd.i/ /ɪmˈbɑːd.i/' } },
  { deck: '翻译对应考点', focus: 'exceed...', set: { pron: '/ɪkˈsiːd/ /ɪkˈsiːd/' } },
  { deck: '翻译对应考点', focus: 'reach...', set: { pron: '/riːtʃ/ /riːtʃ/' } },
  { deck: '真题卷', focus: 'soundtrack', set: { pron: '/ˈsaʊnd.træk/ /ˈsaʊnd.træk/' } },
  { deck: '真题卷', focus: 'inducing', set: { pron: '/ɪnˈdjuː.sɪŋ/ /ɪnˈduː.sɪŋ/' } },
  { deck: '真题卷', focus: 'turn down', set: { pron: '/ˌtɜːn ˈdaʊn/ /ˌtɝːn ˈdaʊn/' } },
  { deck: '真题卷', focus: 'slept', set: { pron: '/slept/ /slept/' } },
  { deck: '真题卷', focus: 'distinctive', set: { pron: '/dɪˈstɪŋk.tɪv/ /dɪˈstɪŋk.tɪv/' } },
  { deck: '真题卷', focus: 'alleviate', set: { pron: '/əˈliː.vi.eɪt/ /əˈliː.vi.eɪt/' } },
  { deck: '真题卷', focus: 'mandatory', set: { pron: '/ˈmæn.də.tər.i/ /ˈmæn.də.tɔːr.i/' } },
  { deck: '真题卷', focus: 'interrogation', set: { pron: '/ɪnˌter.əˈɡeɪ.ʃən/ /ɪnˌter.əˈɡeɪ.ʃən/' } },
  {
    deck: '真题卷', focus: 'dopamine',
    set: {
      recommendations_json: JSON.stringify([
        { en: 'release dopamine', zh: '释放多巴胺' },
        { en: 'dopamine levels', zh: '多巴胺水平' },
      ]),
    },
  },
];

const CONTENT_COLUMNS = new Set([
  'answer_en', 'prompt_zh', 'hint_zh', 'tag', 'focus_blocks', 'pron',
  'accepted_answers', 'recommendations_json', 'alternatives_en',
]);

function backup() {
  const dir = path.join(ROOT, '.test-tmp');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, `deck-fix-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.db`);
  fs.copyFileSync(DB_PATH, target);
  return target;
}

function main() {
  const db = new Database(DB_PATH);
  const decks = db.prepare('SELECT id, name FROM translation_decks').all();
  const cards = db.prepare(`SELECT * FROM translation_cards WHERE COALESCE(deleted_at,'') = ''`).all();
  const byDeckAndFocus = new Map();
  for (const card of cards) {
    const deck = decks.find((item) => item.id === card.deck_id);
    if (!deck) continue;
    byDeckAndFocus.set(`${deck.name}||${card.focus_en}`, card);
  }

  const plan = [];
  const missing = [];
  for (const patch of PATCHES) {
    const deckNames = decks.filter((deck) => deck.name.includes(patch.deck)).map((deck) => deck.name);
    let hit = null;
    for (const deckName of deckNames) {
      const card = byDeckAndFocus.get(`${deckName}||${patch.focus}`);
      if (card) { hit = { card, deckName }; break; }
    }
    if (!hit) { missing.push(patch); continue; }
    for (const key of Object.keys(patch.set)) {
      if (!CONTENT_COLUMNS.has(key)) throw new Error(`不允许写列：${key}`);
    }
    plan.push({ ...patch, card: hit.card, deckName: hit.deckName });
  }

  console.log(`补丁 ${PATCHES.length} 条，命中 ${plan.length} 条，未命中 ${missing.length} 条`);
  for (const item of missing) console.log(`  未命中：${item.deck} / ${item.focus}`);

  // 通用清理：例句中文去掉〔…〕备注
  const stripPlan = cards
    .filter((card) => VARIANT_NOTE_TEST_RE.test(String(card.prompt_zh || '')))
    .map((card) => ({
      card,
      next: String(card.prompt_zh).replace(VARIANT_NOTE_RE, '').replace(/\s+/g, ' ').trim(),
    }));
  console.log(`例句中文去〔备注〕：${stripPlan.length} 张`);

  // 自检：改完例句后必须还能挖到考点（同一张卡可能有多条补丁，按卡合并后再验）
  const merged = new Map();
  for (const item of plan) {
    const current = merged.get(item.card.id) || { card: item.card, deckName: item.deckName, focus: item.focus, set: {} };
    Object.assign(current.set, item.set);
    merged.set(item.card.id, current);
  }
  const problems = [];
  for (const item of merged.values()) {
    const next = { ...item.card, ...item.set };
    const blocks = (() => { try { return JSON.parse(next.focus_blocks || '[]'); } catch { return []; } })();
    const matched = matchExample({ focusEn: next.focus_en, focusBlocks: blocks, exampleEn: next.answer_en });
    const template = /\b[ABXY]\b|\bsb\b|\bsth\b|\+/.test(String(next.focus_en || ''));
    if (!matched.resolved && !template) {
      problems.push(`${item.deckName} / ${item.focus} → ratio=${matched.ratio} 缺 ${(matched.missing || []).join(',')}`);
    }
  }
  if (problems.length) {
    console.log('\n改后仍挖不到考点的补丁：');
    for (const line of problems) console.log(`  ${line}`);
  }

  if (DRY) {
    for (const item of plan) console.log(`  ${item.deckName} / ${item.focus} → ${Object.keys(item.set).join(', ')}`);
    db.close();
    return;
  }

  console.log('备份：', backup());
  const now = new Date().toISOString();
  const updated = db.transaction(() => {
    let count = 0;
    for (const item of plan) {
      const keys = Object.keys(item.set);
      const sql = `UPDATE translation_cards SET ${keys.map((key) => `${key} = ?`).join(', ')}, updated_at = ? WHERE id = ?`;
      db.prepare(sql).run(...keys.map((key) => item.set[key]), now, item.card.id);
      count += 1;
    }
    for (const item of stripPlan) {
      db.prepare('UPDATE translation_cards SET prompt_zh = ?, updated_at = ? WHERE id = ?').run(item.next, now, item.card.id);
      count += 1;
    }
    return count;
  })();
  console.log(`已更新 ${updated} 张`);
  db.close();
}

main();

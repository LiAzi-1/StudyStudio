'use strict';
/**
 * 词条补全（cardEnrich）：
 * - 识别「answer_en 就是词条本身 / 为空 / 词数过少」这类没有例句的卡片；
 * - 用 enrichWord 补例句、释义、音标；
 * - 只改内容字段，不动 FSRS 调度；
 * - dryRun 不写库，分批返回剩余数量。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { makeTmpDir } = require('./helpers/tmpDir.js');
const base = makeTmpDir('card-enrich-');
const pluginRoot = path.join(base, 'plugins');
const pluginDir = path.join(pluginRoot, 'english-learning');
fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
fs.copyFileSync(
  path.join(__dirname, 'fixtures', 'english-learning', 'plugin.json'),
  path.join(pluginDir, 'plugin.json'),
);

const { createPluginDataStore } = require('../src/main/storage/pluginData.js');
const translationReview = require('../src/main/translationReview.js');
const migrate = require('../src/main/english/paper/migrate.js');
const doctor = require('../src/main/english/doctor.js');
const dataDir = require('../src/main/english/dataDir.js');
const cardEnrich = require('../src/main/english/cardEnrich.js');
const enrich = require('../src/main/english/paper/enrich.js');

const store = createPluginDataStore({ pluginRoot });
translationReview.attach({ pluginDataStore: store });
dataDir.attach({ pluginDataStore: store });
translationReview.initPluginData();
const db = store.openDatabase('english-learning', 'english-learning.db');
translationReview.ensureSchema(db);
migrate.ensureQuizSchema(db);
doctor.attach({
  pluginDataStore: store,
  ensureSchema: (target) => translationReview.ensureSchema(target),
  bundledRoot: path.join(__dirname, 'fixtures'),
  getReadSource: () => translationReview.getReadSource(),
});

test.after(() => { try { store.closeAll(); } catch { /* 忽略 */ } });

const now = '2026-12-03T00:00:00.000Z';
const DECK = 'deck_enrich';

// 全部是真实库里的典型脏数据形态
const CARDS = [
  // answer_en 就是词条本身（1965 张这种）
  { id: 'e_same', focus: 'temptation', answer: 'temptation', hint: 'n. 诱惑, 诱惑物', pron: '' },
  // 完全空
  { id: 'e_empty', focus: 'mandatory', answer: '', hint: 'a. 强制的', pron: '' },
  // 释义就是词条本身
  { id: 'e_hint_same', focus: 'authentic', answer: 'authentic', hint: 'authentic', pron: '' },
  // 正常句子，不该被动
  { id: 'e_ok', focus: 'alleviate', answer: 'The government took steps to alleviate the pressure on young families.', hint: 'vt. 减轻, 使缓和', pron: '/əˈliːvieɪt/' },
];

function seed() {
  db.prepare(`INSERT INTO translation_decks (id, name, subject, created_at, updated_at) VALUES (?, '补全测试', '英语', ?, ?)`)
    .run(DECK, now, now);
  const ins = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
       hint_zh, pron, card_kind, primary_category, extraction_status, state,
       stability, difficulty, reps, created_at, updated_at)
    VALUES (?, ?, ?, '', ?, '2099-01-01T00:00:00.000Z', ?, ?, ?, ?, 'word', 'new', 'ready', 0,
            3.5, 5.2, 4, ?, ?)
  `);
  db.transaction(() => {
    CARDS.forEach((card, i) => {
      ins.run(card.id, DECK, i + 1, card.answer, card.focus, JSON.stringify([card.focus]), card.hint, card.pron, now, now);
    });
  })();
}

// 用 stub 替换联网/AI 调用，测试只验证补全逻辑与写库
const FAKE_EXAMPLES = {
  temptation: 'He could not resist the temptation to check his phone.',
  mandatory: 'Wearing a helmet is mandatory for all riders.',
  authentic: 'The museum confirmed that the painting was authentic.',
  alleviate: 'Nothing could alleviate the pain.',
};
const originalEnrichWord = enrich.enrichWord;
enrich.enrichWord = async ({ word } = {}) => ({
  ok: true,
  word,
  phonetic: { uk: '/test/', us: '' },
  phoneticDisplay: '/test/',
  translation: `释义-${word}`,
  pos: 'n.',
  meanings: [{ pos: 'n.', zh: `释义-${word}` }],
  examples: FAKE_EXAMPLES[word] ? [{ en: FAKE_EXAMPLES[word], zh: `译文-${word}`, source: 'test' }] : [],
  roots: [],
  degraded: '',
  warnings: [],
});
test.after(() => { enrich.enrichWord = originalEnrichWord; });

test('looksLikeSentence 识别「没有例句」的形态', () => {
  assert.equal(cardEnrich.looksLikeSentence('temptation', 'temptation'), false, '例句等于词条');
  assert.equal(cardEnrich.looksLikeSentence('Temptation', 'temptation'), false, '大小写不同也算同一个');
  assert.equal(cardEnrich.looksLikeSentence('', 'temptation'), false, '空');
  assert.equal(cardEnrich.looksLikeSentence('a cat', 'cat'), false, '词数过少');
  assert.equal(
    cardEnrich.looksLikeSentence('A)alleviate I)loose B)clarity J)majestic C)cognitive K)mandatory', 'alleviate'),
    false,
    '选项表',
  );
  assert.equal(
    cardEnrich.looksLikeSentence('He could not resist the temptation to check his phone.', 'temptation'),
    true,
  );
});

test('mentions 能匹配常见词形变化', () => {
  assert.equal(cardEnrich.mentions('Bamboo symbolizes integrity.', 'symbolize'), true);
  assert.equal(cardEnrich.mentions('She studied hard.', 'study'), true);
  assert.equal(cardEnrich.mentions('They are running fast.', 'run'), true);
  assert.equal(cardEnrich.mentions('This sentence has nothing.', 'temptation'), false);
});

test('findPending 按缺口分类统计，正常句子不入队', () => {
  seed();
  const found = cardEnrich.findPending(db, 10);
  assert.equal(found.total, 3, 'e_ok 不该入队');
  assert.equal(found.breakdown.noExample, 3);
  assert.equal(found.breakdown.noHint, 1, '只有 e_hint_same 缺释义');
  const ids = found.pending.map((c) => c.id).sort();
  assert.deepEqual(ids, ['e_empty', 'e_hint_same', 'e_same']);
});

test('dryRun 只统计不写库', async () => {
  const before = db.prepare('SELECT answer_en, hint_zh, pron FROM translation_cards WHERE id = ?').get('e_same');
  const result = await cardEnrich.enrichCards({ database: db, limit: 10, dryRun: true });
  assert.equal(result.ok, true);
  assert.equal(result.repaired, 0);
  assert.equal(result.total, 3);
  const after = db.prepare('SELECT answer_en, hint_zh, pron FROM translation_cards WHERE id = ?').get('e_same');
  assert.deepEqual(after, before);
});

test('enrichCards 补例句、释义与音标，且不动复习调度', async () => {
  const fsrsBefore = db.prepare(
    'SELECT id, state, due_at, stability, difficulty, reps, lapses FROM translation_cards ORDER BY id',
  ).all();

  const result = await cardEnrich.enrichCards({ database: db, limit: 10 });
  assert.equal(result.ok, true);
  assert.equal(result.repaired, 3, '三张脏卡都应补全');
  assert.equal(result.remaining, 0);

  const same = db.prepare('SELECT answer_en, prompt_zh, hint_zh, pron FROM translation_cards WHERE id = ?').get('e_same');
  assert.equal(same.answer_en, FAKE_EXAMPLES.temptation, '例句应替换为真实句子');
  assert.equal(same.pron, '/test/', '音标应补齐');

  const empty = db.prepare('SELECT answer_en, prompt_zh FROM translation_cards WHERE id = ?').get('e_empty');
  assert.equal(empty.answer_en, FAKE_EXAMPLES.mandatory);
  assert.equal(empty.prompt_zh, '译文-mandatory', '例句自带中文翻译时同步到题面');

  const hintSame = db.prepare('SELECT hint_zh FROM translation_cards WHERE id = ?').get('e_hint_same');
  assert.equal(hintSame.hint_zh, '释义-authentic', '释义等于词条时应替换');

  // 正常句子那张不该被改写
  const ok = db.prepare('SELECT answer_en FROM translation_cards WHERE id = ?').get('e_ok');
  assert.equal(ok.answer_en, 'The government took steps to alleviate the pressure on young families.');

  const fsrsAfter = db.prepare(
    'SELECT id, state, due_at, stability, difficulty, reps, lapses FROM translation_cards ORDER BY id',
  ).all();
  assert.deepEqual(fsrsAfter, fsrsBefore, '复习调度字段不应被改动');
});

test('补全后自检不再报 E-CARD-002，重复执行幂等', async () => {
  const pending = cardEnrich.findPending(db, 1);
  assert.equal(pending.total, 0, `补全后仍有 ${pending.total} 张待补全：${pending.pending.map((c) => c.id + '/' + c.focus_en + '/' + JSON.stringify(c.answer_en)).join(' | ')}`);
  const check = doctor.selfCheck();
  const item = (check.items || []).find((x) => x.code === 'E-CARD-002') || null;
  assert.equal(item, null, `补全后不应再报缺例句：${item ? item.detail : ''}`);

  const again = await cardEnrich.enrichCards({ database: db, limit: 10 });
  assert.equal(again.repaired, 0);
  assert.equal(again.remaining, 0);
});

test('enrichWord 拿不到可用例句时保留原值，不写空', async () => {
  db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
       hint_zh, pron, card_kind, primary_category, extraction_status, state, created_at, updated_at)
    VALUES ('e_noex', ?, 99, '', 'obscureword', '2099-01-01T00:00:00.000Z', 'obscureword', '["obscureword"]',
            '', '', 'word', 'new', 'ready', 0, ?, ?)
  `).run(DECK, now, now);

  const result = await cardEnrich.enrichCards({ database: db, limit: 5 });
  const row = db.prepare('SELECT answer_en, hint_zh FROM translation_cards WHERE id = ?').get('e_noex');
  // stub 没有给 obscureword 例句，answer_en 保持原样（等于词条），但释义被补上
  assert.equal(row.answer_en, 'obscureword');
  assert.equal(row.hint_zh, '释义-obscureword');
  assert.equal(result.ok, true);
});

test('enrichAll 拍一次快照跑完全部待补卡，并按批回调进度', async () => {
  // 上一条用例里 obscureword 拿不到例句，这里补上，让队列能真正清空
  FAKE_EXAMPLES.obscureword = 'The meaning of that obscureword was lost on me.';

  const progress = [];
  const result = await cardEnrich.enrichAll({
    database: db,
    batch: 1,
    onProgress: (item) => progress.push(item),
  });

  assert.equal(result.ok, true);
  assert.equal(result.total, 1);
  assert.equal(result.done, 1);
  assert.equal(result.repaired, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.remaining, 0, '跑完快照后不应再有待补卡');
  assert.equal(result.stopped, false);
  assert.equal(progress.length, 1, '一张卡按每批 1 张应回调一次');
  assert.deepEqual(
    { total: progress[0].total, done: progress[0].done, remaining: progress[0].remaining },
    { total: 1, done: 1, remaining: 0 },
  );

  const row = db.prepare('SELECT answer_en FROM translation_cards WHERE id = ?').get('e_noex');
  assert.equal(row.answer_en, FAKE_EXAMPLES.obscureword, '一次性补全也应把例句写进去');
});

test('enrichAll 支持限量与中途停止', async () => {
  const ins = db.prepare(`
    INSERT INTO translation_cards
      (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
       hint_zh, pron, card_kind, primary_category, extraction_status, state, created_at, updated_at)
    VALUES (?, ?, ?, '', ?, '2099-01-01T00:00:00.000Z', ?, ?, '', '', 'word', 'new', 'ready', 0, ?, ?)
  `);
  ['stopone', 'stoptwo', 'stopthree'].forEach((word, i) => {
    FAKE_EXAMPLES[word] = `She wrote the word ${word} on the blackboard.`;
    ins.run(`es_${i}`, DECK, 300 + i, word, word, JSON.stringify([word]), now, now);
  });

  // 限量：只补 1 张，剩下 2 张留给下一次
  const limited = await cardEnrich.enrichAll({ database: db, batch: 5, maxCards: 1 });
  assert.equal(limited.total, 1);
  assert.equal(limited.done, 1);
  assert.equal(limited.remaining, 2);

  // 中途停止：第一批跑完就收尾，不把剩下的也跑掉
  let checks = 0;
  const stopped = await cardEnrich.enrichAll({
    database: db,
    batch: 1,
    shouldStop: () => { checks += 1; return checks > 1; },
  });
  assert.equal(stopped.stopped, true);
  assert.equal(stopped.done, 1);
  assert.equal(stopped.remaining, 1, '停止后应还剩一张没补');

  // 收尾：把剩下的一张补完，确认队列能真正清零
  const rest = await cardEnrich.enrichAll({ database: db, batch: 5 });
  assert.equal(rest.remaining, 0);
  assert.equal(rest.failed, 0);
});

test('例句中文对不上时只重译例句译文，不换英文例句', async () => {
  const originalTranslate = enrich.translateSentence;
  enrich.translateSentence = async ({ text }) => ({ ok: true, zh: `译文：${String(text).slice(0, 12)}` });
  try {
    const answer = 'The quick brown fox jumped over the lazy dog.';
    db.prepare(`
      INSERT INTO translation_cards
        (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
         hint_zh, pron, card_kind, primary_category, extraction_status, state, created_at, updated_at)
      VALUES ('e_zh', ?, 401, ?, ?, '2099-01-01T00:00:00.000Z', 'mismatchword', '["mismatchword"]',
              ?, '/mɪs/', 'word', 'new', 'ready', 0, ?, ?)
    `).run(DECK, 'n. 词条释义', answer, 'n. 词条释义', now, now);

    const row = db.prepare('SELECT id, focus_en, answer_en, prompt_zh, hint_zh, pron FROM translation_cards WHERE id = ?').get('e_zh');
    const issues = cardEnrich.issuesOf(row);
    assert.equal(issues.sentenceZhMismatch, true, 'prompt_zh 与 hint_zh 相同应判为「例句中文对不上」');

    const result = await cardEnrich.enrichOne({ database: db, cardId: 'e_zh' });
    assert.equal(result.ok, true);
    assert.equal(result.repaired, 1);

    const after = db.prepare('SELECT answer_en, prompt_zh, hint_zh FROM translation_cards WHERE id = ?').get('e_zh');
    assert.equal(after.answer_en, answer, '英文例句不该被替换');
    assert.equal(after.hint_zh, 'n. 词条释义', '词条释义不该被动');
    assert.ok(after.prompt_zh.startsWith('译文：'), `例句译文应换成这句的翻译，实际是 ${after.prompt_zh}`);
    assert.equal(cardEnrich.issuesOf({ ...row, ...after }).sentenceZhMismatch, false, '补完后不该再判为对不上');
  } finally {
    enrich.translateSentence = originalTranslate;
  }
});

test('例句没有中文译文时宁可不写，也不制造新的「中文对不上」', async () => {
  const originalWord = enrich.enrichWord;
  const originalTranslate = enrich.translateSentence;
  // 在线词典只给英文句子、没有中文；AI 又不可用（额度耗尽）
  enrich.enrichWord = async ({ word } = {}) => ({
    ok: true,
    word,
    phoneticDisplay: '/test/',
    translation: '释义',
    examples: [{ en: 'This sentence does contain targetword in the middle of it.', source: 'dictionaryapi' }],
    degraded: 'no_ai',
    warnings: [],
  });
  enrich.translateSentence = async () => ({ ok: false, message: '402 Insufficient Balance' });
  try {
    db.prepare(`
      INSERT INTO translation_cards
        (id, deck_id, source_no, prompt_zh, answer_en, due_at, focus_en, focus_blocks,
         hint_zh, pron, card_kind, primary_category, extraction_status, state, created_at, updated_at)
      VALUES ('e_nozh', ?, 402, 'n. 词条释义', 'targetword', '2099-01-01T00:00:00.000Z', 'targetword', '["targetword"]',
              'n. 词条释义', '', 'word', 'new', 'ready', 0, ?, ?)
    `).run(DECK, now, now);

    const result = await cardEnrich.enrichOne({ database: db, cardId: 'e_nozh' });
    assert.equal(result.ok, true);
    assert.equal(result.repaired, 0, '没有译文就不该写例句');
    assert.equal(result.degraded, 'translate_failed');

    const after = db.prepare('SELECT answer_en, prompt_zh FROM translation_cards WHERE id = ?').get('e_nozh');
    assert.equal(after.answer_en, 'targetword', '英文例句不该被写进去');
    assert.equal(after.prompt_zh, 'n. 词条释义', '中文不该被改');

    // 402 必须说成「额度不足」，不能只回一句「补不出来」
    assert.match(result.message, /额度不足|402/);

    enrich.translateSentence = async () => ({ ok: false, message: '未配置 AI，无法翻译例句' });
    const noAi = await cardEnrich.enrichOne({ database: db, cardId: 'e_nozh' });
    assert.equal(noAi.repaired, 0);
    assert.match(noAi.message, /未配置 AI/);
  } finally {
    enrich.enrichWord = originalWord;
    enrich.translateSentence = originalTranslate;
    db.prepare('DELETE FROM translation_cards WHERE id = ?').run('e_nozh');
  }
});

test('enrichOne 对不存在的词条返回明确错误', async () => {
  const result = await cardEnrich.enrichOne({ database: db, cardId: 'not_exists' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'E-CARD-404');
  const empty = await cardEnrich.enrichOne({ database: db, cardId: '' });
  assert.equal(empty.ok, false);
  assert.equal(empty.code, 'E-CARD-004');
});

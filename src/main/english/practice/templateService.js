'use strict';
/**
 * 卡片模板服务（T-M2-02 ~ T-M2-05）。
 * 只写 template_id / template_snapshot / template_applies；不追溯改写卡片内容字段。
 */

const { validateTemplate, parseTemplate, normalizeQuestionTypes } = require('./templateSchema.js');

const ctx = { getDb: null };
const applyTokens = new Map();

const BUILTIN_TEMPLATES = [
  {
    id: 'builtin-default', name: '默认默写', description: '正面触发词，反面答案与例句',
    frontFields: [{ key: 'f1', source: 'hint_zh', label: '触发词', stage: 'prompt', order: 1 }],
    backFields: [
      { key: 'b1', source: 'focus_en', label: '考点词组', stage: 'result', order: 2 },
      { key: 'b2', source: 'example_en', label: '例句', stage: 'result', order: 3 },
    ],
    questionTypes: { write: true, spell: true, shadow: true, quiz: true },
  },
  {
    id: 'builtin-minimal', name: '极简仅默写', description: '只保留默写题型，关闭拼写/跟打/自测',
    frontFields: [{ key: 'f1', source: 'hint_zh', label: '触发词', stage: 'prompt', order: 1 }],
    backFields: [{ key: 'b1', source: 'focus_en', label: '考点词组', stage: 'result', order: 2 }],
    questionTypes: { write: true, spell: false, shadow: false, quiz: false },
  },
  {
    id: 'builtin-quiz', name: '自测优先', description: '四题型全开，附注与避坑一并展示',
    frontFields: [{ key: 'f1', source: 'hint_zh', label: '触发词', stage: 'prompt', order: 1 }],
    backFields: [
      { key: 'b1', source: 'focus_en', label: '考点词组', stage: 'result', order: 2 },
      { key: 'b2', source: 'pitfall', label: '避坑', stage: 'result', order: 3 },
    ],
    questionTypes: { write: true, spell: true, shadow: true, quiz: true },
  },
];

function attach(options = {}) {
  if (options.getDb) ctx.getDb = options.getDb;
}

function db() {
  if (!ctx.getDb) throw new Error('模板服务尚未初始化');
  return ctx.getDb();
}

function makeId(prefix) {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function ensureBuiltins() {
  const database = db();
  const insert = database.prepare(`
    INSERT OR IGNORE INTO card_templates (
      id, name, fields, front_fields, back_fields, question_types,
      description, is_builtin, status, is_default, deck_id, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'active', 0, NULL, 1, ?, ?)
  `);
  const now = new Date().toISOString();
  for (const template of BUILTIN_TEMPLATES) {
    insert.run(
      template.id, template.name,
      JSON.stringify([...template.frontFields, ...template.backFields]),
      JSON.stringify(template.frontFields), JSON.stringify(template.backFields),
      JSON.stringify(template.questionTypes), template.description, now, now,
    );
  }
}

function listTemplates({ deckId = '' } = {}) {
  ensureBuiltins();
  const rows = db().prepare(`
    SELECT * FROM card_templates
    WHERE deck_id IS NULL OR deck_id = ?
    ORDER BY is_builtin DESC, sort_order ASC, created_at ASC
  `).all(String(deckId || ''));
  return rows.map(parseTemplate);
}

function saveTemplate(definition = {}) {
  ensureBuiltins();
  const database = db();
  const existing = database.prepare('SELECT * FROM card_templates').all().map(parseTemplate);
  const checked = validateTemplate(definition, { existing });
  if (!checked.ok) return { ok: false, code: checked.errors[0], errors: checked.errors };
  const normalized = checked.normalized;
  const now = new Date().toISOString();

  if (normalized.id) {
    const current = database.prepare('SELECT * FROM card_templates WHERE id = ?').get(normalized.id);
    if (!current) return { ok: false, code: 'E-TPL-002' };
    if (Number(current.is_builtin) === 1) return { ok: false, code: 'E-TPL-003' };
    if (normalized.isDefault) {
      database.prepare('UPDATE card_templates SET is_default = 0 WHERE deck_id = ?').run(normalized.deckId || null);
    }
    database.prepare(`
      UPDATE card_templates SET
        name = ?, description = ?, front_fields = ?, back_fields = ?, fields = ?,
        question_types = ?, is_default = ?, version = version + 1, updated_at = ?
      WHERE id = ?
    `).run(
      normalized.name, normalized.description,
      JSON.stringify(normalized.frontFields), JSON.stringify(normalized.backFields),
      JSON.stringify([...normalized.frontFields, ...normalized.backFields]),
      JSON.stringify(normalized.questionTypes), normalized.isDefault ? 1 : 0, now, normalized.id,
    );
    return { ok: true, template: parseTemplate(database.prepare('SELECT * FROM card_templates WHERE id = ?').get(normalized.id)) };
  }

  const id = makeId('tpl');
  if (normalized.isDefault) {
    database.prepare('UPDATE card_templates SET is_default = 0 WHERE deck_id = ?').run(normalized.deckId || null);
  }
  database.prepare(`
    INSERT INTO card_templates (
      id, name, fields, front_fields, back_fields, question_types,
      description, is_builtin, status, is_default, deck_id, version, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'active', ?, ?, 1, ?, ?)
  `).run(
    id, normalized.name,
    JSON.stringify([...normalized.frontFields, ...normalized.backFields]),
    JSON.stringify(normalized.frontFields), JSON.stringify(normalized.backFields),
    JSON.stringify(normalized.questionTypes), normalized.description,
    normalized.isDefault ? 1 : 0, normalized.deckId || null, now, now,
  );
  return { ok: true, template: parseTemplate(database.prepare('SELECT * FROM card_templates WHERE id = ?').get(id)) };
}

function archiveTemplate({ id, confirm = false } = {}) {
  if (confirm !== true) return { ok: false, code: 'E-CONFIRM-REQUIRED' };
  const database = db();
  const row = database.prepare('SELECT * FROM card_templates WHERE id = ?').get(String(id || ''));
  if (!row) return { ok: false, code: 'E-TPL-002' };
  if (Number(row.is_builtin) === 1) return { ok: false, code: 'E-TPL-003' };
  database.prepare("UPDATE card_templates SET status = 'archived', updated_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
  return { ok: true };
}

function selectCards({ scope = 'deck', deckId = '', cardIds = [], filter = {} } = {}) {
  const clauses = ['COALESCE(legacy, 0) = 0', 'deleted_at IS NULL', "extraction_status = 'ready'"];
  const params = [];
  if (scope === 'single') {
    if (!cardIds.length) return [];
    clauses.push(`id IN (${cardIds.map(() => '?').join(',')})`);
    params.push(...cardIds);
  } else if (scope === 'deck') {
    if (!deckId) return [];
    clauses.push('deck_id = ?');
    params.push(deckId);
  } else if (scope === 'filter') {
    if (filter.deckId) { clauses.push('deck_id = ?'); params.push(filter.deckId); }
    if (filter.tag) { clauses.push('tag = ?'); params.push(filter.tag); }
    if (filter.category) {
      const { clause, params: catParams } = require('../category.js').categorySql(filter.category);
      if (clause) { clauses.push(clause); params.push(...catParams); }
    }
  }
  return db().prepare(`
    SELECT id, deck_id FROM translation_cards
    WHERE ${clauses.join(' AND ')}
  `).all(...params);
}

function previewApply({ templateId, scope = 'deck', deckId = '', cardIds = [], filter = {} } = {}) {
  const template = db().prepare('SELECT * FROM card_templates WHERE id = ?').get(String(templateId || ''));
  if (!template) return { ok: false, code: 'E-TPL-002' };
  if (template.status !== 'active') return { ok: false, code: 'E-TPL-004' };
  const parsed = parseTemplate(template);
  const cards = selectCards({ scope, deckId, cardIds, filter });
  if (cards.length > 500) return { ok: false, code: 'E-TPL-004', message: '影响卡片超过 500 张，请分批套用' };

  const token = makeId('applytoken');
  applyTokens.set(token, { templateId: parsed.id, version: parsed.version, cardIds: cards.map((card) => card.id), expiresAt: Date.now() + 10 * 60 * 1000 });

  return {
    ok: true,
    applyToken: token,
    preview: {
      templateName: parsed.name,
      templateVersion: parsed.version,
      scope,
      affected: cards.length,
      questionTypes: parsed.questionTypes,
      frontCount: parsed.frontFields.length,
      backCount: parsed.backFields.length,
      noteSafe: true,
      snapshotPolicy: 'per-card',
      rollbackDays: 7,
    },
  };
}

function applyTemplate({ applyToken, confirmText = '', confirm = false, scope = 'deck' } = {}) {
  if (confirm !== true) return { ok: false, code: 'E-TPL-005' };
  const token = applyTokens.get(String(applyToken || ''));
  if (!token || token.expiresAt < Date.now()) return { ok: false, code: 'E-TPL-004' };

  const database = db();
  const template = database.prepare('SELECT * FROM card_templates WHERE id = ?').get(token.templateId);
  if (!template || Number(template.version) !== token.version) return { ok: false, code: 'E-TPL-004' };

  const parsed = parseTemplate(template);
  if (String(confirmText || '').trim() !== parsed.name && scope !== 'single') return { ok: false, code: 'E-TPL-005' };

  const applyId = makeId('apply');
  const now = new Date().toISOString();
  const snapshot = [];
  const failed = [];

  try {
    database.transaction(() => {
      const update = database.prepare(`
        UPDATE translation_cards SET template_id = ?, template_snapshot = ?, updated_at = ? WHERE id = ?
      `);
      const read = database.prepare('SELECT id, template_id, template_snapshot FROM translation_cards WHERE id = ?');
      for (const cardId of token.cardIds) {
        const current = read.get(cardId);
        if (!current) { failed.push({ cardId, code: 'E-TPL-006' }); throw new Error('card-missing'); }
        snapshot.push({ cardId, prevTemplateId: current.template_id || '', prevSnapshot: current.template_snapshot || '' });
        const cardSnapshot = {
          applyId, templateId: parsed.id, version: parsed.version,
          frontFields: parsed.frontFields, backFields: parsed.backFields,
          questionTypes: parsed.questionTypes,
          prevTemplateId: current.template_id || '', prevSnapshot: current.template_snapshot || '',
          appliedAt: now,
        };
        update.run(parsed.id, JSON.stringify(cardSnapshot), now, cardId);
      }
      database.prepare(`
        INSERT INTO template_applies (id, template_id, applied_at, affected, snapshot, rolled_back_at)
        VALUES (?, ?, ?, ?, ?, NULL)
      `).run(applyId, parsed.id, now, token.cardIds.length, JSON.stringify(snapshot));
    })();
  } catch (error) {
    return { ok: false, code: 'E-TPL-006', message: '套用失败已回滚', failed };
  }

  applyTokens.delete(String(applyToken));
  return { ok: true, applyId, affected: token.cardIds.length };
}

function rollbackApply({ applyId, confirm = false } = {}) {
  if (confirm !== true) return { ok: false, code: 'E-CONFIRM-REQUIRED' };
  const database = db();
  const apply = database.prepare('SELECT * FROM template_applies WHERE id = ?').get(String(applyId || ''));
  if (!apply || apply.rolled_back_at) return { ok: false, code: 'E-TPL-004' };
  const appliedAt = new Date(apply.applied_at).getTime();
  if (Date.now() - appliedAt > 7 * 24 * 60 * 60 * 1000) return { ok: false, code: 'E-TPL-005' };

  const snapshot = JSON.parse(apply.snapshot || '[]');
  const now = new Date().toISOString();
  database.transaction(() => {
    const update = database.prepare('UPDATE translation_cards SET template_id = ?, template_snapshot = ?, updated_at = ? WHERE id = ?');
    for (const item of snapshot) {
      update.run(item.prevTemplateId || null, item.prevSnapshot || null, now, item.cardId);
    }
    database.prepare('UPDATE template_applies SET rolled_back_at = ? WHERE id = ?').run(now, apply.id);
  })();
  return { ok: true, restored: snapshot.length };
}

module.exports = {
  BUILTIN_TEMPLATES,
  attach,
  ensureBuiltins,
  listTemplates,
  saveTemplate,
  archiveTemplate,
  previewApply,
  applyTemplate,
  rollbackApply,
};
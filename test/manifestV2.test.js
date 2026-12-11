'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const manifest = require('../src/main/plugins/manifest.js');

const ELECTRICAL = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'plugins', 'electrical-analysis.plugin.json'),
  'utf8',
));

const CIRCUIT_FIXTURE = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'plugins', 'circuit-diagram.plugin.json'),
  'utf8',
));

const MACHINES_FIXTURE = JSON.parse(fs.readFileSync(
  path.join(__dirname, 'fixtures', 'plugins', 'electrical-machines-diagram.plugin.json'),
  'utf8',
));

function withoutKeys(source, keys) {
  const copy = { ...source };
  for (const key of keys) delete copy[key];
  return copy;
}

function practiceManifest(overrides = {}) {
  return {
    schemaVersion: 2,
    kind: 'practice',
    id: 'english-learning',
    name: '英语学习插件',
    version: '0.1.0',
    description: '中译英练习与复习卡片，数据独立存放于插件目录。',
    author: 'StudyStudio 内置',
    disciplines: ['英语'],
    inputs: ['questionText'],
    outputs: [],
    capabilities: ['input:read', 'cards:read', 'cards:write', 'review:schedule'],
    dataSchemaVersion: 1,
    engines: [],
    ...overrides,
  };
}

function analysisV2(overrides = {}) {
  return {
    ...ELECTRICAL,
    schemaVersion: 2,
    kind: 'analysis',
    dataSchemaVersion: 1,
    ...overrides,
  };
}

test('v1 存量清单仍然通过校验', () => {
  const result = manifest.validateManifest(ELECTRICAL);
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.equal(result.plugin.schemaVersion, 1);
  assert.equal(result.plugin.kind, 'analysis');
  assert.equal(result.plugin.capabilities.length, 6);
});

test('v1 清单不要求目录名等于 id', () => {
  const result = manifest.validateManifest(ELECTRICAL, { dirName: 'another-dir' });
  assert.equal(result.ok, true);
});

test('v2 analysis 清单通过并回填实际 schemaVersion', () => {
  const result = manifest.validateManifest(analysisV2({ id: 'electrical-analysis-2' }), { dirName: 'electrical-analysis-2' });
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.equal(result.plugin.schemaVersion, 2);
  assert.equal(result.plugin.kind, 'analysis');
});

test('v2 practice 清单允许空 engines 与无提示词', () => {
  const result = manifest.validateManifest(practiceManifest(), { dirName: 'english-learning' });
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.equal(result.plugin.kind, 'practice');
  assert.deepEqual(result.plugin.engines, []);
  assert.equal(result.plugin.prompts.extract, '');
});

test('未知 schemaVersion 返回需要更新应用的明确提示', () => {
  const result = manifest.validateManifest({ ...ELECTRICAL, schemaVersion: 3 });
  assert.equal(result.ok, false);
  assert.match(result.errors[0], /需要更新应用版本/);
});

test('v2 大写 id 被拒绝', () => {
  const result = manifest.validateManifest(practiceManifest({ id: 'EnglishLearning' }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('小写字母')));
});

test('v2 目录名与 id 不一致被拒绝', () => {
  const result = manifest.validateManifest(practiceManifest(), { dirName: 'other-dir' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('目录名')));
});

test('v2 practice 申请 ai:extract 被拒绝', () => {
  const result = manifest.validateManifest(practiceManifest({ capabilities: ['input:read', 'ai:extract'] }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('不支持的权限声明')));
});

test('v2 非法 kind 被拒绝', () => {
  const result = manifest.validateManifest(practiceManifest({ kind: 'script' }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('kind 必须是')));
});

test('v2 dataSchemaVersion 非正整数被拒绝', () => {
  const result = manifest.validateManifest(practiceManifest({ dataSchemaVersion: 0 }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('dataSchemaVersion')));
});

test('v2 analysis 缺少 engine 被拒绝', () => {
  const result = manifest.validateManifest(analysisV2({ engines: [] }));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('至少声明一个 engine')));
});

test('清单名称与说明拒绝脚本片段', () => {
  const nameResult = manifest.validateManifest(practiceManifest({ name: '<script>alert(1)</script>' }));
  assert.equal(nameResult.ok, false);
  const descResult = manifest.validateManifest(practiceManifest({ description: 'javascript:alert(1)' }));
  assert.equal(descResult.ok, false);
});

test('能力常量已扩展到 10 项且练习白名单独立', () => {
  assert.equal(manifest.CAPABILITY_IDS.length, 10);
  assert.deepEqual(manifest.PLUGIN_KINDS, ['analysis', 'practice']);
  assert.deepEqual(manifest.PRACTICE_CAPABILITY_IDS, ['input:read', 'cards:read', 'cards:write', 'review:schedule', 'ai:generate']);
});

test('非对象清单返回错误而不是抛异常', () => {
  assert.equal(manifest.validateManifest(null).ok, false);
  assert.equal(manifest.validateManifest([]).ok, false);
  assert.equal(manifest.validateManifest('x').ok, false);
});
test('无分发字段的旧清单通过校验但标记不可安装', () => {
  const result = manifest.validateManifest(ELECTRICAL);
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.equal(result.plugin.installable, false);
  assert.equal(result.plugin.installBlockedReason, '未配置更新源');
  assert.equal(result.plugin.availabilityReason, '');
});

test('完整分发字段的 v2 清单可安装并保留全部字段', () => {
  const result = manifest.validateManifest(CIRCUIT_FIXTURE, { dirName: 'circuit-diagram' });
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.equal(result.plugin.installable, true);
  assert.equal(result.plugin.repository, 'https://github.com/LiAzi-1/studystudio-plugin-circuit-diagram');
  assert.deepEqual(result.plugin.updateSource, {
    provider: 'github',
    channel: 'release',
    tagPrefix: 'v',
    assetName: 'plugin.zip',
    manifestAssetName: 'plugin.json',
    publisher: 'LiAzi-1',
  });
  assert.deepEqual(result.plugin.checksum, {
    algorithm: 'sha256',
    value: 'a'.repeat(64),
    target: 'plugin.zip',
  });
  assert.equal(result.plugin.minAppVersion, '0.7.6');
  assert.equal(result.plugin.match.priority, 10);
  assert.deepEqual(result.plugin.extras, {});
});

test('电机学图示清单通过且引擎限定为 phasor', () => {
  const result = manifest.validateManifest(MACHINES_FIXTURE, { dirName: 'electrical-machines-diagram' });
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.deepEqual(result.plugin.engines, ['phasor']);
  assert.equal(result.plugin.installable, true);
});

test('半套分发字段只影响可安装性，不影响本地校验', () => {
  const result = manifest.validateManifest(withoutKeys(CIRCUIT_FIXTURE, ['updateSource', 'checksum']));
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.equal(result.plugin.installable, false);
  assert.equal(result.plugin.installBlockedReason, '未配置更新源');
});

test('checksum 算法或格式非法时拒绝', () => {
  const badAlgorithm = manifest.validateManifest({
    ...CIRCUIT_FIXTURE,
    checksum: { ...CIRCUIT_FIXTURE.checksum, algorithm: 'md5' },
  });
  assert.equal(badAlgorithm.ok, false);
  assert.ok(badAlgorithm.errors.some((item) => item.includes('sha256')));
  for (const value of ['A'.repeat(64), 'abc']) {
    const result = manifest.validateManifest({
      ...CIRCUIT_FIXTURE,
      checksum: { ...CIRCUIT_FIXTURE.checksum, value },
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((item) => item.includes('64 位小写')));
  }
});

test('checksum.target 必须与 assetName 一致', () => {
  const result = manifest.validateManifest({
    ...CIRCUIT_FIXTURE,
    checksum: { ...CIRCUIT_FIXTURE.checksum, target: 'other.zip' },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('checksum.target')));
});

test('publisher 必须与 repository owner 一致', () => {
  const result = manifest.validateManifest({
    ...CIRCUIT_FIXTURE,
    updateSource: { ...CIRCUIT_FIXTURE.updateSource, publisher: 'someone-else' },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('publisher')));
});

test('repository 非 HTTPS GitHub 形式被拒绝', () => {
  for (const repository of [
    'http://github.com/LiAzi-1/studystudio-plugin-circuit-diagram',
    'https://github.com/LiAzi-1/studystudio-plugin-circuit-diagram/',
    'https://github.com/LiAzi-1/studystudio-plugin-circuit-diagram?tab=readme',
  ]) {
    const result = manifest.validateManifest({ ...CIRCUIT_FIXTURE, repository });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((item) => item.includes('repository')));
  }
});

test('minAppVersion 非语义化版本被拒绝', () => {
  const result = manifest.validateManifest({ ...CIRCUIT_FIXTURE, minAppVersion: '0.8' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('minAppVersion')));
});

test('match.priority 越界被拒绝且缺省为 0', () => {
  const overflow = manifest.validateManifest({ ...CIRCUIT_FIXTURE, match: { ...CIRCUIT_FIXTURE.match, priority: 101 } });
  assert.equal(overflow.ok, false);
  assert.ok(overflow.errors.some((item) => item.includes('match.priority')));

  const missing = manifest.validateManifest({
    ...CIRCUIT_FIXTURE,
    match: { categoryKeys: CIRCUIT_FIXTURE.match.categoryKeys, keywords: CIRCUIT_FIXTURE.match.keywords },
  });
  assert.equal(missing.ok, true);
  assert.equal(missing.plugin.match.priority, 0);
});

test('未知顶层字段保留到 extras 且不参与运行', () => {
  const result = manifest.validateManifest({ ...CIRCUIT_FIXTURE, futureField: { enabled: true } });
  assert.equal(result.ok, true);
  assert.deepEqual(result.plugin.extras.futureField, { enabled: true });
});

test('validateDistribution 与 validateManifest 结论一致', () => {
  const distributed = manifest.validateDistribution(CIRCUIT_FIXTURE);
  assert.equal(distributed.ok, true);
  assert.equal(distributed.distribution.installable, true);

  const legacy = manifest.validateDistribution(ELECTRICAL);
  assert.equal(legacy.ok, true);
  assert.equal(legacy.distribution.installable, false);
  assert.equal(legacy.distribution.installBlockedReason, '未配置更新源');
});
test('未注册引擎被硬拒绝并提示需要更新应用', () => {
  const result = manifest.validateManifest({ ...CIRCUIT_FIXTURE, engines: ['digital'] });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('不在应用白名单内')));
});

test('analysis 插件申请网络或执行能力被拒绝', () => {
  for (const capability of ['network', 'exec']) {
    const result = manifest.validateManifest({
      ...CIRCUIT_FIXTURE,
      capabilities: [...CIRCUIT_FIXTURE.capabilities, capability],
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((item) => item.includes('不支持的权限声明')));
  }
});

test('analysis 插件缺少读题或讲解提示词被拒绝', () => {
  const result = manifest.validateManifest({ ...CIRCUIT_FIXTURE, prompts: { extract: '', explain: '' } });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('prompts.extract')));
  assert.ok(result.errors.some((item) => item.includes('prompts.explain')));
});

test('清单大小限制为 256KB', () => {
  assert.equal(manifest.MAX_MANIFEST_BYTES, 256 * 1024);
  assert.equal(manifest.isManifestOversize(256 * 1024), false);
  assert.equal(manifest.isManifestOversize(256 * 1024 + 1), true);
  assert.equal(manifest.isManifestOversize('not-a-number'), false);
});

test('引擎白名单新增 control 与 math，前四项顺序不变', () => {
  assert.deepEqual(manifest.ENGINE_IDS, ['circuit', 'one-line', 'phasor', 'powerSystem', 'control', 'math']);
  assert.equal(manifest.ENGINE_IDS.length, 6);
  assert.deepEqual(manifest.ENGINE_IDS.slice(0, 4), ['circuit', 'one-line', 'phasor', 'powerSystem']);
  assert.equal(manifest.ANALYSIS_VERSION, 2);
});

test('自动控制原理绘图清单通过校验且引擎限定为 control', () => {
  const manifestPath = path.join(__dirname, '..', 'plugin-packages', 'automation-diagram', 'plugin.json');
  const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  const checked = manifest.validateManifest(raw, { dirName: 'automation-diagram' });
  assert.equal(checked.ok, true, checked.errors.join('；'));
  assert.deepEqual(checked.plugin.engines, ['control']);
  assert.equal(checked.plugin.kind, 'analysis');
  assert.equal(checked.plugin.dataSchemaVersion, 1);
  assert.equal(checked.plugin.capabilities.includes('cards:read'), false);
});
test('entry 缺省按 kind 推断：analysis→workbench，practice→tab', () => {
  const a = manifest.validateManifest(analysisV2({ id: 'entry-analysis' }), { dirName: 'entry-analysis' });
  assert.equal(a.ok, true, a.errors.join('；'));
  assert.deepEqual(a.plugin.entry, { modes: ['workbench'], label: '', order: 0 });

  const p = manifest.validateManifest(practiceManifest(), { dirName: 'english-learning' });
  assert.equal(p.ok, true, p.errors.join('；'));
  assert.deepEqual(p.plugin.entry, { modes: ['tab'], label: '', order: 0 });
});

test('entry 支持字符串简写与对象 modes/label/order', () => {
  const shorthand = manifest.validateManifest(analysisV2({ id: 'entry-short', entry: 'workbench' }), { dirName: 'entry-short' });
  assert.equal(shorthand.ok, true, shorthand.errors.join('；'));
  assert.deepEqual(shorthand.plugin.entry.modes, ['workbench']);

  const obj = manifest.validateManifest(analysisV2({
    id: 'entry-obj',
    entry: { modes: ['tab', 'workbench'], label: '混合入口', order: 30 },
  }), { dirName: 'entry-obj' });
  assert.equal(obj.ok, true, obj.errors.join('；'));
  assert.deepEqual(obj.plugin.entry, { modes: ['tab', 'workbench'], label: '混合入口', order: 30 });
});

test('entry 非法入口类型被拒绝', () => {
  const result = manifest.validateManifest(analysisV2({ id: 'entry-bad', entry: { modes: ['sidebar'] } }), { dirName: 'entry-bad' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('不支持的入口类型')));
});

test('entry none 不能与其他入口组合且 order 越界被拒绝', () => {
  const noneMix = manifest.validateManifest(analysisV2({ id: 'entry-none', entry: { modes: ['none', 'tab'] } }), { dirName: 'entry-none' });
  assert.equal(noneMix.ok, false);
  assert.ok(noneMix.errors.some((item) => item.includes('none')));

  const badOrder = manifest.validateManifest(analysisV2({ id: 'entry-order', entry: { modes: ['workbench'], order: 200 } }), { dirName: 'entry-order' });
  assert.equal(badOrder.ok, false);
  assert.ok(badOrder.errors.some((item) => item.includes('entry.order')));
});

test('practice 声明 workbench 但无引擎被拒绝', () => {
  const result = manifest.validateManifest(practiceManifest({ id: 'entry-practice', entry: { modes: ['workbench'] } }), { dirName: 'entry-practice' });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((item) => item.includes('workbench') && item.includes('engine')));
});

test('旧清单无 entry 时被推断且不落入 extras', () => {
  const result = manifest.validateManifest(ELECTRICAL);
  assert.equal(result.ok, true, result.errors.join('；'));
  assert.deepEqual(result.plugin.entry, { modes: ['workbench'], label: '', order: 0 });
  assert.equal('entry' in result.plugin.extras, false);
});

test('ENTRY_MODES 导出为 tab/workbench/none', () => {
  assert.deepEqual(manifest.ENTRY_MODES, ['tab', 'workbench', 'none']);
});
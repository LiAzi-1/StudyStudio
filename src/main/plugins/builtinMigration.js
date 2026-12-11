'use strict';

const fs = require('fs');
const path = require('path');
const { validateManifest } = require('./manifest.js');
const { resolvePluginId } = require('./routing.js');

const LEGACY_ID = 'electrical-analysis';
const TARGETS = ['circuit-diagram', 'electrical-machines-diagram'];
const STATE_DIR = '.studystudio';
const JOURNAL_FILE = 'migration-journal.json';
const LEGACY_MAP_KEY = 'plugin_legacy_map';
const MANIFEST_FILE = 'plugin.json';
const BUSY_WINDOW_MS = 30 * 60 * 1000;
const SAFETY_BYTES = 200 * 1024 * 1024;
const FORBIDDEN_EXT = /\.(js|exe|bat|cmd|ps1|dll|node)$/i;
const TERMINAL_STAGES = new Set(['done', 'failed', 'rolled_back']);

let running = false;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(temp, file);
}

function copyMerge(source, target, conflictRoot = '') {
  let copied = 0;
  let bytes = 0;
  const conflicts = [];
  const walk = (src, dest) => {
    const entries = fs.readdirSync(src, { withFileTypes: true });
    for (const entry of entries) {
      const from = path.join(src, entry.name);
      const to = path.join(dest, entry.name);
      if (entry.isDirectory()) {
        fs.mkdirSync(to, { recursive: true });
        walk(from, to);
        continue;
      }
      const size = fs.statSync(from).size;
      if (fs.existsSync(to)) {
        const conflict = path.join(conflictRoot || `${dest}.conflicts`, entry.name);
        fs.mkdirSync(path.dirname(conflict), { recursive: true });
        fs.copyFileSync(from, conflict);
        conflicts.push(conflict);
        continue;
      }
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
      copied += 1;
      bytes += size;
    }
  };
  if (fs.existsSync(source)) walk(source, target);
  return { copied, bytes, conflicts };
}

function treeStats(dir) {
  let files = 0;
  let bytes = 0;
  const scan = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) scan(target);
      else {
        files += 1;
        try { bytes += fs.statSync(target).size; } catch { /* 忽略 */ }
      }
    }
  };
  try { if (fs.existsSync(dir)) scan(dir); } catch { /* 忽略 */ }
  return { files, bytes };
}

function freeBytes(dir) {
  try {
    const stat = fs.statfsSync(dir);
    return Number(stat.bavail) * Number(stat.bsize);
  } catch {
    return null;
  }
}

function forbiddenFiles(dir) {
  const found = [];
  const scan = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const target = path.join(current, entry.name);
      if (entry.isDirectory()) scan(target);
      else if (FORBIDDEN_EXT.test(entry.name)) found.push(target);
    }
  };
  try { if (fs.existsSync(dir)) scan(dir); } catch { /* 忽略 */ }
  return found;
}

function batchId(now = new Date()) {
  return `${now.getTime()}-${Math.random().toString(16).slice(2, 8)}`;
}

function createBuiltinMigration({
  pluginRoot,
  legacyUserRoot,
  bundledRoot,
  studyRoot,
  database = null,
  readState,
  writeState,
  readDeleted,
  writeDeleted,
  appVersion = () => '',
} = {}) {
  const root = () => String(pluginRoot() || '');
  const stateDir = () => path.join(root(), STATE_DIR);
  const journalPath = () => path.join(stateDir(), JOURNAL_FILE);

  function readJournal() {
    const parsed = readJson(journalPath());
    return parsed && typeof parsed === 'object' ? parsed : null;
  }

  function writeJournal(journal) {
    writeJson(journalPath(), journal);
  }

  function readLegacyMap() {
    try {
      const raw = database?.getAppPreference?.(LEGACY_MAP_KEY)?.value;
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeLegacyMap(map) {
    database?.setAppPreference?.(LEGACY_MAP_KEY, JSON.stringify(map || {}));
  }

  function readPackageManifest(id) {
    const file = path.join(__dirname, '..', '..', '..', 'plugin-packages', id, MANIFEST_FILE);
    const raw = readJson(file);
    if (!raw) return null;
    const checked = validateManifest(raw, { dirName: id });
    return checked.ok ? checked.plugin : null;
  }

  function inspectSource() {
    const candidates = [
      { kind: 'pluginRoot', dir: path.join(root(), LEGACY_ID) },
      { kind: 'legacyUserRoot', dir: path.join(legacyUserRoot(), LEGACY_ID) },
      { kind: 'bundled', dir: path.join(bundledRoot(), LEGACY_ID) },
    ];
    const failed = [];
    for (const candidate of candidates) {
      const file = path.join(candidate.dir, MANIFEST_FILE);
      if (!fs.existsSync(file)) continue;
      const raw = readJson(file);
      if (!raw) {
        failed.push({ ...candidate, reason: '清单 JSON 解析失败' });
        continue;
      }
      const checked = validateManifest(raw, { source: 'user', dirName: LEGACY_ID });
      if (!checked.ok) {
        failed.push({ ...candidate, reason: checked.errors.join('；') });
        continue;
      }
      return { source: { ...candidate, manifest: checked.plugin }, failed };
    }
    return { source: null, failed };
  }

  function buildManifest(id, legacyManifest) {
    const packaged = readPackageManifest(id);
    if (packaged) return packaged;
    const definition = id === 'circuit-diagram'
      ? {
        name: '电路图绘制',
        description: '电路图绘制：电路、单线图与电力系统接线的结构化绘制与确定性计算。',
        engines: ['circuit', 'one-line', 'powerSystem'],
        keywords: ['电路', '电阻', '串并联', '节点电压', '戴维南', '单线图', '母线', '电力系统', '等值电路'],
      }
      : {
        name: '电机学图示',
        description: '电机学图示：给定数值相量图与电机定性相量轨迹。',
        engines: ['phasor'],
        keywords: ['电机', '电机学', '相量', '相量图', '同步发电机', '异步电机', '励磁', '功角', '轨迹'],
      };
    return {
      schemaVersion: 2,
      kind: 'analysis',
      id,
      name: definition.name,
      version: '1.0.0',
      description: definition.description,
      author: 'LiAzi-1',
      disciplines: ['电气工程', '自动化'],
      match: { categoryKeys: ['major'], keywords: definition.keywords, priority: 10 },
      inputs: legacyManifest.inputs || ['questionText', 'questionImage', 'handwritingPhoto'],
      outputs: legacyManifest.outputs || ['diagram', 'ir', 'steps', 'result', 'assumptions', 'ambiguities', 'explanation'],
      engines: definition.engines,
      capabilities: legacyManifest.capabilities || ['input:read', 'ai:extract', 'compute:local', 'diagram:render', 'ai:explain'],
      prompts: legacyManifest.prompts || { extract: '', explain: '' },
      dataSchemaVersion: 1,
      repository: `https://github.com/LiAzi-1/studystudio-plugin-${id}`,
      updateSource: {
        provider: 'github', channel: 'release', tagPrefix: 'v',
        assetName: 'plugin.zip', manifestAssetName: 'plugin.json', publisher: 'LiAzi-1',
      },
      checksum: { algorithm: 'sha256', value: '', target: 'plugin.zip' },
      minAppVersion: '0.7.6',
      releaseChannel: 'stable',
      publishedAt: '',
      signature: '',
    };
  }

  function plan() {
    const sourceInfo = inspectSource();
    const legacyMap = readLegacyMap();
    const deleted = readDeleted() || {};
    const state = readState() || { registry: {}, enabled: {}, importedAt: {} };
    const tombstone = Boolean(deleted[LEGACY_ID]);
    const targets = TARGETS.map((id) => {
      const dir = path.join(root(), id);
      const manifestFile = path.join(dir, MANIFEST_FILE);
      const exists = fs.existsSync(manifestFile);
      let valid = false;
      if (exists) {
        const checked = validateManifest(readJson(manifestFile), { dirName: id });
        valid = checked.ok;
      }
      return { id, dir, exists, valid };
    });
    const done = legacyMap[LEGACY_ID]?.status === 'done' && targets.every((item) => item.valid);
    const conflicts = targets.filter((item) => item.exists && !item.valid);
    const blockedReasons = [];
    if (!sourceInfo.source && !done) blockedReasons.push('未找到旧插件 electrical-analysis 的可用清单');
    for (const item of conflicts) blockedReasons.push(`目标目录已存在且不是本批次产物：${item.id}`);

    let requiredBytes = 0;
    let availableBytes = null;
    if (sourceInfo.source) {
      const stats = treeStats(sourceInfo.source.dir);
      requiredBytes = Math.ceil(stats.bytes * 1.1) + SAFETY_BYTES;
      availableBytes = freeBytes(root());
      if (availableBytes !== null && availableBytes < requiredBytes) {
        blockedReasons.push(`空间不足：需要约 ${requiredBytes} 字节，剩余 ${availableBytes} 字节`);
      }
    }

    let enabled = true;
    const registryEntry = state.registry?.[LEGACY_ID];
    if (typeof registryEntry?.enabled === 'boolean') enabled = registryEntry.enabled;
    else if (typeof state.enabled?.[LEGACY_ID] === 'boolean') enabled = state.enabled[LEGACY_ID];
    if (tombstone) enabled = false;

    return {
      success: true,
      alreadyDone: done,
      canRun: Boolean(sourceInfo.source) && blockedReasons.length === 0,
      source: sourceInfo.source
        ? { kind: sourceInfo.source.kind, dir: sourceInfo.source.dir, version: sourceInfo.source.manifest.version || '' }
        : null,
      manifestFallbackFrom: sourceInfo.failed.map((item) => item.kind),
      targets,
      enabled,
      tombstone,
      legacyMap: legacyMap[LEGACY_ID] || null,
      requiredBytes,
      availableBytes,
      blockedReasons,
    };
  }

  function snapshotRegistry() {
    return JSON.parse(JSON.stringify(readState() || {}));
  }

  function restoreRegistry(snapshot) {
    if (!snapshot) return;
    writeState(JSON.parse(JSON.stringify(snapshot)));
  }

  function rollbackInternal(journal) {
    const backupDir = journal?.rollbackPoint || journal?.backupDir;
    if (!backupDir || !fs.existsSync(backupDir)) {
      return { success: false, code: 'E_ROLLBACK_UNAVAILABLE', error: '回滚点缺失，无法恢复' };
    }
    const trash = path.join(stateDir(), 'trash');
    for (const target of journal.targets || []) {
      if (fs.existsSync(target.dir)) {
        fs.mkdirSync(trash, { recursive: true });
        fs.renameSync(target.dir, path.join(trash, `${Date.now()}-${target.id}-rolled-back`));
      }
    }
    const restoredSource = journal.source?.dir;
    const backupSource = path.join(backupDir, 'source');
    if (restoredSource && fs.existsSync(backupSource) && !fs.existsSync(restoredSource)) {
      fs.mkdirSync(path.dirname(restoredSource), { recursive: true });
      fs.cpSync(backupSource, restoredSource, { recursive: true });
    }
    const registrySnapshot = readJson(path.join(backupDir, 'registry.json'));
    if (registrySnapshot) restoreRegistry(registrySnapshot);
    const deletedSnapshot = readJson(path.join(backupDir, 'deleted.json'));
    if (deletedSnapshot) writeDeleted(deletedSnapshot);
    const map = readLegacyMap();
    delete map[LEGACY_ID];
    writeLegacyMap(map);
    if (journal) {
      journal.stage = 'rolled_back';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);
    }
    return { success: true, backupDir };
  }

  function migrate({ confirm = false } = {}) {
    if (confirm !== true) {
      return { success: false, code: 'E_CONFIRM_REQUIRED', error: '迁移需要显式确认' };
    }
    if (running) return { success: false, code: 'E_MIGRATION_BUSY', error: '迁移正在进行中' };
    const existing = readJournal();
    if (existing && !TERMINAL_STAGES.has(existing.stage)) {
      const updatedAt = Date.parse(existing.updatedAt || '') || 0;
      if (Date.now() - updatedAt < BUSY_WINDOW_MS) {
        return { success: false, code: 'E_MIGRATION_BUSY', error: '迁移正在进行中，请稍后或回滚', journal: existing };
      }
    }
    const inspection = plan();
    if (inspection.alreadyDone) {
      return { success: true, alreadyDone: true, items: [], backupDir: '', rollbackPoint: '' };
    }
    if (!inspection.canRun) {
      return {
        success: false,
        code: inspection.source ? 'E_MIGRATION_CONFLICT' : 'E_MIGRATION_CONFLICT',
        error: inspection.blockedReasons[0] || '迁移条件不满足',
        blockedReasons: inspection.blockedReasons,
        plan: inspection,
      };
    }

    running = true;
    const batch = batchId();
    const timestamp = new Date().toISOString();
    const backupDir = path.join(studyRoot(), 'backups', 'plugin-migration-builtin', batch);
    const stagingRoot = path.join(stateDir(), 'staging', batch);
    const journal = {
      taskId: batch,
      version: 1,
      stage: 'precheck',
      startedAt: timestamp,
      updatedAt: timestamp,
      pid: process.pid,
      source: {
        kind: inspection.source.kind,
        dir: inspection.source.dir,
        version: inspection.source.version,
        enabled: inspection.enabled,
        tombstone: inspection.tombstone,
      },
      targets: TARGETS.map((id) => ({ id, dir: path.join(root(), id), state: 'pending' })),
      backupDir,
      rollbackPoint: backupDir,
      completedPlugins: [],
      error: null,
    };

    try {
      writeJournal(journal);
      journal.stage = 'backup';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);

      fs.mkdirSync(backupDir, { recursive: true });
      fs.cpSync(inspection.source.dir, path.join(backupDir, 'source'), { recursive: true });
      writeJson(path.join(backupDir, 'registry.json'), snapshotRegistry());
      writeJson(path.join(backupDir, 'deleted.json'), readDeleted() || {});

      journal.stage = 'staging';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);

      const sourceManifest = readJson(path.join(inspection.source.dir, MANIFEST_FILE));
      const sourceData = path.join(inspection.source.dir, 'data');
      const items = [];
      for (const id of TARGETS) {
        const target = path.join(stagingRoot, id);
        fs.mkdirSync(path.join(target, 'data'), { recursive: true });
        const manifest = buildManifest(id, sourceManifest);
        writeJson(path.join(target, MANIFEST_FILE), manifest);
        items.push({ id, dir: target, manifest });
      }
      const circuitTarget = items[0].dir;
      if (fs.existsSync(sourceData)) {
        copyMerge(sourceData, path.join(circuitTarget, 'data'), path.join(circuitTarget, 'data', '.migrated-conflicts'));
      }

      journal.stage = 'verify';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);
      for (const item of items) {
        const checked = validateManifest(readJson(path.join(item.dir, MANIFEST_FILE)), { dirName: item.id });
        if (!checked.ok) {
          throw Object.assign(new Error(`清单校验失败：${checked.errors.join('；')}`), { code: 'E_MANIFEST_INVALID', step: 'verify' });
        }
        const forbidden = forbiddenFiles(item.dir);
        if (forbidden.length) {
          throw Object.assign(new Error(`插件目录包含可执行文件：${forbidden[0]}`), { code: 'E_MANIFEST_INVALID', step: 'verify' });
        }
      }

      journal.stage = 'switching';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);
      const placed = [];
      try {
        for (const item of items) {
          const target = path.join(root(), item.id);
          if (fs.existsSync(target)) {
            throw Object.assign(new Error(`目标目录已存在：${item.id}`), { code: 'E_MIGRATION_CONFLICT', step: 'switching' });
          }
          fs.renameSync(item.dir, target);
          placed.push(target);
          journal.targets.find((entry) => entry.id === item.id).state = 'placed';
      }
      } catch (error) {
        for (const target of placed) {
          const trash = path.join(stateDir(), 'trash');
          fs.mkdirSync(trash, { recursive: true });
          try { fs.renameSync(target, path.join(trash, `${Date.now()}-${path.basename(target)}-partial`)); } catch { /* 忽略 */ }
        }
        throw Object.assign(error, { step: error.step || 'switching' });
      }

      journal.stage = 'registry';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);
      const state = readState();
      const migratedAt = new Date().toISOString();
      const enabled = inspection.tombstone ? false : inspection.enabled;
      const importedAt = state.registry?.[LEGACY_ID]?.importedAt
        || state.importedAt?.[LEGACY_ID]
        || migratedAt;
      for (const id of TARGETS) {
        state.registry[id] = {
          ...(state.registry[id] || {}),
          origin: 'user',
          enabled,
          installedVersion: '1.0.0',
          importedAt,
          deletedAt: null,
          updatedAt: migratedAt,
          dataSchemaVersion: 1,
          migratedFrom: LEGACY_ID,
          migratedAt,
          migratedWhileDeleted: inspection.tombstone,
          updateSourceState: state.registry[id]?.updateSourceState || null,
        };
        state.enabled[id] = enabled;
        state.importedAt[id] = importedAt;
      }
      writeState(state);

      const map = readLegacyMap();
      map[LEGACY_ID] = {
        oldId: LEGACY_ID,
        newIds: TARGETS.slice(),
        routeRule: {
          circuit: 'circuit-diagram',
          'one-line': 'circuit-diagram',
          powerSystem: 'circuit-diagram',
          phasor: 'electrical-machines-diagram',
        },
        migratedAt,
        sourceVersion: inspection.source.version || '',
        rollbackRef: backupDir,
        status: 'done',
      };
      writeLegacyMap(map);

      const deleted = readDeleted() || {};
      deleted[LEGACY_ID] = {
        ...(deleted[LEGACY_ID] || {}),
        pluginId: LEGACY_ID,
        name: deleted[LEGACY_ID]?.name || '电气类分析',
        deletedAt: deleted[LEGACY_ID]?.deletedAt || migratedAt,
        backupDir: deleted[LEGACY_ID]?.backupDir || '',
        restoreSource: 'migration',
        migratedTo: TARGETS.slice(),
        retired: true,
      };
      writeDeleted(deleted);

      journal.stage = 'cleanup';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);
      const trash = path.join(stateDir(), 'trash');
      fs.mkdirSync(trash, { recursive: true });
      if (fs.existsSync(inspection.source.dir)) {
        const trashTarget = path.join(trash, `${Date.now()}-${LEGACY_ID}-migrated`);
        try { fs.renameSync(inspection.source.dir, trashTarget); } catch {
          fs.cpSync(inspection.source.dir, trashTarget, { recursive: true });
          fs.rmSync(inspection.source.dir, { recursive: true, force: true });
        }
      }
      fs.rmSync(stagingRoot, { recursive: true, force: true });

      journal.stage = 'done';
      journal.completedPlugins = TARGETS.slice();
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);

      return {
        success: true,
        batchId: batch,
        backupDir,
        rollbackPoint: backupDir,
        items: items.map((item) => ({ id: item.id, files: treeStats(path.join(root(), item.id)).files })),
      };
    } catch (error) {
      const code = error.code || 'E_MIGRATION_FAILED';
      const step = error.step || journal.stage;
      journal.error = { step, code, message: error.message, suggestion: '请检查插件目录权限与磁盘空间后重试，或回滚到迁移前' };
      journal.stage = 'failed';
      journal.updatedAt = new Date().toISOString();
      writeJournal(journal);
      const rolled = rollbackInternal(journal);
      return {
        success: false,
        code,
        error: `迁移失败（${step}）：${error.message}`,
        suggestion: rolled.success ? '已自动回滚到迁移前，可修复后重试' : '自动回滚失败，请使用备份目录手动恢复',
        journal,
        rollback: rolled,
      };
    } finally {
      running = false;
    }
  }

  function last() {
    const journal = readJournal();
    if (!journal) return { success: true, journal: null, batch: null };
    return {
      success: true,
      journal,
      batch: {
        batchId: journal.taskId,
        stage: journal.stage,
        startedAt: journal.startedAt,
        updatedAt: journal.updatedAt,
        backupDir: journal.backupDir,
        error: journal.error || null,
      },
    };
  }

  function rollback({ batchId: requested = '', confirm = false } = {}) {
    if (confirm !== true) {
      return { success: false, code: 'E_CONFIRM_REQUIRED', error: '回滚需要显式确认' };
    }
    const journal = readJournal();
    if (!journal) return { success: false, code: 'E_ROLLBACK_UNAVAILABLE', error: '没有可回滚的迁移记录' };
    if (requested && requested !== journal.taskId) {
      return { success: false, code: 'E_ROLLBACK_UNAVAILABLE', error: '指定的迁移批次不存在' };
    }
    if (journal.stage === 'rolled_back') return { success: true, alreadyRolledBack: true };
    return rollbackInternal(journal);
  }

  return {
    plan,
    migrate,
    last,
    rollback,
    detectSource: inspectSource,
    resolveRequestedId: (input) => resolvePluginId(input),
    targets: TARGETS.slice(),
  };
}

module.exports = {
  LEGACY_ID,
  TARGETS,
  createBuiltinMigration,
};
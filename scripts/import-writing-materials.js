'use strict';
/**
 * 把三份写作示例资料（翻译焚诀 / 焚诀Plus·翻译技巧精讲 / 作文批改报告）
 * 通过真实的「资料外部导入」管线（writing service 的 importMaterial）写进指定插件资料库。
 *
 * 用途：去掉渲染层硬编码后，让这三份资料作为普通的「外部导入资料」存在（is_builtin=0，
 * question_type='material'），与用户自己手动导入的资料完全同等对待。
 *
 * 运行（better-sqlite3 为 Electron ABI 编译）：
 *   ELECTRON_RUN_AS_NODE=1 electron scripts/import-writing-materials.js --plugin-root "D:\StudyStudio\plugins"
 *   ELECTRON_RUN_AS_NODE=1 electron scripts/import-writing-materials.js --plugin-root "<临时目录>/plugins" --no-backup
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

function arg(name, fallback = '') {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--')) return process.argv[i + 1];
  return fallback;
}
const hasFlag = (name) => process.argv.includes(`--${name}`);

function loadEsmAsCjs(relPath, exportNames) {
  const abs = path.join(ROOT, relPath);
  let code = fs.readFileSync(abs, 'utf8');
  code = code.replace(/^export\s+/gm, '');
  code += `\nmodule.exports = { ${exportNames.join(', ')} };\n`;
  const tmp = path.join(os.tmpdir(), `seed_${path.basename(relPath, '.js')}_${process.pid}.cjs`);
  fs.writeFileSync(tmp, code, 'utf8');
  const mod = require(tmp);
  try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
  return mod;
}

function backupDb(pluginRoot) {
  const dataDir = path.join(pluginRoot, 'english-learning', 'data');
  const dbFile = path.join(dataDir, 'english-learning.db');
  if (!fs.existsSync(dbFile)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dst = path.join(dataDir, 'backups', `before-import-materials-${stamp}.db`);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(dbFile, dst);
  for (const suffix of ['-wal', '-shm']) {
    const s = `${dbFile}${suffix}`;
    if (fs.existsSync(s)) { try { fs.copyFileSync(s, `${dst}${suffix}`); } catch { /* 忽略 */ } }
  }
  return dst;
}

function main() {
  const pluginRoot = path.resolve(arg('plugin-root', 'D:\\StudyStudio\\plugins'));
  const { MATERIALS } = loadEsmAsCjs('scripts/fixtures/writingMaterials.js', ['MATERIALS']);

  // 保证插件目录结构存在（与 app 的 pluginData 布局一致）
  const dataDir = path.join(pluginRoot, 'english-learning', 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const fixture = path.join(ROOT, 'test/fixtures/english-learning/plugin.json');
  const pluginJson = path.join(pluginRoot, 'english-learning', 'plugin.json');
  if (!fs.existsSync(pluginJson) && fs.existsSync(fixture)) fs.copyFileSync(fixture, pluginJson);

  let backupPath = null;
  if (!hasFlag('no-backup')) backupPath = backupDb(pluginRoot);

  const { createPluginDataStore } = require(path.join(ROOT, 'src/main/storage/pluginData.js'));
  const writing = require(path.join(ROOT, 'src/main/english/writing/service.js'));
  const store = createPluginDataStore({ pluginRoot });
  const db = store.openDatabase('english-learning', 'english-learning.db');
  writing.attach({ getDb: () => db });

  console.log(`plugin-root: ${pluginRoot}`);
  console.log(`backup: ${backupPath || '(跳过)'}`);

  let ok = 0;
  for (const material of MATERIALS) {
    // 结构化 payload 导入：与用户在「导入模板」里粘贴结构化资料 JSON 走同一条 importMaterial 通路
    const payload = JSON.parse(JSON.stringify(material));
    const result = writing.importMaterial({ payload, sourceDoc: `${material.title}（示例资料导入）` });
    if (result.ok) {
      ok += 1;
      console.log(`  ✓ ${material.id}  ${material.title}  [${material.docType}]  blocks=${result.material.blocks.length}`);
    } else {
      console.log(`  ✗ ${material.title}  ${result.code} ${result.message}`);
    }
  }

  const list = writing.listTemplates();
  const mats = (list.templates || []).filter((t) => t.questionType === 'material' || t.kind === 'material');
  console.log(`\n资料库现有资料 ${mats.length} 份：`);
  for (const m of mats) console.log(`  - ${m.id} | ${m.title} | qtype=${m.questionType} | imported=${m.imported}`);

  try { store.closeAll(); } catch { /* 忽略 */ }
  process.exit(ok === MATERIALS.length ? 0 : 1);
}

main();

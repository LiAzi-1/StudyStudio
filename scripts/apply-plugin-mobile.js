'use strict';
/**
 * 给已安装的图示插件清单补 `mobile` 声明（只写 plugin.json，不碰 data / 数据库）。
 *
 * 用法：
 *   node scripts/apply-plugin-mobile.js            # 干跑，只列出将改哪些
 *   node scripts/apply-plugin-mobile.js --write    # 真正写入（每份先备份 .bak-<时间戳>）
 *   node scripts/apply-plugin-mobile.js --root=D:\SomePlugins --write
 *
 * 安全：只处理插件根下以 `-diagram` 结尾的子目录；已有 mobile 的跳过；幂等。
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_ROOT = 'D:\\StudyStudio\\plugins';

const MOBILE_TEMPLATE = {
  interfaceVersion: 1,
  view: 'form',
  label: '',
  order: 20,
  form: {
    fields: [
      {
        name: 'text',
        label: '题目',
        type: 'textarea',
        required: true,
        placeholder: '粘贴题干：AI 读题，本地求解',
      },
    ],
    submit: {
      label: '识别并计算',
      steps: [
        { builtin: 'extract', input: { text: '$text' } },
        { builtin: 'solve', input: { ir: '$previous.ir' } },
      ],
    },
  },
};

function listTargets(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /-diagram$/.test(entry.name))
    .map((entry) => entry.name)
    .filter((name) => fs.existsSync(path.join(root, name, 'plugin.json')))
    .sort();
}

function buildMobile(plugin) {
  const mobile = JSON.parse(JSON.stringify(MOBILE_TEMPLATE));
  mobile.label = plugin.name || plugin.id || '';
  return mobile;
}

function applyToRoot({ root = DEFAULT_ROOT, dryRun = true, log = () => {} } = {}) {
  const result = { root, dryRun, changed: [], skipped: [], failed: [] };

  for (const dir of listTargets(root)) {
    const file = path.join(root, dir, 'plugin.json');
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (error) {
      result.failed.push({ dir, file, error: error.message });
      continue;
    }
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);

    let plugin = null;
    try {
      plugin = JSON.parse(text);
    } catch (error) {
      result.failed.push({ dir, file, error: `JSON 解析失败：${error.message}` });
      continue;
    }
    if (!plugin || typeof plugin !== 'object') {
      result.failed.push({ dir, file, error: '清单不是对象' });
      continue;
    }
    if (plugin.mobile) {
      result.skipped.push({ dir, id: plugin.id || dir, reason: '已声明 mobile' });
      continue;
    }

    plugin.mobile = buildMobile(plugin);
    if (dryRun) {
      result.changed.push({ dir, id: plugin.id || dir, file, dryRun: true });
      continue;
    }

    const backup = `${file}.bak-${Date.now()}`;
    try {
      fs.copyFileSync(file, backup);
      fs.writeFileSync(file, `${JSON.stringify(plugin, null, 2)}\n`, 'utf8');
      result.changed.push({ dir, id: plugin.id || dir, file, backup });
      log(`已写：${file}`);
    } catch (error) {
      result.failed.push({ dir, file, error: error.message });
    }
  }

  return result;
}

function parseArgs(argv) {
  const options = { root: DEFAULT_ROOT, dryRun: true };
  for (const arg of argv) {
    if (arg === '--write') options.dryRun = false;
    else if (arg.startsWith('--root=')) options.root = arg.slice('--root='.length);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = applyToRoot({ ...options, log: (line) => console.log(line) });

  console.log(`插件根：${result.root}`);
  console.log(`模式：${result.dryRun ? '干跑（不写入）' : '写入'}`);
  console.log(`将改 / 已改：${result.changed.length}`);
  for (const item of result.changed) console.log(`  - ${item.id}${item.backup ? `（备份：${path.basename(item.backup)}）` : ''}`);
  console.log(`跳过：${result.skipped.length}`);
  for (const item of result.skipped) console.log(`  - ${item.id}：${item.reason}`);
  console.log(`失败：${result.failed.length}`);
  for (const item of result.failed) console.log(`  - ${item.dir}：${item.error}`);

  if (result.dryRun && result.changed.length) console.log('确认无误后加 --write 真正写入。');
  process.exitCode = result.failed.length ? 1 : 0;
}

if (require.main === module) main();

module.exports = { DEFAULT_ROOT, MOBILE_TEMPLATE, listTargets, applyToRoot, parseArgs };
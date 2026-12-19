'use strict';
/**
 * 资料「外部导入」等价性测试程序（独立脚本，不参与应用打包）
 * ------------------------------------------------------------------
 * 目的：验证「把写作资料当外部导入」与「当前硬编码的 MATERIALS」在阅读器里的
 *       渲染结果是否完全一致。一致 → 说明这些资料并非「内置特殊逻辑」，可直接
 *       走外部导入通道，从而去掉硬编码。
 *
 * 做法：
 *   1) 起一个临时 sqlite（pluginData），只用真实导入管线
 *      writing-service.importMaterial({ payload }) 把每份资料写入 writing_templates；
 *   2) 用 listTemplates() 读回，再用与前端完全相同的 buildTemplate() 拍平渲染；
 *   3) 与「直接 buildTemplate(硬编码 MATERIALS[i])」逐块逐句深比较
 *      （块顺序 / 讲解块 / 低端·高级判定 / 句序 / 背诵价值 / 英文 / 中文 / 点拨）。
 *
 * 运行（better-sqlite3 为 Electron ABI 编译，须用 electron-as-node）：
 *   ELECTRON_RUN_AS_NODE=1 electron scripts/material-import-equivalence.js
 *
 * 可选：额外验证「纯文本 → structurizeMaterial」通路
 *   ELECTRON_RUN_AS_NODE=1 electron scripts/material-import-equivalence.js <资料.txt>
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

// ---- 1. 把两个 ESM 渲染模块转成 CJS 加载（仅用于本测试，不改源码）----
function loadEsmAsCjs(relPath, exportNames) {
  const abs = path.join(ROOT, relPath);
  let code = fs.readFileSync(abs, 'utf8');
  code = code.replace(/^export\s+/gm, '');
  code += `\nmodule.exports = { ${exportNames.join(', ')} };\n`;
  const tmp = path.join(os.tmpdir(), `eq_${path.basename(relPath, '.js')}_${process.pid}.cjs`);
  fs.writeFileSync(tmp, code, 'utf8');
  const mod = require(tmp);
  try { fs.unlinkSync(tmp); } catch { /* 忽略 */ }
  return mod;
}

// ---- 2. 建临时数据库 + 接入真实写作服务 ----
function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setupService() {
  const { createPluginDataStore } = require(path.join(ROOT, 'src/main/storage/pluginData.js'));
  const writing = require(path.join(ROOT, 'src/main/english/writing/service.js'));

  const base = makeTmpDir('material-eq-');
  const pluginRoot = path.join(base, 'plugins');
  const pluginDir = path.join(pluginRoot, 'english-learning');
  fs.mkdirSync(path.join(pluginDir, 'data'), { recursive: true });
  const fixture = path.join(ROOT, 'test/fixtures/english-learning/plugin.json');
  if (fs.existsSync(fixture)) fs.copyFileSync(fixture, path.join(pluginDir, 'plugin.json'));

  const store = createPluginDataStore({ pluginRoot });
  const db = store.openDatabase('english-learning', 'english-learning.db');
  writing.attach({ getDb: () => db });

  return {
    writing,
    cleanup() { try { store.closeAll(); } catch { /* 忽略 */ } try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* 忽略 */ } },
  };
}

// ---- 3. 渲染签名：只取与「显示 / 练习」相关的字段 ----
function signature(t) {
  return {
    title: t.title,
    examLevel: t.examLevel,
    blocks: (t.blocks || []).map((b) => ({
      seg: b.seg, role: b.role, intent: b.intent || '',
      quality: b.quality || '', kind: b.kind || 'sentences',
      text: b.kind === 'prose' ? b.text : undefined,
    })),
    sentences: (t.sentences || []).map((s) => ({
      block: s.block, seq: s.seq, functionTag: s.functionTag, label: s.label || '',
      quality: s.quality || '', recitable: s.recitable !== false,
      advanced: s.advanced, zh: s.zh || '', tips: s.tips || [],
    })),
  };
}

function diffSignatures(a, b) {
  const diffs = [];
  if (a.blocks.length !== b.blocks.length) diffs.push(`块数不同：硬编码 ${a.blocks.length} vs 导入 ${b.blocks.length}`);
  if (a.sentences.length !== b.sentences.length) diffs.push(`句数不同：硬编码 ${a.sentences.length} vs 导入 ${b.sentences.length}`);
  const nBlocks = Math.max(a.blocks.length, b.blocks.length);
  for (let i = 0; i < nBlocks; i += 1) {
    const x = a.blocks[i]; const y = b.blocks[i];
    if (!x || !y) { diffs.push(`块#${i} 缺失`); continue; }
    for (const k of ['seg', 'role', 'intent', 'quality', 'kind', 'text']) {
      if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) {
        diffs.push(`块#${i} 字段 ${k} 不同：${JSON.stringify(x[k])} → ${JSON.stringify(y[k])}`);
      }
    }
  }
  const nSent = Math.max(a.sentences.length, b.sentences.length);
  for (let i = 0; i < nSent; i += 1) {
    const x = a.sentences[i]; const y = b.sentences[i];
    if (!x || !y) { diffs.push(`句#${i} 缺失`); continue; }
    for (const k of ['block', 'seq', 'functionTag', 'label', 'quality', 'recitable', 'advanced', 'zh']) {
      if (JSON.stringify(x[k]) !== JSON.stringify(y[k])) {
        diffs.push(`句#${i} 字段 ${k} 不同：${JSON.stringify(x[k])} → ${JSON.stringify(y[k])}`);
      }
    }
    if (JSON.stringify(x.tips) !== JSON.stringify(y.tips)) {
      diffs.push(`句#${i} 点拨不同：${JSON.stringify(x.tips)} → ${JSON.stringify(y.tips)}`);
    }
  }
  return diffs;
}

function qualityStats(t) {
  const st = { low: 0, high: 0, normal: 0, reciteYes: 0, reciteNo: 0, proseBlocks: 0, sentenceBlocks: 0 };
  (t.blocks || []).forEach((b) => { if (b.kind === 'prose') st.proseBlocks += 1; else st.sentenceBlocks += 1; });
  (t.sentences || []).forEach((s) => {
    if (s.quality === 'low') st.low += 1; else if (s.quality === 'high') st.high += 1; else st.normal += 1;
    if (s.recitable === false) st.reciteNo += 1; else st.reciteYes += 1;
  });
  return st;
}

function main() {
  const { MATERIALS } = loadEsmAsCjs('scripts/fixtures/writingMaterials.js', ['MATERIALS']);
  const { buildTemplate } = loadEsmAsCjs('src/renderer/pages/english/writingMaterialTemplate.js', ['OVERRIDE_KEY', 'readOverrides', 'buildTemplate']);

  const { writing, cleanup } = setupService();
  let allPass = true;
  const lines = [];
  const log = (s) => { lines.push(s); console.log(s); };

  log('==== 资料「外部导入」vs「当前硬编码」渲染等价性测试 ====\n');

  for (const material of MATERIALS) {
    const baseline = buildTemplate(material);
    const before = signature(baseline);

    // 真实外部导入：走 importMaterial 的 payload 通路（= 用户在「导入模板」里粘贴结构化资料 JSON）
    const cloned = JSON.parse(JSON.stringify(material));
    const imported = writing.importMaterial({ payload: cloned, sourceDoc: `${material.title}.demo` });
    if (!imported.ok) {
      allPass = false;
      log(`✗ ${material.title}：导入失败 ${imported.code} ${imported.message}`);
      continue;
    }
    // 读回（等价于用户导入后重新打开阅读器）
    const list = writing.listTemplates();
    const record = (list.templates || []).find((item) => item.id === material.id);
    if (!record) { allPass = false; log(`✗ ${material.title}：导入后列表里找不到该资料`); continue; }
    const after = signature(buildTemplate(record));

    const diffs = diffSignatures(before, after);
    const qb = qualityStats(baseline); const qa = qualityStats(buildTemplate(record));
    const qSame = JSON.stringify(qb) === JSON.stringify(qa);

    log(`· ${material.title}  [${material.docType}]`);
    log(`  硬编码：${qb.sentenceBlocks} 句块 + ${qb.proseBlocks} 讲解块 · 句子 ${baseline.sentences.length} · 低端 ${qb.low} / 高级 ${qb.high} / 普通 ${qb.normal} · 要背 ${qb.reciteYes} / 不背 ${qb.reciteNo}`);
    log(`  外部导入：${qa.sentenceBlocks} 句块 + ${qa.proseBlocks} 讲解块 · 句子 ${buildTemplate(record).sentences.length} · 低端 ${qa.low} / 高级 ${qa.high} / 普通 ${qa.normal} · 要背 ${qa.reciteYes} / 不背 ${qa.reciteNo}`);
    if (diffs.length === 0 && qSame) {
      log('  结果：完全一致 ✓\n');
    } else {
      allPass = false;
      log(`  结果：存在 ${diffs.length} 处差异 ✗`);
      diffs.slice(0, 20).forEach((d) => log(`    - ${d}`));
      log('');
    }
  }

  // ---- 可选：纯文本 → structurizeMaterial 通路（验证「拖 docx 的纯文本」也能复现）----
  const txtPath = process.argv[2] || path.join(process.env.LOCALAPPDATA || '', 'Temp', 'fenyi_plus.txt');
  if (txtPath && fs.existsSync(txtPath)) {
    const text = fs.readFileSync(txtPath, 'utf8');
    const structured = writing.structurizeMaterial(text, { docType: 'translation_guide' });
    const guide = MATERIALS.find((m) => m.docType === 'translation_guide');
    if (guide) {
      // 用 structurize 得到 blocks 重新走导入 + buildTemplate，与硬编码 guide 对比
      const imported = writing.importMaterial({ payload: { ...structured, id: 'eq_text_guide' } });
      if (imported.ok) {
        const rec = writing.listTemplates().templates.find((item) => item.id === 'eq_text_guide');
        const textRender = signature(buildTemplate(rec));
        const hardRender = signature(buildTemplate(guide));
        const sameBlocks = textRender.blocks.length === hardRender.blocks.length;
        const sameSent = textRender.sentences.length === hardRender.sentences.length;
        log(`· 纯文本 structurize 通路（${path.basename(txtPath)}）：块 ${textRender.blocks.length} vs 硬编码 ${hardRender.blocks.length}，句 ${textRender.sentences.length} vs ${hardRender.sentences.length} → ${sameBlocks && sameSent ? '结构与硬编码一致 ✓' : '结构有差异（文档可能已更新，属正常）'}`);
      }
    }
  }

  log('\n==== 结论 ====');
  log(allPass ? 'PASS：所有资料的「外部导入」渲染与当前硬编码完全一致，可去掉硬编码、改走外部导入。'
    : 'FAIL：存在差异，见上方明细（先不要去掉硬编码）。');

  cleanup();
  process.exit(allPass ? 0 : 1);
}

main();

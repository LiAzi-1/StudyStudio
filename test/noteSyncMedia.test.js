'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { mockElectron } = require('./helpers/mockElectron.js');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function findMarkdown(dir) {
  const out = [];
  const walk = (cur) => {
    let entries = [];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const abs = path.join(cur, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.name.toLowerCase().endsWith('.md')) out.push(abs);
    }
  };
  walk(dir);
  return out;
}

test('noteSync：推送导出图片到 99-附件、回流还原 openexam 链接、删图清理', () => {
  const userData = tmp('ud-');
  const vaultDir = tmp('vault-');
  const restore = mockElectron({ userData });

  try {
    // 准备笔记图片资产
    const assetDir = path.join(userData, 'note-assets', 'n1');
    fs.mkdirSync(assetDir, { recursive: true });
    fs.writeFileSync(path.join(assetDir, 'a.png'), Buffer.from('fake-png-bytes'));

    const noteSync = require('../src/main/obsidian/noteSync.js');
    const content = '## 概念\n\n![图A](openexam-asset://note-assets/n1/a.png)\n';
    const note = {
      id: 'n1', title: '测试讲义', content, tags: [], pinned: 0,
      subjectId: null, meta: null, updatedAt: '2026-12-02 00:00:00',
    };

    // 1) 推送：图片应复制进 99-附件，正文改写为 Obsidian 嵌入语法
    noteSync.pushNotes({ vaultDir, notes: [note], subjects: [] });
    const attach = path.join(vaultDir, '99-附件');
    const files = fs.readdirSync(attach).filter((f) => f.startsWith('note-n1-'));
    assert.equal(files.length, 1);
    const md = findMarkdown(path.join(vaultDir, '10-笔记'))[0];
    assert.ok(md, '应生成笔记镜像 md');
    let mdText = fs.readFileSync(md, 'utf8');
    assert.match(mdText, /!\[\[note-n1-[0-9a-f]{10}\.png\|图A\]\]/);
    assert.doesNotMatch(mdText, /openexam-asset/);

    // 2) 模拟在 Obsidian 里改文字（保留嵌入图），回流应还原成 openexam 链接
    fs.writeFileSync(md, `${mdText}\n补充一句。\n`);
    let saved = null;
    noteSync.pullNotes({
      vaultDir,
      notes: [note],
      saveNote: (input) => { saved = input; return input; },
    });
    assert.ok(saved, '回流应调用 saveNote');
    assert.match(saved.content, /!\[图A\]\(openexam-asset:\/\/note-assets\/n1\/a\.png\)/);
    assert.doesNotMatch(saved.content, /!\[\[/);
    assert.match(saved.content, /补充一句/);

    // 3) 笔记去掉图后再推送：旧附件应被清理
    const noImage = { ...note, content: '## 概念\n\n已经没有图了。\n', updatedAt: '2026-12-02 01:00:00' };
    noteSync.pushNotes({ vaultDir, notes: [noImage], subjects: [] });
    const left = fs.readdirSync(attach).filter((f) => f.startsWith('note-n1-'));
    assert.equal(left.length, 0, '删图后不应残留附件');
  } finally {
    restore();
    fs.rmSync(userData, { recursive: true, force: true });
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});
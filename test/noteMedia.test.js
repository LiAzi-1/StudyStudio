'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const media = require('../src/main/obsidian/noteMedia.js');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('exportNoteMedia：复制图片到 99-附件、改写为 Obsidian 嵌入语法', () => {
  const vault = tmpDir('vault-');
  const srcDir = tmpDir('src-');
  const src = path.join(srcDir, 'a.png');
  fs.writeFileSync(src, Buffer.from('fakepng'));
  try {
    const body = '## 概念\n\n![图A](openexam-asset://note-assets/n1/a.png)\n';
    const out = media.exportNoteMedia({
      body,
      vaultDir: vault,
      noteId: 'n1',
      resolveSource: () => ({ abs: src, ext: 'png' }),
    });
    assert.equal(out.assets.length, 1);
    assert.match(out.assets[0].fileName, /^note-n1-[0-9a-f]{10}\.png$/);
    assert.ok(fs.existsSync(path.join(vault, '99-附件', out.assets[0].fileName)));
    assert.match(out.body, /!\[\[note-n1-[0-9a-f]{10}\.png\|图A\]\]/);
    assert.doesNotMatch(out.body, /openexam-asset/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
});

test('exportNoteMedia：源缺失时保留原链接并给出 warning', () => {
  const vault = tmpDir('vault-');
  try {
    const body = '![x](openexam-asset://note-assets/n2/missing.png)';
    const out = media.exportNoteMedia({ body, vaultDir: vault, noteId: 'n2', resolveSource: () => null });
    assert.equal(out.assets.length, 0);
    assert.equal(out.warnings.length, 1);
    assert.equal(out.body, body);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test('exportNoteMedia：同一图片多次引用只导出一次，但每处都改写', () => {
  const vault = tmpDir('vault-');
  const srcDir = tmpDir('src-');
  const src = path.join(srcDir, 'a.png');
  fs.writeFileSync(src, Buffer.from('same'));
  try {
    const url = 'openexam-asset://note-assets/n3/a.png';
    const body = `![一](${url})\n正文\n![二](${url})`;
    const out = media.exportNoteMedia({ body, vaultDir: vault, noteId: 'n3', resolveSource: () => ({ abs: src, ext: 'png' }) });
    assert.equal(out.assets.length, 1);
    const matches = out.body.match(/!\[\[/g) || [];
    assert.equal(matches.length, 2);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
});

test('restoreNoteMedia：把 ![[name|alt]] 还原为 openexam 链接', () => {
  const assets = [{ fileName: 'note-n4-abc.png', file: '99-附件/note-n4-abc.png', srcUrl: 'openexam-asset://note-assets/n4/a.png', alt: '原图' }];
  const body = '前\n![[note-n4-abc.png|图注]]\n![[note-n4-abc.png]]\n后';
  const out = media.restoreNoteMedia({ body, assets });
  assert.match(out, /!\[图注\]\(openexam-asset:\/\/note-assets\/n4\/a\.png\)/);
  assert.match(out, /!\[原图\]\(openexam-asset:\/\/note-assets\/n4\/a\.png\)/);
  assert.doesNotMatch(out, /!\[\[/);
});

test('restoreNoteMedia：未知嵌入原样保留', () => {
  const body = '![[some-other.png]]';
  assert.equal(media.restoreNoteMedia({ body, assets: [] }), body);
});

test('pruneNoteMedia：只删本笔记前缀且不在 keep 里的旧图', () => {
  const vault = tmpDir('vault-');
  const dir = path.join(vault, '99-附件');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'note-n5-old.png'), 'old');
  fs.writeFileSync(path.join(dir, 'note-n5-new.png'), 'new');
  fs.writeFileSync(path.join(dir, 'note-other-x.png'), 'x');
  fs.writeFileSync(path.join(dir, 'unrelated.png'), 'u');
  try {
    const res = media.pruneNoteMedia({ vaultDir: vault, noteId: 'n5', keepFileNames: ['note-n5-new.png'] });
    assert.equal(res.removed, 1);
    assert.ok(fs.existsSync(path.join(dir, 'note-n5-new.png')));
    assert.ok(!fs.existsSync(path.join(dir, 'note-n5-old.png')));
    assert.ok(fs.existsSync(path.join(dir, 'note-other-x.png')));
    assert.ok(fs.existsSync(path.join(dir, 'unrelated.png')));
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
'use strict';
/**
 * 笔记图片 ↔ Obsidian 附件同步（纯文件逻辑，不依赖 electron，便于单测）。
 *
 * 应用内图片用 `![alt](openexam-asset://note-assets/<noteId>/<file>)` 引用，
 * 文件在 userData/note-assets；Obsidian 不认这个协议，也不在 vault 里能找到文件。
 *
 * 推送时：把源图片复制到 vault 的「99-附件」目录，文件名用内容 hash（换图自动更新、
 * 同名不冲突），并把正文改写成 Obsidian 嵌入语法 `![[note-<id>-<hash>.<ext>|alt]]`。
 * 回流时：按同步记录把 `![[...]]` 还原回原 openexam-asset 链接，保证应用内仍能显示。
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const IMAGE_MD_RE = /!\[([^\]]*)\]\((openexam-asset:\/\/[^)\s]+)\)/g;
const WIKI_EMBED_RE = /!\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g;

function safeSegment(text) {
  return String(text || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'note';
}

function shortHash(buf) {
  return crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10);
}

function assetDir(vaultDir) {
  return path.join(vaultDir, '99-附件');
}

/**
 * 把正文里的 openexam-asset 图片导出到 vault「99-附件」并改写成 Obsidian 嵌入语法。
 * @param {{ body: string, vaultDir: string, noteId: string,
 *           resolveSource: (url: string) => ({ abs: string, ext?: string } | null) }} input
 * @returns {{ body: string, assets: Array<{fileName:string,file:string,srcUrl:string,alt:string}>, warnings: string[] }}
 */
function exportNoteMedia({ body, vaultDir, noteId, resolveSource }) {
  const text = String(body || '');
  const assets = [];
  const warnings = [];
  const used = new Set();
  const idSeg = safeSegment(noteId);

  const out = text.replace(IMAGE_MD_RE, (whole, alt, url) => {
    let src = null;
    try {
      src = resolveSource ? resolveSource(url) : null;
    } catch {
      src = null;
    }
    if (!src || !src.abs || !fs.existsSync(src.abs)) {
      warnings.push(`图片源不存在，保留原链接：${url}`);
      return whole;
    }
    let buf;
    try {
      buf = fs.readFileSync(src.abs);
    } catch {
      warnings.push(`读取图片失败：${url}`);
      return whole;
    }
    const ext = String(src.ext || path.extname(src.abs).slice(1) || 'png').toLowerCase();
    const fileName = `note-${idSeg}-${shortHash(buf)}.${ext}`;
    const dir = assetDir(vaultDir);
    try {
      fs.mkdirSync(dir, { recursive: true });
      const dst = path.join(dir, fileName);
      if (!fs.existsSync(dst)) fs.copyFileSync(src.abs, dst);
    } catch {
      warnings.push(`复制图片失败：${url}`);
      return whole;
    }
    const cleanAlt = String(alt || '').replace(/[|\]]/g, ' ').trim();
    if (!used.has(fileName)) {
      used.add(fileName);
      assets.push({ fileName, file: `99-附件/${fileName}`, srcUrl: url, alt: cleanAlt });
    }
    return cleanAlt ? `![[${fileName}|${cleanAlt}]]` : `![[${fileName}]]`;
  });

  return { body: out, assets, warnings };
}

/** 把 vault 里的 Obsidian 嵌入语法还原回 openexam-asset 链接（回流用） */
function restoreNoteMedia({ body, assets }) {
  const map = new Map((assets || []).map((item) => [item.fileName, item]));
  return String(body || '').replace(WIKI_EMBED_RE, (whole, name, alt) => {
    const record = map.get(String(name || '').trim());
    if (!record) return whole;
    const text = String(alt || record.alt || '').trim();
    return `![${text}](${record.srcUrl})`;
  });
}

/** 清理某笔记在 vault「99-附件」里不再被引用的旧图（按 note-<id>- 前缀识别） */
function pruneNoteMedia({ vaultDir, noteId, keepFileNames }) {
  const idSeg = safeSegment(noteId);
  const prefix = `note-${idSeg}-`;
  const keep = keepFileNames instanceof Set ? keepFileNames : new Set(keepFileNames || []);
  const dir = assetDir(vaultDir);
  let removed = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return { removed };
  }
  for (const name of entries) {
    if (!name.startsWith(prefix) || keep.has(name)) continue;
    try {
      fs.unlinkSync(path.join(dir, name));
      removed += 1;
    } catch {
      /* 被 Obsidian 占用等，留到下一轮 */
    }
  }
  return { removed };
}

module.exports = {
  IMAGE_MD_RE,
  WIKI_EMBED_RE,
  assetDir,
  exportNoteMedia,
  restoreNoteMedia,
  pruneNoteMedia,
};
#!/usr/bin/env python3
"""换图后强制刷新引用：给指定页的裁图换新 id/URL，并同步替换笔记正文。

为什么需要：Electron 自定义图片协议会把同一 URL 的响应缓存在 Chromium 里，
只替换磁盘文件、URL 不变时，界面仍显示旧图（2026-12-08 第 6 章 217 页复现）。
换新文件名是最直接的 cache bust，旧缓存条目自然失效；协议层 no-store 另行修复。

用法：
  python scripts/bust-figure-cache.py --subject-id subj_x --note-id <noteId> --pages 217
"""

import argparse
import hashlib
import json
import os
import shutil
import sqlite3
from pathlib import Path


def parse_pages(value):
    pages = []
    for part in str(value or "").split(","):
        part = part.strip()
        if not part:
            continue
        if "-" in part:
            start, end = part.split("-", 1)
            pages.extend(range(int(start), int(end) + 1))
        else:
            pages.append(int(part))
    return sorted(set(pages))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--subject-id", required=True)
    parser.add_argument("--note-id", required=True)
    parser.add_argument("--pages", required=True)
    parser.add_argument("--data-root", default="D:/StudyStudio/data")
    parser.add_argument("--db", default="D:/StudyStudio/data/openexam.db")
    args = parser.parse_args()

    book = Path(args.data_root) / "subjects" / args.subject_id / "教材"
    index_path = book / "插图.json"
    asset_dir = Path(args.data_root) / "question-assets" / "textbook" / args.subject_id
    index = json.loads(index_path.read_text(encoding="utf-8"))
    pages = set(parse_pages(args.pages))

    mapping = {}
    figures = index.get("figures", [])
    for figure in figures:
        page = int(figure.get("page") or 0)
        if page not in pages:
            continue
        old_id = str(figure.get("id") or "")
        if not old_id:
            continue
        seed = f"{old_id}|cachebust-v2"
        new_id = f"p{page:04d}_{hashlib.md5(seed.encode('utf-8')).hexdigest()[:10]}"
        source = asset_dir / f"{old_id}.jpg"
        target = asset_dir / f"{new_id}.jpg"
        if not source.exists():
            continue
        if not target.exists():
            shutil.copyfile(source, target)
        figure["id"] = new_id
        figure["url"] = (
            f"openexam-asset://question-assets/textbook/{args.subject_id}/{new_id}.jpg"
        )
        figure["size"] = target.stat().st_size
        mapping[old_id] = new_id

    tmp = index_path.with_suffix(".json.bust.tmp")
    tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, index_path)

    changed = 0
    if mapping:
        con = sqlite3.connect(args.db)
        try:
            row = con.execute("SELECT content FROM notes WHERE id = ?", (args.note_id,)).fetchone()
            if not row:
                raise SystemExit(f"笔记不存在：{args.note_id}")
            content = row[0] or ""
            for old_id, new_id in mapping.items():
                content = content.replace(f"{old_id}.jpg", f"{new_id}.jpg")
            con.execute(
                "UPDATE notes SET content = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (content, args.note_id),
            )
            con.commit()
            changed = 1
        finally:
            con.close()

    print(json.dumps({
        "subjectId": args.subject_id,
        "noteId": args.note_id,
        "pages": sorted(pages),
        "mapping": mapping,
        "noteUpdated": bool(changed),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
#!/usr/bin/env python3
"""补全教材整页图（本地渲染，不调用 AI）。

按教材页图落盘格式写入：
  教材/页图/页-XXXX.jpg
  教材/插图.json 的 pageImages（保留已有 figures）
渲染缩放与渲染层 renderPageToJpeg 一致（1.6–2.2 倍，目标宽 1400px）。

用法：
  python scripts/backfill-textbook-page-images.py \
    --subject-id subj_xxx --pdf D:/mineru-work/textbook-subj_xxx.pdf \
    --data-root D:/StudyStudio/data [--from 1 --to 415] [--force]
"""

import argparse
import json
import os
import sys
from pathlib import Path

import fitz
from PIL import Image


def render_page_image(doc, page_no):
    page = doc[page_no - 1]
    base_width = max(float(page.rect.width), 1.0)
    scale = min(2.2, max(1.6, 1400.0 / base_width))
    pixmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    return Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)


def write_jpeg(image, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + f".{os.getpid()}.tmp")
    image.save(tmp, "JPEG", quality=85, optimize=True)
    os.replace(tmp, target)
    return target.stat().st_size


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--subject-id", required=True)
    parser.add_argument("--pdf", required=True)
    parser.add_argument("--data-root", default="D:/StudyStudio/data")
    parser.add_argument("--from", dest="from_page", type=int, default=0)
    parser.add_argument("--to", dest="to_page", type=int, default=0)
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    book_dir = Path(args.data_root) / "subjects" / args.subject_id / "教材"
    page_dir = book_dir / "页图"
    index_path = book_dir / "插图.json"
    if not book_dir.exists():
        raise SystemExit(f"教材目录不存在：{book_dir}")
    if not Path(args.pdf).exists():
        raise SystemExit(f"PDF 不存在：{args.pdf}")

    index = {}
    if index_path.exists():
        index = json.loads(index_path.read_text(encoding="utf-8"))
    page_images = {int(item.get("page") or 0): item for item in index.get("pageImages", [])}
    figures = index.get("figures", []) or []
    file_name = index.get("fileName") or "textbook.pdf"

    doc = fitz.open(args.pdf)
    total = doc.page_count
    start = args.from_page or 1
    end = args.to_page or total
    end = min(end, total)

    done = 0
    skipped = 0
    failed = []
    for page_no in range(start, end + 1):
        target = page_dir / f"页-{page_no:04d}.jpg"
        if not args.force and target.exists() and page_images.get(page_no):
            skipped += 1
            continue
        try:
            image = render_page_image(doc, page_no)
            size = write_jpeg(image, target)
            page_images[page_no] = {
                "page": page_no,
                "file": f"页图/页-{page_no:04d}.jpg",
                "size": size,
            }
            done += 1
        except Exception as error:  # noqa: BLE001
            failed.append({"page": page_no, "error": str(error)})
        if done % 25 == 0:
            print(f"rendered {done} pages (up to {page_no})", flush=True)
    doc.close()

    payload = {
        "version": index.get("version", 1),
        "fileName": file_name,
        "figures": figures,
        "pageImages": [page_images[key] for key in sorted(page_images) if key > 0],
    }
    tmp = index_path.with_suffix(index_path.suffix + f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, index_path)

    print(json.dumps({
        "subjectId": args.subject_id,
        "pdf": args.pdf,
        "totalPages": total,
        "rendered": done,
        "skipped": skipped,
        "failed": failed[:10],
        "failedCount": len(failed),
        "pageImages": len(payload["pageImages"]),
        "figures": len(figures),
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    sys.exit(main())
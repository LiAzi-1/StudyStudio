#!/usr/bin/env python3
"""合并同一页上重复图号的多个图块，裁成一张完整图。

电力系统分析那本的 MinerU 把同一张图的 (a)(b) 子图拆成了多条记录（如 1-6 左右两半、
6-5 两部分），AI 引用时只会拿到半张。这里对「同页同图号」的多条记录取外接 bbox，
用整页图重新裁一张，保留一条记录并删除多余记录。

跨页同图号（同一图号出现在不同页）不自动处理，只报告，避免误删真实图。

用法：
  python scripts/merge-duplicate-figures.py --subject-id subj_x --pdf ... [--dry-run]
"""

import argparse
import json
import os
import sys
from collections import defaultdict
from pathlib import Path

import fitz
from PIL import Image


def render_page(doc, page_no):
    page = doc[page_no - 1]
    base_width = max(float(page.rect.width), 1.0)
    scale = min(2.2, max(1.6, 1400.0 / base_width))
    pixmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    return Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)


def crop(image, box, pad=12):
    x1, y1, x2, y2 = box
    left = max(0, int((x1 - pad) / 1000 * image.width))
    top = max(0, int((y1 - pad) / 1000 * image.height))
    right = min(image.width, int((x2 + pad) / 1000 * image.width + 0.999))
    bottom = min(image.height, int((y2 + pad) / 1000 * image.height + 0.999))
    if right - left < 30 or bottom - top < 30:
        return None
    return image.crop((left, top, right, bottom))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--subject-id", required=True)
    parser.add_argument("--pdf", required=True)
    parser.add_argument("--data-root", default="D:/StudyStudio/data")
    parser.add_argument("--bottom", type=int, default=30)
    parser.add_argument("--max-area", type=float, default=0.7)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    book = Path(args.data_root) / "subjects" / args.subject_id / "教材"
    index_path = book / "插图.json"
    asset_dir = Path(args.data_root) / "question-assets" / "textbook" / args.subject_id
    index = json.loads(index_path.read_text(encoding="utf-8"))
    figures = index.get("figures", [])

    groups = defaultdict(list)
    for figure in figures:
        groups[str(figure.get("no") or "")].append(figure)

    to_remove = []
    merged = []
    cross_page = []
    skipped = []
    doc = None
    for no, items in groups.items():
        if len(items) < 2:
            continue
        pages = sorted({int(item.get("page") or 0) for item in items})
        if len(pages) > 1:
            cross_page.append({"no": no, "pages": pages, "count": len(items)})
            continue
        boxes = [item.get("bbox") for item in items if isinstance(item.get("bbox"), list)]
        if len(boxes) != len(items):
            skipped.append({"no": no, "reason": "bbox 不完整"})
            continue
        page = pages[0]
        box = [
            min(item[0] for item in boxes),
            min(item[1] for item in boxes),
            max(item[2] for item in boxes),
            max(item[3] for item in boxes),
        ]
        box[3] = min(1000, box[3] + args.bottom)
        area = max(0, box[2] - box[0]) * max(0, box[3] - box[1]) / 1_000_000
        if area > args.max_area:
            skipped.append({"no": no, "reason": f"外接框过大 {area:.2f}"})
            continue
        if doc is None:
            doc = fitz.open(args.pdf)
        image = render_page(doc, page)
        cropped = crop(image, box)
        if cropped is None:
            skipped.append({"no": no, "reason": "裁图过小"})
            continue
        keep = max(items, key=lambda item: len(str(item.get("caption") or "")))
        target = asset_dir / f"{keep['id']}.jpg"
        if not args.dry_run:
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_suffix(".merge.tmp.jpg")
            cropped.save(tmp, "JPEG", quality=90, optimize=True)
            os.replace(tmp, target)
            keep["bbox"] = box
            keep["size"] = target.stat().st_size
            for item in items:
                if item is not keep:
                    to_remove.append(item)
        merged.append({"no": no, "page": page, "count": len(items), "bbox": box})
    if doc is not None:
        doc.close()

    if not args.dry_run:
        remove_ids = {item["id"] for item in to_remove}
        index["figures"] = [figure for figure in figures if figure.get("id") not in remove_ids]
        index["figures"].sort(key=lambda figure: (int(figure.get("page") or 0), str(figure.get("no") or "")))
        tmp = index_path.with_suffix(".json.merge.tmp")
        tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, index_path)
        for item in to_remove:
            try:
                (asset_dir / f"{item['id']}.jpg").unlink()
            except FileNotFoundError:
                pass

    print(json.dumps({
        "merged": merged,
        "removed": len(to_remove),
        "crossPage": cross_page,
        "skipped": skipped,
        "dryRun": args.dry_run,
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    sys.exit(main())
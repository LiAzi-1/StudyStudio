#!/usr/bin/env python3
"""用 MinerU 版面图块为指定页补齐缺失图号（图号顺序由页内图注决定）。

场景：AI 识图漏掉了整页图（如第 255 页 6-57/6-58/6-59），MinerU 的
content_list.json 仍检出了图块。这里按版面位置分组、按图号顺序裁图并写入索引。

用法：
  python scripts/fill-figures-from-mineru.py --subject-id subj_x --pdf ... \
    --out-dir .../out-chapter-xxx --page 255 --numbers 6-57,6-58,6-59 --merge-top 300

分组规则：
- 若开启 --merge-top，先把 y2 <= merge-top 的块合并为一组（同一图的上下两半）；
- 其余块按水平中心从左到右各成一组；
- 组数必须等于图号数，否则不写，避免错配。
"""

import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

import fitz
from PIL import Image


def load_blocks(out_dir):
    blocks = []
    for file in sorted(Path(out_dir).glob("content_list*.json")):
        try:
            data = json.loads(file.read_text(encoding="utf-8"))
        except Exception:
            continue
        if isinstance(data, list):
            blocks.extend(data)
    return blocks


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
    return image.crop((left, top, right, bottom))


def caption_of(page_md, number):
    if not page_md.exists():
        return ''
    for line in page_md.read_text(encoding="utf-8").splitlines():
        text = line.strip().replace('睏', '')
        if re.match(rf"图\s*{re.escape(number)}\b", text):
            return text[:160]
    return ''


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--subject-id", required=True)
    parser.add_argument("--pdf", required=True)
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--page", type=int, required=True)
    parser.add_argument("--numbers", required=True)
    parser.add_argument("--merge-top", type=int, default=0)
    parser.add_argument("--bottom", type=int, default=45)
    parser.add_argument("--pad", type=int, default=12)
    parser.add_argument("--data-root", default="D:/StudyStudio/data")
    args = parser.parse_args()

    numbers = [item.strip() for item in args.numbers.split(",") if item.strip()]
    blocks = [block for block in load_blocks(args.out_dir) if str(block.get("type")) == "image"]
    boxes = []
    for block in blocks:
        if int(block.get("page_idx", -1)) + 1 != args.page:
            continue
        box = block.get("bbox")
        if not isinstance(box, list) or len(box) < 4:
            continue
        clipped = [
            max(0, min(1000, int(round(float(box[0]))))),
            max(0, min(1000, int(round(float(box[1]))))),
            max(0, min(1000, int(round(float(box[2]))))),
            max(0, min(1000, int(round(float(box[3]))))),
        ]
        if clipped[2] - clipped[0] < 15 or clipped[3] - clipped[1] < 15:
            continue
        boxes.append(clipped)
    if not boxes:
        raise SystemExit(f"第 {args.page} 页 MinerU 没有图块")

    groups = []
    rest = boxes
    if args.merge_top:
        top = [box for box in boxes if box[3] <= args.merge_top]
        rest = [box for box in boxes if box[3] > args.merge_top]
        if top:
            groups.append([
                min(box[0] for box in top), min(box[1] for box in top),
                max(box[2] for box in top), max(box[3] for box in top),
            ])
    for box in sorted(rest, key=lambda item: (item[0] + item[2]) / 2):
        groups.append(box)

    if len(groups) != len(numbers):
        raise SystemExit(f"分组数 {len(groups)} 与图号数 {len(numbers)} 不一致，拒绝写入：{groups}")

    book = Path(args.data_root) / "subjects" / args.subject_id / "教材"
    index_path = book / "插图.json"
    asset_dir = Path(args.data_root) / "question-assets" / "textbook" / args.subject_id
    page_md = book / f"页-{args.page:04d}.md"
    index = json.loads(index_path.read_text(encoding="utf-8"))
    index["figures"] = [figure for figure in index.get("figures", []) if int(figure.get("page") or 0) != args.page]

    doc = fitz.open(args.pdf)
    try:
        image = render_page(doc, args.page)
    finally:
        doc.close()

    added = []
    for number, box in zip(numbers, groups):
        expanded = [box[0], box[1], box[2], min(1000, box[3] + args.bottom)]
        cropped = crop(image, expanded, args.pad)
        digest = hashlib.md5(f"{number}|{json.dumps(expanded)}".encode("utf-8")).hexdigest()[:10]
        figure_id = f"p{args.page:04d}_{digest}"
        target = asset_dir / f"{figure_id}.jpg"
        target.parent.mkdir(parents=True, exist_ok=True)
        tmp = target.with_suffix(".tmp.jpg")
        cropped.save(tmp, "JPEG", quality=90, optimize=True)
        os.replace(tmp, target)
        caption = caption_of(page_md, number) or f"图 {number}（教材第 {args.page} 页）"
        index["figures"].append({
            "id": figure_id,
            "no": number,
            "page": args.page,
            "caption": caption,
            "bbox": expanded,
            "url": f"openexam-asset://question-assets/textbook/{args.subject_id}/{figure_id}.jpg",
            "size": target.stat().st_size,
        })
        added.append({"no": number, "bbox": expanded, "id": figure_id, "caption": caption})

    index["figures"].sort(key=lambda figure: (int(figure.get("page") or 0), str(figure.get("no") or "")))
    tmp = index_path.with_suffix(".json.fill.tmp")
    tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, index_path)
    print(json.dumps({"page": args.page, "added": added}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    sys.exit(main())
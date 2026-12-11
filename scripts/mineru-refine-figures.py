#!/usr/bin/env python3
"""用 MinerU 的版面图块校正已裁插图的 bbox（图号与 caption 保留 AI 结果）。

背景：多模态 API 给的 bbox 常只框到箭头/局部；MinerU 的版面模型会给出
每页真实图块区域（0-1000 归一化），同一张图的 (a)(b) 子图会拆成多个相邻块。
这里把同一页的图块按纵向重叠聚类成“一张图”，再按位置与已有图号匹配，
用整页图重新裁出完整插图，只覆盖图片与 bbox，不改图号、caption 与正文。

用法：
  python scripts/mineru-refine-figures.py --subject-id subj_x \
    --pdf D:/mineru-work/textbook-subj_x.pdf \
    --out-dir D:/mineru-work/out-chapter-xxx --pages 217
"""

import argparse
import json
import os
import re
import sys
from pathlib import Path

import fitz
from PIL import Image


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


def load_blocks(out_dir):
    files = sorted(Path(out_dir).glob("content_list*.json"))
    blocks = []
    for file in files:
        try:
            data = json.loads(file.read_text(encoding="utf-8"))
        except Exception:
            continue
        if isinstance(data, list):
            blocks.extend(data)
    return blocks


def cluster_boxes(boxes):
    groups = []
    for box in sorted(boxes, key=lambda item: item[1]):
        placed = False
        for group in groups:
            y1 = min(item[1] for item in group)
            y2 = max(item[3] for item in group)
            overlap = min(y2, box[3]) - max(y1, box[1])
            min_height = min(y2 - y1, box[3] - box[1])
            if min_height > 0 and overlap / min_height >= 0.25:
                group.append(box)
                placed = True
                break
        if not placed:
            groups.append([box])
    result = []
    for group in groups:
        result.append([
            min(item[0] for item in group),
            min(item[1] for item in group),
            max(item[2] for item in group),
            max(item[3] for item in group),
        ])
    return sorted(result, key=lambda item: (item[1] + item[3]) / 2)


def center(box):
    return (box[1] + box[3]) / 2


def render_page(doc, page_no):
    page = doc[page_no - 1]
    base_width = max(float(page.rect.width), 1.0)
    scale = min(2.2, max(1.6, 1400.0 / base_width))
    pixmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    return Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)


def crop(image, box, pad=10):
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
    parser.add_argument("--out-dir", required=True)
    parser.add_argument("--data-root", default="D:/StudyStudio/data")
    parser.add_argument("--pages", required=True)
    parser.add_argument("--distance", type=float, default=260, help="图号与图块中心的最大匹配距离(0-1000)")
    parser.add_argument("--pad", type=int, default=10)
    parser.add_argument("--bottom", type=int, default=45, help="向下扩展量(0-1000)，用于包含图注整行")
    args = parser.parse_args()

    book = Path(args.data_root) / "subjects" / args.subject_id / "教材"
    index_path = book / "插图.json"
    asset_dir = Path(args.data_root) / "question-assets" / "textbook" / args.subject_id
    index = json.loads(index_path.read_text(encoding="utf-8"))
    figures = index.get("figures", [])
    blocks = load_blocks(args.out_dir)
    pages = parse_pages(args.pages)

    page_boxes = {}
    for block in blocks:
        if str(block.get("type")) != "image":
            continue
        box = block.get("bbox")
        page_no = int(block.get("page_idx", -1)) + 1
        if page_no not in pages or not isinstance(box, list) or len(box) < 4:
            continue
        clipped = [
            max(0, min(1000, int(round(float(box[0]))))),
            max(0, min(1000, int(round(float(box[1]))))),
            max(0, min(1000, int(round(float(box[2]))))),
            max(0, min(1000, int(round(float(box[3]))))),
        ]
        if clipped[2] - clipped[0] < 15 or clipped[3] - clipped[1] < 15:
            continue
        page_boxes.setdefault(page_no, []).append(clipped)

    doc = fitz.open(args.pdf)
    report = []
    try:
        for page_no in pages:
            boxes = page_boxes.get(page_no) or []
            if not boxes:
                report.append({"page": page_no, "status": "mineru-no-figure"})
                continue
            clusters = cluster_boxes(boxes)
            targets = [
                figure for figure in figures
                if int(figure.get("page") or 0) == page_no and isinstance(figure.get("bbox"), list)
            ]
            if not targets:
                report.append({"page": page_no, "status": "no-ai-figure", "clusters": len(clusters)})
                continue
            targets.sort(key=lambda figure: center(figure["bbox"]))
            image = render_page(doc, page_no)
            used = set()
            changes = []
            for figure in targets:
                best_index = -1
                best_distance = None
                for index_value, cluster in enumerate(clusters):
                    if index_value in used:
                        continue
                    distance = abs(center(cluster) - center(figure["bbox"]))
                    if best_distance is None or distance < best_distance:
                        best_distance = distance
                        best_index = index_value
                if best_index < 0 or best_distance is None or best_distance > args.distance:
                    continue
                used.add(best_index)
                cluster = clusters[best_index]
                # MinerU 的图块只包图形本体，图注是紧贴下方的独立文本行；
                # 固定向下扩一段，保证「图 6-1 …」整行进入裁图。
                expanded = [
                    cluster[0], cluster[1], cluster[2],
                    max(cluster[3], min(1000, cluster[3] + args.bottom)),
                ]
                cropped = crop(image, expanded, args.pad)
                if cropped is None:
                    continue
                target_file = asset_dir / f"{figure['id']}.jpg"
                tmp = target_file.with_suffix(".tmp.jpg")
                cropped.save(tmp, "JPEG", quality=90, optimize=True)
                os.replace(tmp, target_file)
                old_bbox = figure["bbox"]
                figure["bbox"] = expanded
                figure["size"] = target_file.stat().st_size
                changes.append({
                    "no": figure.get("no"),
                    "old": old_bbox,
                    "new": expanded,
                    "distance": round(best_distance, 1),
                })
            report.append({
                "page": page_no,
                "status": "updated" if changes else "no-match",
                "clusters": clusters,
                "changes": changes,
            })
    finally:
        doc.close()

    tmp = index_path.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, index_path)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
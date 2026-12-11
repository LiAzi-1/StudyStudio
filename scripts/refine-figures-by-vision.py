#!/usr/bin/env python3
"""用视觉模型校正已有图号的裁剪框（含图注），补 MinerU 没检出版面的页。

任务格式：
  --tasks "223:6-13;225:6-15,6-16,6-17;257:6-60,6-61"

每页只发一次整页图 + 候选图号，要求模型返回每张图的完整 bbox（图形+图注）。
已有图号复用原 id 覆盖文件；新图号新建 id。模型漏掉/bbox 异常的图号保持原样。

用法：
  python scripts/refine-figures-by-vision.py --subject-id subj_x --pdf ... \
    --data-root D:/StudyStudio/data --tasks "223:6-13;..."
"""

import argparse
import base64
import hashlib
import io
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

import fitz
import requests
from PIL import Image

PROMPT = """你在校正教材插图的裁剪框。下面给出整页教材扫描图，以及本页需要定位的图号。

要求：
- 为每个图号给出**完整**的 bbox，覆盖图形本体（坐标轴/曲线/方框/箭头/图内标注/子图 (a)(b)）以及紧贴图形下方的图注整行；
- 不要把正文段落、页眉页脚、相邻的另一张图框进来；
- bbox 格式 [左, 上, 右, 下]，0-1000 整数，左上 [0,0]、右下 [1000,1000]；
- 图号必须原样使用给定的候选图号，不要改写；
- 找不到某张图就省略该图号，不要编造位置。

本页候选图号：%s
上一次的 bbox（仅供参考，可能偏小）：%s

只输出 JSON：{"figures":[{"no":"6-13","bbox":[120,300,880,760],"caption":"图 6-13 …"}]}
"""

CN_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


def normalize_no(value):
    match = re.search(r"(\d+)\s*[-.．—–]\s*(\d+)", str(value or ""))
    return f"{match.group(1)}-{match.group(2)}" if match else ""


def load_ai_settings(db_path):
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        row = con.execute("SELECT value FROM app_settings WHERE key='ai_settings'").fetchone()
    finally:
        con.close()
    data = json.loads(row[0]) if row else {}
    return (
        str(data.get("apiBase") or "https://api.deepseek.com/v1").rstrip("/"),
        str(data.get("apiKey") or "").strip(),
        str(data.get("model") or "").strip(),
    )


def render_page(doc, page_no):
    page = doc[page_no - 1]
    base_width = max(float(page.rect.width), 1.0)
    scale = min(2.2, max(1.6, 1400.0 / base_width))
    pixmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    return Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)


def image_base64(image, quality=85):
    buffer = io.BytesIO()
    image.save(buffer, "JPEG", quality=quality, optimize=True)
    return base64.b64encode(buffer.getvalue()).decode("ascii")


def call_vision(api_base, api_key, model, image_b64, prompt, retries=5, timeout=240, max_tokens=2000):
    payload = {
        "model": model,
        "messages": [{
            "role": "user",
            "content": [
                {"type": "text", "text": prompt},
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{image_b64}"}},
            ],
        }],
        "max_tokens": max_tokens,
        "temperature": 0,
        "thinking": {"type": "disabled"},
    }
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    last_error = None
    for attempt in range(1, retries + 1):
        try:
            response = requests.post(f"{api_base}/chat/completions", headers=headers, json=payload, timeout=timeout)
            if response.status_code >= 400:
                raise RuntimeError(f"HTTP {response.status_code}: {response.text[:240]}")
            body = response.json()
            message = (body.get("choices") or [{}])[0].get("message") or {}
            content = message.get("content")
            if isinstance(content, list):
                content = "".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
            if not str(content or "").strip():
                content = message.get("reasoning_content") or message.get("reasoning") or ""
            if not str(content or "").strip():
                raise RuntimeError("模型返回空内容")
            return str(content)
        except Exception as error:  # noqa: BLE001
            last_error = error
            if attempt < retries:
                time.sleep(4 * attempt)
    raise RuntimeError(str(last_error))


def extract_json(text):
    source = str(text or "").strip()
    source = re.sub(r"^```(?:json)?\s*", "", source, flags=re.I)
    source = re.sub(r"\s*```$", "", source)
    first, last = source.find("{"), source.rfind("}")
    if first < 0 or last <= first:
        raise ValueError("响应里没有 JSON")
    return json.loads(source[first:last + 1])


def crop(image, box, pad=12, bottom=20):
    x1, y1, x2, y2 = box
    y2 = min(1000, y2 + bottom)
    left = max(0, int((x1 - pad) / 1000 * image.width))
    top = max(0, int((y1 - pad) / 1000 * image.height))
    right = min(image.width, int((x2 + pad) / 1000 * image.width + 0.999))
    bottom_px = min(image.height, int((y2 + pad) / 1000 * image.height + 0.999))
    if right - left < 30 or bottom_px - top < 30:
        return None, None
    return image.crop((left, top, right, bottom_px)), [x1, y1, x2, y2]


def parse_tasks(value):
    tasks = []
    for part in str(value or "").split(";"):
        part = part.strip()
        if not part or ":" not in part:
            continue
        page, numbers = part.split(":", 1)
        page = int(page)
        items = []
        for item in numbers.split(","):
            item = item.strip()
            if not item:
                continue
            if "=" in item:
                number, hint = item.split("=", 1)
                items.append({"no": number.strip(), "hint": hint.strip()})
            else:
                items.append({"no": item, "hint": ""})
        tasks.append((page, items))
    return tasks


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--subject-id", required=True)
    parser.add_argument("--pdf", required=True)
    parser.add_argument("--tasks", required=True)
    parser.add_argument("--data-root", default="D:/StudyStudio/data")
    parser.add_argument("--db", default="D:/StudyStudio/data/openexam.db")
    parser.add_argument("--bottom", type=int, default=20)
    parser.add_argument("--max-area", type=float, default=0.6, help="bbox 面积比例上限，超过视为框入整页")
    args = parser.parse_args()

    api_base, api_key, model = load_ai_settings(args.db)
    if not api_key:
        raise SystemExit("ai_settings 没有 apiKey")

    book = Path(args.data_root) / "subjects" / args.subject_id / "教材"
    index_path = book / "插图.json"
    asset_dir = Path(args.data_root) / "question-assets" / "textbook" / args.subject_id
    index = json.loads(index_path.read_text(encoding="utf-8"))
    figures = index.get("figures", [])

    tasks = parse_tasks(args.tasks)
    report = []
    for page, items in tasks:
        numbers = [item["no"] for item in items]
        existing = [figure for figure in figures if int(figure.get("page") or 0) == page]
        existing = [figure for figure in existing if figure.get("no") in numbers]
        old_desc = "；".join(f"{figure['no']}={figure['bbox']}" for figure in existing) or "无"
        candidates = ", ".join(
            f"{item['no']}（{item['hint']}）" if item["hint"] else item["no"] for item in items
        )
        prompt = PROMPT % (candidates, old_desc)
        doc = fitz.open(args.pdf)
        try:
            image = render_page(doc, page)
        finally:
            doc.close()
        try:
            raw = call_vision(api_base, api_key, model, image_base64(image), prompt)
            parsed = extract_json(raw)
        except Exception as error:  # noqa: BLE001
            report.append({"page": page, "ok": False, "error": str(error)})
            print(json.dumps(report[-1], ensure_ascii=False), flush=True)
            continue

        changes = []
        for item in parsed.get("figures") or []:
            no = normalize_no(item.get("no") or "")
            if no not in numbers:
                continue
            bbox = item.get("bbox")
            if not isinstance(bbox, list) or len(bbox) < 4:
                continue
            bbox = [max(0, min(1000, int(round(float(value))))) for value in bbox[:4]]
            if bbox[2] - bbox[0] < 40 or bbox[3] - bbox[1] < 30:
                continue
            area = max(0, bbox[2] - bbox[0]) * max(0, bbox[3] - bbox[1]) / 1_000_000
            if area > args.max_area:
                continue
            cropped, expanded = crop(image, bbox, bottom=args.bottom)
            if cropped is None:
                continue
            old = next((figure for figure in existing if figure.get("no") == no), None)
            if old:
                figure_id = old["id"]
                old["bbox"] = expanded
                old["size"] = None
            else:
                digest = hashlib.md5(f"{no}|{page}|{json.dumps(expanded)}".encode("utf-8")).hexdigest()[:10]
                figure_id = f"p{page:04d}_{digest}"
            target = asset_dir / f"{figure_id}.jpg"
            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.with_suffix(".tmp.jpg")
            cropped.save(tmp, "JPEG", quality=90, optimize=True)
            os.replace(tmp, target)
            if old:
                old["size"] = target.stat().st_size
            else:
                caption = str(item.get("caption") or "").strip()[:160] or f"图 {no}（教材第 {page} 页）"
                entry = {
                    "id": figure_id,
                    "no": no,
                    "page": page,
                    "caption": caption,
                    "bbox": expanded,
                    "url": f"openexam-asset://question-assets/textbook/{args.subject_id}/{figure_id}.jpg",
                    "size": target.stat().st_size,
                }
                figures.append(entry)
                existing.append(entry)
            changes.append({"no": no, "old": old["bbox"] if old else None, "new": expanded, "area": round(area, 3)})
        report.append({"page": page, "ok": True, "changes": changes, "requested": numbers})
        print(json.dumps(report[-1], ensure_ascii=False), flush=True)

    figures.sort(key=lambda figure: (int(figure.get("page") or 0), str(figure.get("no") or "")))
    index["figures"] = figures
    tmp = index_path.with_suffix(".json.vision.tmp")
    tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.replace(tmp, index_path)
    print(json.dumps({"pages": len(tasks), "updated": sum(1 for item in report if item.get("ok"))}, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
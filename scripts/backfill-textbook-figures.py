#!/usr/bin/env python3
"""重跑教材指定页的 AI 识图并裁出图号插图（会调用识图模型）。

用途：旧版本解析只落了页图、没有图号裁图的教材，按章补回「图号 → 裁图」。
只处理指定页码；默认不改正文，加 --write-text 才回写页 md 与教材全文。

用法：
  python scripts/backfill-textbook-figures.py --subject-id subj_xxx \
    --pdf D:/mineru-work/textbook-subj_xxx.pdf --data-root D:/StudyStudio/data \
    --pages 215-268 [--dry-run] [--write-text] [--concurrency 2]

dry-run 会把结果写到项目 tmp-figure-dryrun/，不改教材与资产目录。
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
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

import fitz
import requests
from PIL import Image

FIGURES_ONLY_PROMPT = """你是教材插图定位助手。只定位这一页教材里的实质插图，不转写整页正文。

只输出一个 JSON 对象（不要代码块标记、不要任何说明）：
{"figures": [{"no": "图 6-3", "bbox": [120, 210, 880, 470], "caption": "频率特性极坐标图"}]}

要求：
- bbox 是插图（含图题、坐标轴、图例）在整页图片中的位置，格式 [左, 上, 右, 下]，
  使用 0-1000 的整数归一化坐标，左上角 [0,0]、右下角 [1000,1000]；
- 只框有实质内容的插图（方框图、结构图、曲线图、波形图、示意图、电路图、极坐标图、伯德图、奈氏图）；
  正文段落、页眉页脚、封面装饰、出版社 logo、纯文字表格一律不框；
- no 写教材里印刷的图号（如「图 6-3」「图3.5(a)」）；看不清图号就写「图 第N页」；
- 本页没有插图时输出 {"figures": []}。

只输出 JSON。"""

PROMPT = """你是教材转写助手。把这一页教材内容完整转写为 Markdown，并列出本页实质插图的位置。

只输出一个 JSON 对象（不要代码块标记、不要任何说明）：
{
  "markdown": "这一页的完整转写正文",
  "figures": [
    {"no": "图 2-40", "bbox": [120, 210, 880, 470], "caption": "两个串联水箱方框图"}
  ]
}

markdown 字段的要求：
- 保留标题层级（# / ## / ###）、列表、表格；
- 数学公式用 $...$ 或 $$...$$ 的 LaTeX 语法，不要退化成 Unicode 上下标；中文、单位、说明留在公式外（如「需要 $\\frac{24}{7} \\approx 3.4$ 小时」），块级公式单独占行；
- 例题和习题保留原始题号，用「**例 1.2**」「**习题 3.5**」一类的加粗标记开头，题目下方如有答案/解析一并保留并标明；
- 概念定义、定理、公式原文照录，不要总结、不要省略、不要添加教材里没有的内容；
- 插图处写明图号，例如「（本页含图：图 2-40 两个串联水箱方框图）」；
- 正文里的换行、引号要按 JSON 字符串规则正确转义。

figures 字段的要求：
- bbox 是插图（含图题、坐标轴、图例）在整页图片中的位置，格式为 [左, 上, 右, 下]，
  使用 0-1000 的整数归一化坐标，左上角 [0,0]、右下角 [1000,1000]；
- 只框插图本身，不要把正文段落、页眉页脚框进去；
- 只框有实质内容的插图（方框图、结构图、曲线图、波形图、示意图、电路图）；
  封面装饰、页眉图标、出版社 logo、纯文字表格一律不框；
- no 写教材里印刷的图号（如「图 2-40」「图3.5(a)」）；看不清图号就写「图 第N页」；
- 本页没有插图时 figures 给空数组 [];

只输出 JSON。"""

CN_NUM = {"一": 1, "二": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}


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


def load_ai_settings(db_path):
    con = sqlite3.connect(f"file:{db_path}?mode=ro", uri=True)
    try:
        row = con.execute("SELECT value FROM app_settings WHERE key='ai_settings'").fetchone()
    finally:
        con.close()
    data = json.loads(row[0]) if row else {}
    api_base = str(data.get("apiBase") or "https://api.deepseek.com/v1").rstrip("/")
    api_key = str(data.get("apiKey") or "").strip()
    model = str(data.get("model") or "").strip()
    if not api_key:
        raise SystemExit("ai_settings 里没有 apiKey，无法调用识图模型")
    return api_base, api_key, model


def normalize_no(value):
    match = re.search(r"([一二三四五六七八九十\d]+)\s*[-.．—–]\s*(\d+)", str(value or ""))
    if not match:
        return ""
    head = CN_NUM.get(match.group(1), match.group(1))
    return f"{head}-{match.group(2)}"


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


def extract_json(text):
    source = str(text or "").strip()
    source = re.sub(r"^```(?:json)?\s*", "", source, flags=re.I)
    source = re.sub(r"\s*```$", "", source)
    first = source.find("{")
    last = source.rfind("}")
    if first < 0 or last <= first:
        raise ValueError("响应里没有 JSON 对象")
    try:
        return json.loads(source[first:last + 1])
    except json.JSONDecodeError:
        # max_tokens 截断时整段 JSON 不合法：只抢救 markdown 字段，图号部分放弃
        field = re.search(r'"markdown"\s*:\s*"((?:[^"\\]|\\.)*)', source, re.S)
        if not field:
            raise
        return {"markdown": json.loads(f'"{field.group(1)}"'), "figures": [], "_truncated": True}


def call_vision(api_base, api_key, model, image_b64, prompt=PROMPT, max_tokens=8192, retries=5, timeout=240):
    url = f"{api_base}/chat/completions"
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
        # deepseek-flash 是推理模型：不关思考时预算会被 reasoning_content 吃光，
        # message.content 返回空，表现为“模型返回空内容”。应用主进程同样这么做。
        "thinking": {"type": "disabled"},
    }
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    last_error = None
    for attempt in range(1, retries + 1):
        try:
            response = requests.post(url, headers=headers, json=payload, timeout=timeout)
            if response.status_code >= 400:
                raise RuntimeError(f"HTTP {response.status_code}: {response.text[:300]}")
            body = response.json()
            message = (body.get("choices") or [{}])[0].get("message") or {}
            content = message.get("content")
            if isinstance(content, list):
                content = "".join(str(part.get("text") or "") for part in content if isinstance(part, dict))
            if not str(content or "").strip():
                # 兼容网关未识别 thinking 参数时，答案可能落在 reasoning 字段里
                content = message.get("reasoning_content") or message.get("reasoning") or ""
            if not str(content or "").strip():
                finish = (body.get("choices") or [{}])[0].get("finish_reason") or ""
                raise RuntimeError(f"模型返回空内容（finish={finish}）")
            return str(content)
        except Exception as error:  # noqa: BLE001
            last_error = error
            if attempt < retries:
                time.sleep(4 * attempt)
    raise RuntimeError(str(last_error))


def crop_figure(image, bbox):
    pad = 15
    x1, y1, x2, y2 = [float(value) for value in bbox[:4]]
    left = max(0, int((x1 - pad) / 1000 * image.width))
    top = max(0, int((y1 - pad) / 1000 * image.height))
    right = min(image.width, int((x2 + pad) / 1000 * image.width + 0.999))
    bottom = min(image.height, int((y2 + pad) / 1000 * image.height + 0.999))
    if right - left < 20 or bottom - top < 20:
        return None
    return image.crop((left, top, right, bottom))


def figure_id(page_no, no, caption, bbox):
    digest = hashlib.md5(
        f"{no}|{caption}|{json.dumps(bbox, ensure_ascii=False)}".encode("utf-8")
    ).hexdigest()[:10]
    return f"p{page_no:04d}_{digest}"


def write_jpeg(image, target, quality=90):
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp = target.with_suffix(target.suffix + f".{os.getpid()}.tmp")
    image.save(tmp, "JPEG", quality=quality, optimize=True)
    os.replace(tmp, target)
    return target.stat().st_size


def process_page(args, doc_path, page_no, index, dry_dir=None):
    doc = fitz.open(doc_path)
    try:
        image = render_page(doc, page_no)
    finally:
        doc.close()
    started = time.time()
    figures_only = bool(getattr(args, "figures_only", False))
    prompt = FIGURES_ONLY_PROMPT if figures_only else PROMPT
    raw = call_vision(
        args.api_base, args.api_key, args.model, image_base64(image),
        prompt=prompt,
        max_tokens=1200 if figures_only else 8192,
    )
    truncated = False
    try:
        parsed = extract_json(raw)
        figures = parsed.get("figures") if isinstance(parsed.get("figures"), list) else []
        if figures_only:
            markdown = ""
            degraded = False
        else:
            markdown = str(parsed.get("markdown") or "").strip()
            degraded = bool(parsed.get("_truncated"))
            truncated = degraded
    except Exception:
        markdown = "" if figures_only else raw.strip()
        figures = []
        degraded = True
    # 只有「正文可信」才允许回写页文件：JSON 截断但 markdown 已抢救、或模型直接给正文
    # 都算可信；整段未闭合 JSON 原样写进去会污染教材全文与检索。
    json_like = raw.lstrip().startswith("{") or '"markdown"' in raw[:200]
    salvaged = truncated or not json_like
    ghost = markdown.count("睏")
    text_safe = (
        not figures_only
        and bool(markdown) and len(markdown) >= 150 and ghost == 0
        and (not degraded or salvaged)
    )
    results = []
    for entry in figures[:8]:
        no = normalize_no(entry.get("no") or "")
        bbox = entry.get("bbox")
        if not no or not isinstance(bbox, list) or len(bbox) < 4:
            continue
        bbox = [int(round(float(value))) for value in bbox[:4]]
        caption = str(entry.get("caption") or "").strip()[:120]
        cropped = crop_figure(image, bbox)
        if cropped is None:
            continue
        results.append({"no": no, "caption": caption, "bbox": bbox, "image": cropped})
    return {
        "page": page_no,
        "markdown": markdown,
        "figures": results,
        "degraded": degraded,
        "truncated": truncated,
        "textSafe": text_safe,
        "seconds": round(time.time() - started, 1),
        "ghost": ghost,
        "chars": len(markdown),
        "rawHead": raw.strip()[:80].replace("\n", " "),
    }


def merge_full_text(full_path, page_map):
    """只替换指定页在教材全文里的片段，其它页逐字保留。"""
    if not full_path.exists() or not page_map:
        return 0
    text = full_path.read_text(encoding="utf-8")
    changed = 0
    for page_no, markdown in page_map.items():
        pattern = re.compile(
            r"(<!--\s*第\s*%d\s*页\s*(?:·[^>]*)?-->\s*)(.*?)(?=<!--\s*第\s*\d+\s*页|$)" % page_no,
            re.S,
        )
        replacement = (
            f"<!-- 第 {page_no} 页 -->\n\n<!-- 第 {page_no} 页 · AI 识图 -->\n\n"
            f"{markdown.strip()}\n\n"
        )
        text, count = pattern.subn(lambda _m: replacement, text, count=1)
        changed += count
    if changed:
        tmp = full_path.with_suffix(full_path.suffix + f".{os.getpid()}.tmp")
        tmp.write_text(text, encoding="utf-8")
        os.replace(tmp, full_path)
    return changed


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--subject-id", required=True)
    parser.add_argument("--pdf", required=True)
    parser.add_argument("--data-root", default="D:/StudyStudio/data")
    parser.add_argument("--db", default="D:/StudyStudio/data/openexam.db")
    parser.add_argument("--pages", required=True, help="如 215-268 或 217,220")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument("--write-text", action="store_true")
    parser.add_argument("--figures-only", action="store_true")
    parser.add_argument("--concurrency", type=int, default=2)
    parser.add_argument("--retries", type=int, default=5)
    args = parser.parse_args()
    args.api_base, args.api_key, args.model = load_ai_settings(args.db)

    book_dir = Path(args.data_root) / "subjects" / args.subject_id / "教材"
    index_path = book_dir / "插图.json"
    full_path = book_dir / "教材全文.md"
    asset_dir = Path(args.data_root) / "question-assets" / "textbook" / args.subject_id
    if not book_dir.exists():
        raise SystemExit(f"教材目录不存在：{book_dir}")

    index = json.loads(index_path.read_text(encoding="utf-8")) if index_path.exists() else {
        "version": 1, "fileName": "textbook.pdf", "figures": [], "pageImages": [],
    }
    pages = parse_pages(args.pages)
    dry_dir = Path("tmp-figure-dryrun") / args.subject_id if args.dry_run else None
    if dry_dir:
        dry_dir.mkdir(parents=True, exist_ok=True)

    print(json.dumps({
        "subjectId": args.subject_id,
        "model": args.model,
        "pages": len(pages),
        "dryRun": args.dry_run,
        "writeText": args.write_text,
    }, ensure_ascii=False), flush=True)

    results = []
    with ThreadPoolExecutor(max_workers=max(1, args.concurrency)) as pool:
        futures = {
            pool.submit(process_page, args, args.pdf, page_no, index, dry_dir): page_no
            for page_no in pages
        }
        for future in as_completed(futures):
            page_no = futures[future]
            try:
                result = future.result()
            except Exception as error:  # noqa: BLE001
                result = {"page": page_no, "error": str(error), "figures": [], "markdown": ""}
            results.append(result)
            print(json.dumps({
                "page": page_no,
                "ok": not result.get("error"),
                "chars": result.get("chars", 0),
                "figures": [item["no"] for item in result.get("figures", [])],
                "degraded": result.get("degraded"),
                "ghost": result.get("ghost"),
                "seconds": result.get("seconds"),
                "error": result.get("error"),
            }, ensure_ascii=False), flush=True)

    results.sort(key=lambda item: item["page"])
    figure_count = sum(len(item.get("figures", [])) for item in results)
    page_map = {}
    if not args.dry_run:
        assets_ok = True
        for item in results:
            page_no = item["page"]
            if item.get("error"):
                continue
            # 降级（模型没给 JSON / JSON 截断）不代表本页没有图：
            # 保留上一次已裁好的图，不能被空数组覆盖掉。
            # 只补图模式识别为空时同样保留旧图，避免把先前已裁好的错误清掉。
            keep_existing = bool(getattr(args, "figures_only", False)) and not item.get("figures")
            if not item.get("degraded") and not keep_existing:
                old = [figure for figure in index.get("figures", []) if int(figure.get("page") or 0) == page_no]
                for figure in old:
                    try:
                        (asset_dir / f"{figure['id']}.jpg").unlink()
                    except FileNotFoundError:
                        pass
                index["figures"] = [
                    figure for figure in index.get("figures", []) if int(figure.get("page") or 0) != page_no
                ]
                for figure in item.get("figures", []):
                    figure_id_value = figure_id(page_no, figure["no"], figure["caption"], figure["bbox"])
                    size = write_jpeg(figure["image"], asset_dir / f"{figure_id_value}.jpg")
                    index["figures"].append({
                        "id": figure_id_value,
                        "no": figure["no"],
                        "page": page_no,
                        "caption": figure["caption"],
                        "bbox": figure["bbox"],
                        "url": f"openexam-asset://question-assets/textbook/{args.subject_id}/{figure_id_value}.jpg",
                        "size": size,
                    })
            if args.write_text and item.get("markdown") and item.get("textSafe"):
                page_map[page_no] = item["markdown"]
        index["figures"].sort(key=lambda figure: (int(figure.get("page") or 0), str(figure.get("no") or "")))
        tmp = index_path.with_suffix(index_path.suffix + f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(index, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, index_path)
        if page_map:
            page_dir = book_dir
            for page_no, markdown in page_map.items():
                target = page_dir / f"页-{page_no:04d}.md"
                target.write_text(
                    f"<!-- 第 {page_no} 页 · AI 识图 -->\n\n{markdown.strip()}\n",
                    encoding="utf-8",
                )
            merge_full_text(full_path, page_map)
        print(json.dumps({
            "savedFigures": figure_count,
            "writtenPages": len(page_map),
            "indexFigures": len(index.get("figures", [])),
            "assetsOk": assets_ok,
        }, ensure_ascii=False, indent=2))

    if dry_dir:
        for item in results:
            if item.get("error"):
                continue
            page_no = item["page"]
            (dry_dir / f"page-{page_no:04d}.json").write_text(
                json.dumps({
                    "page": page_no,
                    "markdown": item.get("markdown"),
                    "figures": [
                        {"no": figure["no"], "caption": figure["caption"], "bbox": figure["bbox"]}
                        for figure in item.get("figures", [])
                    ],
                    "degraded": item.get("degraded"),
                }, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            for index_value, figure in enumerate(item.get("figures", []), start=1):
                write_jpeg(figure["image"], dry_dir / f"page-{page_no:04d}-{index_value}.jpg")
        print(json.dumps({"dryDir": str(dry_dir), "figureCount": figure_count}, ensure_ascii=False, indent=2))

    failed = [item for item in results if item.get("error")]
    print(json.dumps({
        "pages": len(results),
        "failed": len(failed),
        "failedPages": [item["page"] for item in failed],
    }, ensure_ascii=False))


if __name__ == "__main__":
    sys.exit(main())
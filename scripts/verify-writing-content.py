# -*- coding: utf-8 -*-
"""用三份四六级写作押题文档，校验写作模块内置内容（writingContent.js）的溯源覆盖率。

- 抽出 writingContent.js 里每句 advanced/standard/basic 文本；
- 与三份文档原文做归一化后包含比对；
- 含【替换位】的骨架句单独计为 skeleton（预期不逐字命中）；
- 输出每模板 / 每文档的命中统计与未命中清单。
"""
import json
import re
import sys
import unicodedata
from pathlib import Path

ROOT = Path(r"C:\Users\Li_13\Desktop\临时\StudyStudio")
DE = ROOT / ".codeartsdoer" / "document_explorer"
CONTENT_FILES = [
    ROOT / "src" / "renderer" / "pages" / "english" / "writingContent.js",
    ROOT / "src" / "renderer" / "pages" / "english" / "writingContentExtra.js",
]

DOCS = {
    "实践(二元题).docx": DE / "2026四六级写作押题1—实践" / "manifest.json",
    "社会变迁+科技应用.pdf": DE / "pdf_social_tech.txt",
    "soft_skill.docx": DE / "soft skill的重要性" / "manifest.json",
}


def norm(text):
    text = unicodedata.normalize("NFKC", str(text or "")).lower()
    text = re.sub(r"[^a-z0-9\u4e00-\u9fff]+", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def load_doc(path):
    if not path.exists():
        return None
    if path.suffix == ".json":
        data = json.loads(path.read_text(encoding="utf-8"))
        return data.get("text", "")
    return path.read_text(encoding="utf-8")


def extract_sentences():
    src = "\n".join(path.read_text(encoding="utf-8") for path in CONTENT_FILES)
    items = []
    template = None
    sentence_id = None
    for line in src.splitlines():
        m_tpl = re.search(r'id:\s*"(social_change|importance|dual|tech_app)"', line)
        if m_tpl:
            template = m_tpl.group(1)
        m_sid = re.search(r'id:\s*"((?:sc|im|du|ta)_\d+_\d+)"', line)
        if m_sid:
            sentence_id = m_sid.group(1)
        m_txt = re.search(r'(advanced|standard|basic):\s*"((?:[^"\\]|\\.)*)"', line)
        if m_txt and template and sentence_id:
            text = m_txt.group(2).replace('\\"', '"').replace("\\\\", "\\")
            items.append({
                "template": template,
                "sentenceId": sentence_id,
                "level": m_txt.group(1),
                "text": text,
            })
    return items


def main():
    docs_norm = {}
    for name, path in DOCS.items():
        raw = load_doc(path)
        docs_norm[name] = norm(raw) if raw is not None else None

    items = extract_sentences()
    if not items:
        print("未从 writingContent.js 提取到句子", file=sys.stderr)
        return 1

    # 统计
    per_tpl = {}
    rows = []
    for item in items:
        text = item["text"]
        is_skeleton = "【" in text
        found = None
        if not is_skeleton:
            needle = norm(text)
            for dname, dtext in docs_norm.items():
                if dtext and needle and needle in dtext:
                    found = dname
                    break
        if is_skeleton:
            status = "skeleton"
        elif found:
            status = "verbatim"
        else:
            status = "miss"
        rows.append({**item, "status": status, "doc": found})
        key = (item["template"], item["level"])
        per_tpl.setdefault(key, {"verbatim": 0, "skeleton": 0, "miss": 0})
        per_tpl[key][status] += 1

    print("=" * 78)
    print("文档加载情况：")
    for name, dtext in docs_norm.items():
        print(f"  - {name}: {'缺失' if dtext is None else str(len(dtext)) + ' 字符'}")
    print("=" * 78)
    print("提取到句子级文本数：", len(items))
    print()

    print("按 模板/档位 统计：")
    for (tpl, level), stat in sorted(per_tpl.items()):
        total = sum(stat.values())
        print(f"  {tpl:12s} {level:9s} 共{total:2d}  verbatim={stat['verbatim']:2d}  skeleton={stat['skeleton']:2d}  miss={stat['miss']:2d}")
    print()

    miss = [r for r in rows if r["status"] == "miss"]
    print(f"未命中(可能改写)清单：{len(miss)} 条")
    for r in miss:
        print(f"  [{r['template']}/{r['sentenceId']}/{r['level']}] {r['text'][:90]}")
    print()

    verbatim = [r for r in rows if r["status"] == "verbatim"]
    print(f"逐字命中(与文档原文一致)：{len(verbatim)} 条")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
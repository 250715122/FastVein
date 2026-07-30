"""轻量 LLM 层(阶段四)。

严格遵守设计原则:
- 总览/功能入口:只喂骨架(签名、docstring、聚合边),不读实现体;
- 细致解读:仅在用户手动圈选(代码区间或图节点)后调用,结果缓存。
"""

from __future__ import annotations

import json
import os
from typing import Any

from .runtime import app_dir

_ENV_FILE = app_dir() / ".env"


def _load_env() -> None:
    if not _ENV_FILE.exists():
        return
    for line in _ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        os.environ.setdefault(k.strip(), v.strip())


def _client():
    _load_env()
    key = os.environ.get("OPENAI_API_KEY", "")
    if not key:
        raise RuntimeError("未配置 OPENAI_API_KEY(analyzer/.env)")
    from openai import OpenAI

    base_url = os.environ.get("OPENAI_BASE_URL") or None
    return OpenAI(api_key=key, base_url=base_url)


def _model() -> str:
    return os.environ.get("OPENAI_MODEL", "gpt-4o-mini")


# ---------- 骨架提取(总览用,不含实现体) ----------


def build_skeleton(analysis: dict, max_chars: int = 24000) -> str:
    lines: list[str] = []
    proj = analysis["project"]
    lines.append(
        f"项目: {proj['name']}  语言: {proj['language']}  "
        f"规模: {proj['stats']['files']} 文件 / {proj['stats']['nodes']} 节点 / "
        f"{proj['stats']['edges']} 条边"
    )
    lines.append("")
    lines.append("== 结构骨架(签名与注释,无实现体) ==")

    def first_line(s: str | None) -> str:
        return (s or "").strip().splitlines()[0][:120] if s else ""

    def walk(node: dict, depth: int) -> None:
        kind = node["kind"]
        indent = "  " * depth
        if kind == "package":
            lines.append(f"{indent}[包] {node['path']}/")
        elif kind == "module":
            doc = first_line(node.get("docstring"))
            lines.append(f"{indent}[文件] {node['name']}" + (f"  # {doc}" if doc else ""))
        elif kind == "class":
            doc = first_line(node.get("docstring"))
            lines.append(f"{indent}[类] {node['name']}" + (f"  # {doc}" if doc else ""))
        elif kind == "function":
            sig = node.get("signature") or node["name"] + "(...)"
            lines.append(f"{indent}{sig}")
        for c in node.get("children", []):
            walk(c, depth + 1)

    for c in analysis["tree"].get("children", []):
        walk(c, 0)

    # 顶层聚合依赖(帮助 LLM 看清模块流向)
    lines.append("")
    lines.append("== 文件间调用/导入聚合(前 120 条,按次数降序) ==")
    agg: dict[tuple[str, str, str], int] = {}
    for e in analysis["edges"]:
        s = e["source"].split("::")[0]
        t = e["target"].split("::")[0]
        if s != t:
            k = (s, t, e["type"])
            agg[k] = agg.get(k, 0) + e["weight"]
    for (s, t, ty), w in sorted(agg.items(), key=lambda x: -x[1])[:120]:
        lines.append(f"{s} --{ty}({w})--> {t}")

    text = "\n".join(lines)
    if len(text) > max_chars:
        text = text[:max_chars] + "\n...(骨架过长已截断)"
    return text


# ---------- 总览 + 功能入口 ----------

_OVERVIEW_SYSTEM = """你是资深软件架构师。用户给你一个代码库的"结构骨架"(只有目录/文件/类/方法签名、注释和文件间依赖聚合,没有实现代码)。
你的任务:
1. 写一份总体架构讲解(Markdown,中文):项目是做什么的、分哪几大块、数据/控制大致怎么流动。基于骨架事实,不要臆测实现细节。
2. 找出主要"功能入口":用户或外部系统触发某个功能时,代码从哪个节点开始执行(main、HTTP 路由、CLI 命令、对外核心 API 等)。
必须返回 JSON 对象:
{"overview_md": "markdown文本", "entries": [{"feature": "功能名(中文)", "node": "骨架中真实存在的节点id", "reason": "为什么它是入口(一句话)"}]}
node 必须严格使用骨架中出现的 文件路径 或 文件路径::限定名 形式。entries 给 5~12 个,按重要性排序。"""


def generate_overview(analysis: dict) -> dict[str, Any]:
    skeleton = build_skeleton(analysis)
    # 给 LLM 节点 id 对照:文件 + 类/函数 id 样例
    id_hint = "\n".join(
        f"{path}::{e['node'].split('::')[1]}" if "::" in e["node"] else e["node"]
        for path, entries in list(analysis["position_index"].items())[:40]
        for e in entries[:3]
    )
    client = _client()
    resp = client.chat.completions.create(
        model=_model(),
        response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": _OVERVIEW_SYSTEM},
            {"role": "user", "content": f"{skeleton}\n\n== 节点 id 格式示例 ==\n{id_hint}"},
        ],
        temperature=0.2,
    )
    data = json.loads(resp.choices[0].message.content or "{}")
    # 只保留骨架中真实存在的节点
    valid_ids = set()
    for path, entries in analysis["position_index"].items():
        valid_ids.add(path)
        valid_ids.update(e["node"] for e in entries)
    entries = [
        e for e in data.get("entries", []) if isinstance(e, dict) and e.get("node") in valid_ids
    ]
    return {"overview_md": data.get("overview_md", ""), "entries": entries}


# ---------- 模块业务概念标注(一次 LLM 批量命名) ----------

_ANNOTATE_SYSTEM = """你是资深软件架构师。用户给你一个代码库前两层模块(包/文件)的骨架清单。
为每个模块用一句中文短语(不超过 20 字)概括它承担的业务概念/职责,例如"用户鉴权与会话管理"、"订单状态机"。
基于名称、注释、子节点等事实概括,不确定时给保守描述(如"XX 相关工具"),不要臆测。
必须返回 JSON 对象:{"annotations": {"<模块id>": "一句话概念", ...}},id 必须严格使用清单中给出的 id。"""


def _module_skeleton(analysis: dict) -> tuple[str, list[str]]:
    """取树前两层的包/文件节点,拼成骨架清单;返回 (文本, 节点id列表)。"""

    def first_line(s: str | None) -> str:
        return (s or "").strip().splitlines()[0][:80] if s else ""

    lines: list[str] = []
    ids: list[str] = []

    def describe(node: dict) -> None:
        ids.append(node["id"])
        kids = [c["name"] for c in node.get("children", [])][:15]
        doc = first_line(node.get("docstring"))
        kind = "包" if node["kind"] == "package" else "文件"
        lines.append(f"- id={node['id']} [{kind}] {node['name']}" + (f"  # {doc}" if doc else ""))
        if kids:
            lines.append(f"  子节点: {', '.join(kids)}")

    for top in analysis["tree"].get("children", []):
        if top["kind"] not in ("package", "module"):
            continue
        describe(top)
        if top["kind"] == "package":
            for sub in top.get("children", []):
                if sub["kind"] in ("package", "module") and len(ids) < 200:
                    describe(sub)
        if len(ids) >= 200:
            break
    return "\n".join(lines), ids


def annotate_modules(analysis: dict) -> dict[str, str]:
    """一次 LLM 调用为前两层模块批量生成业务概念标注。"""
    skeleton, ids = _module_skeleton(analysis)
    if not ids:
        return {}
    client = _client()
    resp = client.chat.completions.create(
        model=_model(),
        response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": _ANNOTATE_SYSTEM},
            {"role": "user", "content": f"项目: {analysis['project']['name']}\n\n{skeleton}"},
        ],
        temperature=0.2,
    )
    data = json.loads(resp.choices[0].message.content or "{}")
    raw = data.get("annotations") or {}
    valid = set(ids)
    return {k: str(v).strip()[:60] for k, v in raw.items() if k in valid and str(v).strip()}


# ---------- 按需解读(用户手动触发) ----------

_EXPLAIN_SYSTEM = """你是资深工程师,正在帮同事读代码。用户手动圈选了一小段代码(或一个节点),请用中文 Markdown 解读:
1. 这段代码做什么(一句话);
2. 关键逻辑逐步拆解(对着代码讲,引用行内标识符);
3. 与外部的交互(调用了谁、被谁调用、副作用);
4. 值得注意的点(边界条件、坑、设计意图)。
简洁务实,不要复述显而易见的语法。"""


def explain_code(header: str, code: str) -> str:
    client = _client()
    resp = client.chat.completions.create(
        model=_model(),
        messages=[
            {"role": "system", "content": _EXPLAIN_SYSTEM},
            {"role": "user", "content": f"{header}\n\n```\n{code}\n```"},
        ],
        temperature=0.2,
    )
    return resp.choices[0].message.content or ""

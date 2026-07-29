"""代码体检:基于已有图数据计算 疑似死代码 / 模块循环依赖 / 超大节点。

全部为纯图计算,不重新解析源码。
"""

from __future__ import annotations

import re
from typing import Any

_NOISE_RE = re.compile(
    r"(^|/)(test|tests|testing|docs?|examples?|sample|samples|benchmark|benchmarks|__tests__)(/|$)",
    re.IGNORECASE,
)

# 这些名字即使无入边也不算死代码(框架回调/协议方法/入口)
_KEEP_NAMES = {
    "main",
    "__init__",
    "__new__",
    "__enter__",
    "__exit__",
    "__call__",
    "__str__",
    "__repr__",
    "setUp",
    "tearDown",
    "run",
}


def _walk_nodes(tree: dict) -> list[dict]:
    out: list[dict] = []

    def walk(n: dict) -> None:
        out.append(n)
        for c in n.get("children", []):
            walk(c)

    walk(tree)
    return out


def _file_of(node_id: str) -> str:
    return node_id.split("::", 1)[0]


def _find_sccs(graph: dict[str, set[str]]) -> list[list[str]]:
    """Tarjan 强连通分量(迭代版,避免大项目递归爆栈)。"""
    index_counter = [0]
    index: dict[str, int] = {}
    lowlink: dict[str, int] = {}
    on_stack: set[str] = set()
    stack: list[str] = []
    result: list[list[str]] = []

    for start in graph:
        if start in index:
            continue
        work: list[tuple[str, int]] = [(start, 0)]
        while work:
            v, pi = work[-1]
            if pi == 0:
                index[v] = lowlink[v] = index_counter[0]
                index_counter[0] += 1
                stack.append(v)
                on_stack.add(v)
            advanced = False
            neighbors = sorted(graph.get(v, ()))
            for i in range(pi, len(neighbors)):
                w = neighbors[i]
                if w not in index:
                    work[-1] = (v, i + 1)
                    work.append((w, 0))
                    advanced = True
                    break
                if w in on_stack:
                    lowlink[v] = min(lowlink[v], index[w])
            if advanced:
                continue
            work.pop()
            if work:
                parent = work[-1][0]
                lowlink[parent] = min(lowlink[parent], lowlink[v])
            if lowlink[v] == index[v]:
                scc = []
                while True:
                    w = stack.pop()
                    on_stack.discard(w)
                    scc.append(w)
                    if w == v:
                        break
                if len(scc) > 1:
                    result.append(sorted(scc))
    return result


def build_health_report(data: dict) -> dict[str, Any]:
    nodes = _walk_nodes(data["tree"])
    edges = data.get("edges", [])
    entry_nodes = {e["node"] for e in data.get("entrypoints", [])}
    ai_entry_nodes = {e["node"] for e in (data.get("ai") or {}).get("entries", [])}

    # ---- 疑似死代码:没有任何入 call 边的函数 ----
    call_targets = {e["target"] for e in edges if e["type"] == "call"}
    dead: list[dict] = []
    for n in nodes:
        if n["kind"] != "function":
            continue
        nid = n["id"]
        if nid in call_targets or nid in entry_nodes or nid in ai_entry_nodes:
            continue
        name = n["name"]
        if name in _KEEP_NAMES or name.startswith("__") or name.startswith("test"):
            continue
        path = n.get("path", nid)
        if _NOISE_RE.search(path):
            continue
        dead.append(
            {
                "node": nid,
                "name": name,
                "path": path,
                "start_line": n.get("start_line"),
                "lines": (n.get("end_line") or 0) - (n.get("start_line") or 0) + 1,
            }
        )
    dead.sort(key=lambda x: -x["lines"])

    # ---- 模块级循环依赖(import + call 边聚合到文件) ----
    module_graph: dict[str, set[str]] = {}
    for e in edges:
        if e["type"] not in ("import", "call"):
            continue
        s, t = _file_of(e["source"]), _file_of(e["target"])
        if s == t:
            continue
        module_graph.setdefault(s, set()).add(t)
        module_graph.setdefault(t, set())
    cycles = _find_sccs(module_graph)
    cycles.sort(key=len)

    # ---- 超大节点 TOP20(类与函数按行数) ----
    sized = [
        {
            "node": n["id"],
            "name": n["name"],
            "kind": n["kind"],
            "path": n.get("path", ""),
            "start_line": n.get("start_line"),
            "lines": (n.get("end_line") or 0) - (n.get("start_line") or 0) + 1,
        }
        for n in nodes
        if n["kind"] in ("class", "function")
        and n.get("start_line") is not None
        and n.get("end_line") is not None
    ]
    sized.sort(key=lambda x: -x["lines"])

    return {
        "dead_functions": dead[:100],
        "dead_count": len(dead),
        "cycles": [{"modules": c, "size": len(c)} for c in cycles[:20]],
        "cycle_count": len(cycles),
        "oversized": sized[:20],
    }

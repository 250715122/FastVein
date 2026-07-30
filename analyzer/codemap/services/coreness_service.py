"""核心度计算:回答"这个项目里什么是核心"。

对已有图数据做纯派生计算,合成每个节点 0-1 的核心度分数:
  - PageRank(call+import 边):被大量依赖的节点是骨架;
  - fan-in(去重入边数):直接被依赖的广度;
  - 入口可达性(从 entrypoints 沿 call 边 BFS,跳数衰减):主线业务路径;
  - Git 热点(可选,项目根有 .git 时):改得勤的文件业务更活跃。

叶子(函数/类)算完后沿树向上聚合(父 = max(自身, 子女)),
让包/文件层也能按核心度排序与过滤。
结果缓存到项目目录 coreness.json,analyzed_at 变化时自动重算。
"""

from __future__ import annotations

import json
import subprocess
from collections import defaultdict, deque
from pathlib import Path
from typing import Any

from .. import store

# 各信号的合成权重(无 git 时按比例归一化剩余三项)
_W_PAGERANK = 0.35
_W_FANIN = 0.20
_W_REACH = 0.30
_W_HOT = 0.15

_REACH_DECAY = 0.8
_PR_ITERATIONS = 30
_PR_DAMPING = 0.85
_GIT_MAX_COMMITS = 1000
_GIT_TIMEOUT = 15


def _walk_nodes(tree: dict) -> list[dict]:
    out: list[dict] = []

    def walk(n: dict) -> None:
        out.append(n)
        for c in n.get("children", []):
            walk(c)

    walk(tree)
    return out


def _pagerank(edges: list[dict]) -> dict[str, float]:
    """标准 PageRank:rank 流向被调用/被导入方,高分 = 被大量依赖。"""
    out_neighbors: dict[str, list[str]] = defaultdict(list)
    node_set: set[str] = set()
    for e in edges:
        if e["type"] not in ("call", "import"):
            continue
        s, t = e["source"], e["target"]
        if s == t:
            continue
        out_neighbors[s].append(t)
        node_set.add(s)
        node_set.add(t)
    n = len(node_set)
    if n == 0:
        return {}
    rank = dict.fromkeys(node_set, 1.0 / n)
    base = (1.0 - _PR_DAMPING) / n
    for _ in range(_PR_ITERATIONS):
        nxt = dict.fromkeys(node_set, base)
        dangling = 0.0
        for v in node_set:
            outs = out_neighbors.get(v)
            if not outs:
                dangling += rank[v]
                continue
            share = _PR_DAMPING * rank[v] / len(outs)
            for w in outs:
                nxt[w] += share
        if dangling > 0:
            spread = _PR_DAMPING * dangling / n
            for v in node_set:
                nxt[v] += spread
        rank = nxt
    return rank


def _fan_in(edges: list[dict]) -> dict[str, int]:
    sources: dict[str, set[str]] = defaultdict(set)
    for e in edges:
        if e["type"] in ("call", "import") and e["source"] != e["target"]:
            sources[e["target"]].add(e["source"])
    return {k: len(v) for k, v in sources.items()}


def _entry_reach(edges: list[dict], entry_ids: set[str]) -> dict[str, float]:
    """从入口沿 call 边正向 BFS,score = decay^depth(取各入口最大值)。"""
    if not entry_ids:
        return {}
    adj: dict[str, list[str]] = defaultdict(list)
    for e in edges:
        if e["type"] == "call":
            adj[e["source"]].append(e["target"])
    score: dict[str, float] = {}
    dq: deque[tuple[str, int]] = deque((eid, 0) for eid in entry_ids)
    seen: set[str] = set(entry_ids)
    while dq:
        nid, d = dq.popleft()
        score[nid] = max(score.get(nid, 0.0), _REACH_DECAY**d)
        for nxt in adj.get(nid, ()):
            if nxt not in seen:
                seen.add(nxt)
                dq.append((nxt, d + 1))
    return score


def _git_file_commits(root: Path) -> dict[str, int]:
    """每个文件的提交次数(近 _GIT_MAX_COMMITS 个提交内)。仓库不可用时返回空。"""
    if not (root / ".git").exists():
        return {}
    try:
        proc = subprocess.run(
            ["git", "-C", str(root), "log", f"-{_GIT_MAX_COMMITS}", "--numstat", "--format="],
            capture_output=True,
            timeout=_GIT_TIMEOUT,
            encoding="utf-8",
            errors="replace",
        )
    except (OSError, subprocess.TimeoutExpired):
        return {}
    if proc.returncode != 0:
        return {}
    counts: dict[str, int] = defaultdict(int)
    for line in proc.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) == 3 and parts[2]:
            counts[parts[2]] += 1
    return dict(counts)


def _rank_normalize(values: dict[str, float]) -> dict[str, float]:
    """按百分位归一化到 0-1,对长尾分布(PageRank/fan-in)鲁棒。"""
    if not values:
        return {}
    ordered = sorted(values.items(), key=lambda kv: kv[1])
    n = len(ordered)
    if n == 1:
        return {ordered[0][0]: 1.0}
    out: dict[str, float] = {}
    prev_val: float | None = None
    prev_rank = 0.0
    for i, (k, v) in enumerate(ordered):
        r = i / (n - 1)
        if prev_val is not None and v == prev_val:
            r = prev_rank  # 同值同百分位
        out[k] = r
        prev_val, prev_rank = v, r
    return out


def compute_coreness(data: dict) -> dict[str, Any]:
    nodes = _walk_nodes(data["tree"])
    edges = data.get("edges", [])
    entry_ids = {e["node"] for e in data.get("entrypoints", [])}

    pr = _rank_normalize(_pagerank(edges))
    fi = _rank_normalize({k: float(v) for k, v in _fan_in(edges).items()})
    reach = _entry_reach(edges, entry_ids)  # 已在 0-1 区间,不做百分位

    # Git 热点:文件提交数 -> 该文件下所有节点共享热度
    root = Path(data["project"]["root"])
    file_commits = _git_file_commits(root)
    hot_by_file = _rank_normalize({k: float(v) for k, v in file_commits.items()})

    has_git = bool(file_commits)
    w_pr, w_fi, w_reach, w_hot = _W_PAGERANK, _W_FANIN, _W_REACH, _W_HOT
    if not has_git:
        total = _W_PAGERANK + _W_FANIN + _W_REACH
        w_pr, w_fi, w_reach, w_hot = (
            _W_PAGERANK / total,
            _W_FANIN / total,
            _W_REACH / total,
            0.0,
        )

    scores: dict[str, float] = {}
    components: dict[str, list[float]] = {}
    for n in nodes:
        nid = n["id"]
        if nid == "root":
            continue
        c_pr = pr.get(nid, 0.0)
        c_fi = fi.get(nid, 0.0)
        c_reach = reach.get(nid, 0.0)
        c_hot = hot_by_file.get(n.get("path") or "", 0.0)
        s = w_pr * c_pr + w_fi * c_fi + w_reach * c_reach + w_hot * c_hot
        if s > 0:
            scores[nid] = s
            components[nid] = [round(c_pr, 2), round(c_fi, 2), round(c_reach, 2), round(c_hot, 2)]

    # 沿树向上聚合:父 = max(自身, 子女)。包/文件的核心度由其最核心成员决定
    def aggregate(n: dict) -> float:
        nid = n["id"]
        best = scores.get(nid, 0.0)
        for c in n.get("children", []):
            best = max(best, aggregate(c))
        if nid != "root" and best > 0:
            scores[nid] = best
        return best

    aggregate(data["tree"])

    # 热点文件榜(体检面板用):提交数 x 文件行数
    file_lines: dict[str, int] = defaultdict(int)
    for n in nodes:
        p = n.get("path")
        if p and n.get("end_line"):
            file_lines[p] = max(file_lines[p], n["end_line"])
    hotspots = [
        {
            "path": p,
            "commits": file_commits.get(p, 0),
            "lines": file_lines.get(p, 0),
            "score": round(hot_by_file.get(p, 0.0) * (file_lines.get(p, 0) or 1), 1),
        }
        for p in file_lines
        if file_commits.get(p, 0) > 0
    ]
    hotspots.sort(key=lambda x: (-x["commits"] * max(x["lines"], 1),))

    return {
        "scores": {k: round(v, 4) for k, v in scores.items()},
        "components": components,
        "hotspots": hotspots[:20],
        "git": has_git,
    }


def get_coreness(data: dict) -> dict[str, Any]:
    """带磁盘缓存的核心度获取。analyzed_at 变化(重分析/增量刷新)时重算。"""
    pid = data["project"].get("id")
    stamp = data["project"].get("analyzed_at")
    cache_file = store.project_path(pid).parent / "coreness.json" if pid else None

    if cache_file and cache_file.exists():
        try:
            cached = json.loads(cache_file.read_text(encoding="utf-8"))
            if cached.get("analyzed_at") == stamp:
                return cached["report"]
        except (OSError, json.JSONDecodeError, KeyError):
            pass

    report = compute_coreness(data)
    if cache_file:
        try:
            cache_file.write_text(
                json.dumps({"analyzed_at": stamp, "report": report}, ensure_ascii=False),
                encoding="utf-8",
            )
        except OSError:
            pass
    return report

"""大项目懒加载模式:SQLite 边库 + 服务端子图/聚合/反查/路径查询。

节点数超过 LAZY_THRESHOLD 的项目,/api/analysis 不再下发全量 edges
(树与 position_index 照常下发,前端搜索/结构树/面包屑不受影响),
边改由本模块的查询接口按需提供:

- view_edges:聚合到"焦点节点的孩子层"的边(支持原图展开再下钻一层),
  目录层走物化的 file_edges 表,文件内下钻走叶级边;
- edge_leaves:一条聚合边的叶级明细(点边看明细);
- usages:IDE"查找用法"式反查(入向分组 + 仅导入 + 出向依赖);
- ego:从节点出发沿 call 边的 BFS 子图(调用链视图);
- shortest_path:两点间最短调用路径。

节点 id 即路径(目录/文件)或 "文件::限定名"(类/方法),子树 = id 前缀,
SQLite 上用 (col = id) OR (col 前缀范围) 命中索引。
"""

from __future__ import annotations

import json
import os
import sqlite3
import threading
from pathlib import Path
from typing import Any

from .. import store

LAZY_THRESHOLD = int(os.environ.get("CODEMAP_LAZY_THRESHOLD", "20000"))

_lock = threading.Lock()
_conns: dict[str, sqlite3.Connection] = {}
_parents_cache: dict[str, dict[str, str]] = {}


def is_lazy(data: dict) -> bool:
    return int(data.get("project", {}).get("stats", {}).get("nodes", 0)) >= LAZY_THRESHOLD


def db_path(project_id: str) -> Path:
    return store.PROJECTS_DIR / project_id / "analysis.db"


# ---------- 构建 ----------


def build_db(data: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".db.tmp")
    tmp.unlink(missing_ok=True)
    conn = sqlite3.connect(tmp)
    try:
        cur = conn.cursor()
        cur.executescript(
            """
            CREATE TABLE nodes(id TEXT PRIMARY KEY, parent TEXT, kind TEXT, name TEXT);
            CREATE TABLE edges(
              source TEXT, target TEXT, type TEXT, weight INT,
              via TEXT, confidence TEXT, lines TEXT, ref_lines TEXT, symbols TEXT
            );
            CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT);
            """
        )

        rows: list[tuple[str, str | None, str, str]] = []

        def walk(n: dict, parent: str | None) -> None:
            rows.append((n["id"], parent, n.get("kind", ""), n.get("name", "")))
            for c in n.get("children") or []:
                walk(c, n["id"])

        walk(data["tree"], None)
        cur.executemany("INSERT OR REPLACE INTO nodes VALUES(?,?,?,?)", rows)

        cur.executemany(
            "INSERT INTO edges VALUES(?,?,?,?,?,?,?,?,?)",
            (
                (
                    e["source"],
                    e["target"],
                    e["type"],
                    e.get("weight", 1),
                    e.get("via"),
                    e.get("confidence"),
                    json.dumps(e["lines"]) if e.get("lines") else None,
                    json.dumps(e["ref_lines"]) if e.get("ref_lines") else None,
                    json.dumps(e["symbols"]) if e.get("symbols") else None,
                )
                for e in data.get("edges") or []
            ),
        )
        cur.executescript(
            """
            CREATE INDEX i_nodes_parent ON nodes(parent);
            CREATE INDEX i_edges_source ON edges(source);
            CREATE INDEX i_edges_target ON edges(target);
            -- 物化文件级聚合:目录层的视图边直接扫这张小表
            CREATE TABLE file_edges AS
              SELECT CASE WHEN instr(source, '::') > 0
                          THEN substr(source, 1, instr(source, '::') - 1) ELSE source END AS sfile,
                     CASE WHEN instr(target, '::') > 0
                          THEN substr(target, 1, instr(target, '::') - 1) ELSE target END AS tfile,
                     type, COALESCE(via, '') AS via, COALESCE(confidence, '') AS confidence,
                     SUM(weight) AS weight, COUNT(*) AS cnt
              FROM edges GROUP BY sfile, tfile, type, via, confidence;
            """
        )
        cur.execute(
            "INSERT INTO meta VALUES('stats', ?)",
            (json.dumps(data["project"].get("stats", {})),),
        )
        conn.commit()
    finally:
        conn.close()
    path.unlink(missing_ok=True)
    tmp.rename(path)


def invalidate(project_id: str) -> None:
    with _lock:
        conn = _conns.pop(project_id, None)
        if conn is not None:
            conn.close()
        _parents_cache.pop(project_id, None)


def _connect(project_id: str, data: dict) -> sqlite3.Connection:
    with _lock:
        conn = _conns.get(project_id)
        if conn is not None:
            return conn
        p = db_path(project_id)
        if not p.exists():
            build_db(data, p)
        conn = sqlite3.connect(p, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        _conns[project_id] = conn
        return conn


def _parents(project_id: str, conn: sqlite3.Connection) -> dict[str, str]:
    cached = _parents_cache.get(project_id)
    if cached is not None:
        return cached
    m = {
        r["id"]: r["parent"]
        for r in conn.execute("SELECT id, parent FROM nodes")
        if r["parent"] is not None
    }
    _parents_cache[project_id] = m
    return m


# ---------- 查询原语 ----------

_HI = "\uffff"


def _subtree_cond(col: str, node_id: str) -> tuple[str, list[str]]:
    """col 落在 node_id 子树内的 SQL 条件(自身、目录后代、文件内后代、成员后代)。"""
    conds = [f"{col} = ?"]
    params = [node_id]
    for sep in ("/", "::", "."):
        conds.append(f"({col} >= ? AND {col} < ?)")
        params += [node_id + sep, node_id + sep + _HI]
    return "(" + " OR ".join(conds) + ")", params


def _row_edge(r: sqlite3.Row) -> dict[str, Any]:
    e: dict[str, Any] = {
        "source": r["source"],
        "target": r["target"],
        "type": r["type"],
        "weight": r["weight"],
    }
    if r["via"]:
        e["via"] = r["via"]
    if r["confidence"]:
        e["confidence"] = r["confidence"]
    for fld in ("lines", "ref_lines", "symbols"):
        if r[fld]:
            e[fld] = json.loads(r[fld])
    return e


def _ancestor_under(
    leaf: str, focus: str, parents: dict[str, str], expanded: set[str]
) -> str | None:
    """复刻前端 ancestorUnderFocus + expanded 下钻一层的映射规则。"""

    def under(x: str, top: str) -> str | None:
        cur: str | None = x
        while cur is not None:
            p = parents.get(cur)
            if p == top:
                return cur
            cur = p
        return None

    a = under(leaf, focus)
    if a is None:
        return None
    if a in expanded and leaf != a:
        deeper = under(leaf, a)
        if deeper is not None:
            return deeper
    return a


# ---------- 对外查询 ----------


def view_edges(
    data: dict, project_id: str, focus: str, expanded: list[str]
) -> list[dict[str, Any]]:
    """聚合到焦点孩子层的边;expanded 中的节点再向下展开一层。"""
    conn = _connect(project_id, data)
    parents = _parents(project_id, conn)
    exp = set(expanded)

    focus_kind_row = conn.execute("SELECT kind FROM nodes WHERE id = ?", (focus,)).fetchone()
    focus_kind = focus_kind_row["kind"] if focus_kind_row else "package"

    agg: dict[tuple[str, str, str], dict[str, Any]] = {}

    def add(s: str, t: str, type_: str, weight: int, cnt: int, via: str, conf: str) -> None:
        if s == t:
            return
        key = (s, t, type_)
        cur = agg.get(key)
        if cur is None:
            agg[key] = {
                "source": s,
                "target": t,
                "type": type_,
                "weight": weight,
                "count": cnt,
                "via": via or None,
                "confidence": conf or None,
            }
        else:
            cur["weight"] += weight
            cur["count"] += cnt
            if (via or None) != cur["via"]:
                cur["via"] = None  # 混合来源不标 via
            if conf != "heuristic":
                cur["confidence"] = None

    # 需要叶级精度的容器:焦点本身是文件/类,或展开了文件/类
    fine_roots: list[str] = []
    if focus_kind in ("module", "class", "function"):
        fine_roots.append(focus)
    for x in expanded:
        row = conn.execute("SELECT kind FROM nodes WHERE id = ?", (x,)).fetchone()
        if row and row["kind"] in ("module", "class"):
            fine_roots.append(x)

    if focus not in fine_roots:
        # 目录层:扫物化文件对表(几万行级,Python 侧映射到孩子层)。
        # 涉及展开文件的行跳过,由下面的叶级补充做更细的映射,避免重复计数
        fine_files = set(fine_roots)
        for r in conn.execute("SELECT * FROM file_edges"):
            if r["sfile"] in fine_files or r["tfile"] in fine_files:
                continue
            s = _ancestor_under(r["sfile"], focus, parents, exp)
            t = _ancestor_under(r["tfile"], focus, parents, exp)
            if not s or not t:
                continue
            add(s, t, r["type"], r["weight"], r["cnt"], r["via"], r["confidence"])

    # 叶级补充:与 fine_roots 子树相关的叶边(去重后统一映射)
    seen_rows: dict[int, sqlite3.Row] = {}
    for root_id in fine_roots:
        cond_s, params_s = _subtree_cond("source", root_id)
        cond_t, params_t = _subtree_cond("target", root_id)
        for r in conn.execute(
            f"SELECT rowid, * FROM edges WHERE {cond_s} OR {cond_t}",
            params_s + params_t,
        ):
            seen_rows[r["rowid"]] = r
    for r in seen_rows.values():
        s = _ancestor_under(r["source"], focus, parents, exp)
        t = _ancestor_under(r["target"], focus, parents, exp)
        if not s or not t:
            continue
        add(s, t, r["type"], r["weight"], 1, r["via"] or "", r["confidence"] or "")

    return list(agg.values())


MAX_LEAVES = 200


def edge_leaves(
    data: dict, project_id: str, source: str, target: str, type_: str
) -> list[dict[str, Any]]:
    """一条聚合边(视图级端点)的叶级明细。"""
    conn = _connect(project_id, data)
    cond_s, params_s = _subtree_cond("source", source)
    cond_t, params_t = _subtree_cond("target", target)
    rows = conn.execute(
        f"SELECT * FROM edges WHERE {cond_s} AND {cond_t} AND type = ? LIMIT ?",
        params_s + params_t + [type_, MAX_LEAVES],
    )
    return [_row_edge(r) for r in rows]


BOUNDARY_MAX_PER_DIR = 10


def boundary(data: dict, project_id: str, focus: str) -> dict[str, Any]:
    """焦点子树的外部边界:恰有一端在子树内的边,外部端聚合到其文件级祖先,
    内部端落到焦点孩子层锚点;每方向按权重取前 BOUNDARY_MAX_PER_DIR 个外部文件。"""
    conn = _connect(project_id, data)
    parents = _parents(project_id, conn)
    cond_s, params_s = _subtree_cond("source", focus)
    cond_t, params_t = _subtree_cond("target", focus)

    def in_sub(x: str) -> bool:
        cur: str | None = x
        while cur is not None:
            if cur == focus:
                return True
            cur = parents.get(cur)
        return False

    agg: dict[tuple[str, str, str], dict[str, Any]] = {}
    ext_weight: dict[str, dict[str, int]] = {"in": {}, "out": {}}
    for r in conn.execute(
        f"SELECT * FROM edges WHERE ({cond_s} AND NOT {cond_t}) OR ({cond_t} AND NOT {cond_s})",
        params_s + params_t + params_t + params_s,
    ):
        e = _row_edge(r)
        s_in = in_sub(e["source"])
        ext_end = e["target"] if s_in else e["source"]
        int_end = e["source"] if s_in else e["target"]
        ext_file = ext_end.split("::")[0]
        if int_end == focus:  # 端点是焦点自身(如整模块导入),当前层无锚点
            continue
        anchor = _ancestor_under(int_end, focus, parents, set())
        if anchor is None:
            continue
        direction = "out" if s_in else "in"
        s, t = (anchor, ext_file) if s_in else (ext_file, anchor)
        key = (s, t, e["type"])
        cur = agg.get(key)
        if cur is None:
            agg[key] = {
                "source": s,
                "target": t,
                "type": e["type"],
                "weight": e["weight"],
                "count": 1,
                "via": e.get("via"),
                "confidence": e.get("confidence"),
                "ext": ext_file,
            }
        else:
            cur["weight"] += e["weight"]
            cur["count"] += 1
            if cur["via"] != e.get("via"):
                cur["via"] = None
            if e.get("confidence") != "heuristic":
                cur["confidence"] = None
        ext_weight[direction][ext_file] = ext_weight[direction].get(ext_file, 0) + e["weight"]

    def top(d: dict[str, int]) -> set[str]:
        return {f for f, _ in sorted(d.items(), key=lambda kv: -kv[1])[:BOUNDARY_MAX_PER_DIR]}

    kept = top(ext_weight["in"]) | top(ext_weight["out"])
    all_ext = set(ext_weight["in"]) | set(ext_weight["out"])
    edges = [
        {k: v for k, v in a.items() if k != "ext"} for a in agg.values() if a["ext"] in kept
    ]
    return {"edges": edges, "external": sorted(kept), "hidden": len(all_ext) - len(kept)}


def file_edges(data: dict, project_id: str, path: str) -> list[dict[str, Any]]:
    """某文件(含内部成员)的全部出向边,供代码内跳转定义建行号索引。"""
    conn = _connect(project_id, data)
    cond_s, params_s = _subtree_cond("source", path)
    rows = conn.execute(f"SELECT * FROM edges WHERE {cond_s}", params_s)
    return [_row_edge(r) for r in rows]


def usages(data: dict, project_id: str, node_id: str) -> dict[str, Any]:
    """入向反查 + 仅导入差集 + 出向依赖,与前端 computeUsages/computeOutgoing 同构。"""
    conn = _connect(project_id, data)
    cond_ts, params_ts = _subtree_cond("target", node_id)
    cond_ss, params_ss = _subtree_cond("source", node_id)

    # 入向:target 在子树内、source 在子树外
    by_target: dict[str, dict[str, Any]] = {}
    imports: list[dict[str, Any]] = []
    for r in conn.execute(
        f"SELECT * FROM edges WHERE {cond_ts} AND NOT {cond_ss}",
        params_ts + params_ss,
    ):
        e = _row_edge(r)
        if e["type"] == "import":
            imports.append(e)
            continue
        g = by_target.setdefault(e["target"], {"target": e["target"], "count": 0, "refs": []})
        g["count"] += e["weight"]
        g["refs"].append(e)
    groups = sorted(by_target.values(), key=lambda g: -g["count"])
    for g in groups:
        g["refs"].sort(key=lambda e: e["source"])
    caller_files = {r["source"].split("::")[0] for g in groups for r in g["refs"]}
    import_only = sorted(
        (e for e in imports if e["source"].split("::")[0] not in caller_files),
        key=lambda e: e["source"],
    )
    call_count = sum(len(g["refs"]) for g in groups)

    # 出向:source 在子树内、target 在子树外,按目标文件聚合
    by_file: dict[str, dict[str, Any]] = {}
    out_count = 0
    for r in conn.execute(
        f"SELECT * FROM edges WHERE {cond_ss} AND NOT {cond_ts} AND type != 'import'",
        params_ss + params_ts,
    ):
        e = _row_edge(r)
        f = e["target"].split("::")[0]
        g = by_file.setdefault(f, {"file": f, "count": 0, "refs": []})
        g["count"] += e["weight"]
        g["refs"].append(e)
        out_count += 1
    out_all = sorted(by_file.values(), key=lambda g: -g["count"])
    for g in out_all:
        g["refs"].sort(key=lambda e: -e["weight"])

    return {
        "usages": {
            "groups": groups,
            "importOnly": import_only,
            "callCount": call_count,
            "total": call_count + len(import_only),
        },
        "outgoing": {
            "groups": out_all[:10],
            "callCount": out_count,
            "fileCount": len(out_all),
        },
    }


EGO_MAX_NODES = 300


def ego(data: dict, project_id: str, node_id: str, depth: int, direction: str) -> dict[str, Any]:
    """沿 call 边的 BFS 子图(调用链视图数据源)。"""
    conn = _connect(project_id, data)
    cond_s, params_s = _subtree_cond("source", node_id)
    cond_t, params_t = _subtree_cond("target", node_id)
    starts = {
        r[0]
        for r in conn.execute(
            f"SELECT source FROM edges WHERE type='call' AND {cond_s} "
            f"UNION SELECT target FROM edges WHERE type='call' AND {cond_t}",
            params_s + params_t,
        )
    }

    # 子树内实际挂边的节点为起点;没有则退回节点本身
    def in_subtree(x: str) -> bool:
        return x == node_id or any(x.startswith(node_id + sep) for sep in ("/", "::", "."))

    starts = {x for x in starts if in_subtree(x)} or {node_id}

    visited = set(starts)
    frontier = list(starts)
    edges_out: dict[int, dict[str, Any]] = {}
    truncated = False
    for _ in range(max(1, min(depth, 6))):
        if not frontier or truncated:
            break
        nxt: list[str] = []
        for batch_start in range(0, len(frontier), 400):
            batch = frontier[batch_start : batch_start + 400]
            ph = ",".join("?" * len(batch))
            if direction in ("out", "both"):
                for r in conn.execute(
                    f"SELECT rowid, * FROM edges WHERE type='call' AND source IN ({ph})", batch
                ):
                    edges_out[r["rowid"]] = _row_edge(r)
                    if r["target"] not in visited:
                        visited.add(r["target"])
                        nxt.append(r["target"])
            if direction in ("in", "both"):
                for r in conn.execute(
                    f"SELECT rowid, * FROM edges WHERE type='call' AND target IN ({ph})", batch
                ):
                    edges_out[r["rowid"]] = _row_edge(r)
                    if r["source"] not in visited:
                        visited.add(r["source"])
                        nxt.append(r["source"])
            if len(visited) > EGO_MAX_NODES:
                truncated = True
                break
        frontier = nxt
    edges = [e for e in edges_out.values() if e["source"] in visited and e["target"] in visited]
    return {"nodes": sorted(visited), "edges": edges, "truncated": truncated}


def shortest_path(data: dict, project_id: str, from_id: str, to_id: str) -> dict[str, Any] | None:
    """两点(含其子树)间最短调用路径;先正向再反向,与前端 findPath 一致。"""
    conn = _connect(project_id, data)

    def subtree_ids(node_id: str) -> set[str]:
        cond_s, params_s = _subtree_cond("source", node_id)
        cond_t, params_t = _subtree_cond("target", node_id)
        ids = {
            r[0]
            for r in conn.execute(
                f"SELECT source FROM edges WHERE {cond_s} UNION "
                f"SELECT target FROM edges WHERE {cond_t}",
                params_s + params_t,
            )
        }
        ids.add(node_id)
        return ids

    def bfs(starts: set[str], goals: set[str]) -> list[dict[str, Any]] | None:
        if starts & goals:
            return []
        prev: dict[str, dict[str, Any]] = {}
        visited = set(starts)
        frontier = list(starts)
        for _ in range(40):  # 路径长度上限,防病态图
            if not frontier:
                return None
            nxt: list[str] = []
            for i in range(0, len(frontier), 400):
                batch = frontier[i : i + 400]
                ph = ",".join("?" * len(batch))
                for r in conn.execute(
                    f"SELECT * FROM edges WHERE type='call' AND source IN ({ph})", batch
                ):
                    t = r["target"]
                    if t in visited:
                        continue
                    visited.add(t)
                    prev[t] = _row_edge(r)
                    if t in goals:
                        path: list[dict[str, Any]] = []
                        cur = t
                        while cur in prev and cur not in starts:
                            pe = prev[cur]
                            path.insert(0, pe)
                            cur = pe["source"]
                        return path
                    nxt.append(t)
            frontier = nxt
        return None

    from_set = subtree_ids(from_id)
    to_set = subtree_ids(to_id)
    path = bfs(from_set, to_set)
    direction = "forward"
    if path is None:
        path = bfs(to_set, from_set)
        direction = "reverse"
    if path is None:
        return None
    return {"edges": path, "direction": direction}

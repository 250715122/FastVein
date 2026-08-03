"""懒加载子图查询:SQLite 构建、视图聚合边、叶明细、用法反查、ego、最短路径。

用 sample_project 的 Python 分析结果构建 SQLite,直接调用 graph_service,
与前端 model.ts 的同构算法(aggregateEdges/computeUsages/findPath)对拍语义。
"""

from pathlib import Path

import pytest

from codemap.python_analyzer import analyze_python_project
from codemap.services import graph_service

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "sample_project"
PID = "graph-svc-test"


@pytest.fixture(scope="module")
def data(tmp_path_factory: pytest.TempPathFactory) -> dict:
    d = analyze_python_project(FIXTURE).to_dict()
    db = tmp_path_factory.mktemp("graphdb") / "analysis.db"
    graph_service.build_db(d, db)
    # 绕过 store 路径,直接注入连接缓存
    import sqlite3

    conn = sqlite3.connect(db, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    graph_service._conns[PID] = conn
    graph_service._parents_cache.pop(PID, None)
    yield d
    graph_service.invalidate(PID)


def _tree_ids(data: dict) -> set[str]:
    out: set[str] = set()

    def walk(n: dict) -> None:
        out.add(n["id"])
        for c in n.get("children", []):
            walk(c)

    walk(data["tree"])
    return out


def test_view_edges_root_level(data: dict) -> None:
    """root 层聚合边的端点必须都是 root 的直接孩子。"""
    root_children = {c["id"] for c in data["tree"]["children"]}
    edges = graph_service.view_edges(data, PID, "root", [])
    assert edges, "root 层应有聚合边"
    for e in edges:
        assert e["source"] in root_children, e
        assert e["target"] in root_children, e
        assert e["source"] != e["target"]


def test_view_edges_match_leaf_sum(data: dict) -> None:
    """聚合边 count 之和应等于映射进该层的叶边条数(不多算不漏算)。"""
    edges = graph_service.view_edges(data, PID, "root", [])
    total = sum(e["count"] for e in edges)
    # 手工映射对拍
    parents: dict[str, str] = {}

    def walk(n: dict, p: str | None) -> None:
        if p is not None:
            parents[n["id"]] = p
        for c in n.get("children", []):
            walk(c, n["id"])

    walk(data["tree"], None)

    def top(x: str) -> str | None:
        cur = x
        while cur in parents:
            if parents[cur] == "root":
                return cur
            cur = parents[cur]
        return None

    expect = sum(
        1
        for e in data["edges"]
        if top(e["source"]) and top(e["target"]) and top(e["source"]) != top(e["target"])
    )
    assert total == expect


def test_edge_leaves(data: dict) -> None:
    edges = graph_service.view_edges(data, PID, "root", [])
    e = max(edges, key=lambda x: x["count"])
    leaves = graph_service.edge_leaves(data, PID, e["source"], e["target"], e["type"])
    assert len(leaves) == e["count"]
    for lf in leaves:
        assert lf["type"] == e["type"]


def test_usages_shape(data: dict) -> None:
    # 找一个被别的文件调用的目标文件
    tree_ids = _tree_ids(data)
    target_file = None
    for e in data["edges"]:
        if e["type"] == "call":
            sf, tf = e["source"].split("::")[0], e["target"].split("::")[0]
            if sf != tf and tf in tree_ids:
                target_file = tf
                break
    assert target_file
    r = graph_service.usages(data, PID, target_file)
    assert r["usages"]["callCount"] >= 1
    for g in r["usages"]["groups"]:
        # target 都在选中子树内,source 都在子树外
        assert g["target"] == target_file or g["target"].startswith(target_file + "::")
        for ref in g["refs"]:
            assert not ref["source"].startswith(target_file)


def test_file_edges(data: dict) -> None:
    """file_edges 应返回该文件(含成员)的全部出向边,与全量数据手工过滤一致。"""
    call = next(e for e in data["edges"] if e["type"] == "call" and "::" in e["source"])
    path = call["source"].split("::")[0]
    got = graph_service.file_edges(data, PID, path)
    expect = [
        e for e in data["edges"] if e["source"] == path or e["source"].startswith(path + "::")
    ]
    assert len(got) == len(expect)
    got_keys = {(e["source"], e["target"], e["type"]) for e in got}
    for e in expect:
        assert (e["source"], e["target"], e["type"]) in got_keys


def test_boundary(data: dict) -> None:
    """boundary:恰有一端在焦点子树内;外部端是文件级 id,内部端是焦点的直接孩子。"""
    tree_ids = _tree_ids(data)
    # 找一个有跨文件入边的文件作焦点
    focus = None
    for e in data["edges"]:
        sf, tf = e["source"].split("::")[0], e["target"].split("::")[0]
        if sf != tf and "::" in e["target"] and tf in tree_ids and sf in tree_ids:
            focus = tf
            break
    assert focus
    r = graph_service.boundary(data, PID, focus)
    assert r["edges"], "应有边界边"
    assert r["external"], "应有外部文件"
    assert r["hidden"] >= 0
    parents: dict[str, str] = {}

    def walk(n: dict, p: str | None) -> None:
        if p is not None:
            parents[n["id"]] = p
        for c in n.get("children", []):
            walk(c, n["id"])

    walk(data["tree"], None)
    ext_set = set(r["external"])
    for e in r["edges"]:
        ends = {e["source"], e["target"]}
        ext = ends & ext_set
        internal = ends - ext_set
        assert len(ext) == 1, e
        assert len(internal) == 1, e
        # 内部端锚在焦点的直接孩子层
        assert parents[internal.pop()] == focus, e
        # 外部端不在焦点子树内
        x = ext.pop()
        assert x != focus and not x.startswith(focus + "::")


def test_ego_reaches_neighbors(data: dict) -> None:
    call = next(e for e in data["edges"] if e["type"] == "call")
    r = graph_service.ego(data, PID, call["source"], 2, "out")
    assert call["target"] in r["nodes"]
    assert any(e["source"] == call["source"] and e["target"] == call["target"] for e in r["edges"])


def test_shortest_path(data: dict) -> None:
    # 起终点须互不包含,否则按语义退化为空路径(与前端 findPath 一致)
    call = next(
        e
        for e in data["edges"]
        if e["type"] == "call"
        and not e["target"].startswith(e["source"])
        and not e["source"].startswith(e["target"])
    )
    r = graph_service.shortest_path(data, PID, call["source"], call["target"])
    assert r is not None
    assert r["direction"] == "forward"
    assert len(r["edges"]) == 1
    # 反向也能查到(direction=reverse)
    r2 = graph_service.shortest_path(data, PID, call["target"], call["source"])
    assert r2 is not None

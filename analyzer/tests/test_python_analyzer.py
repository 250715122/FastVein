"""Python 分析器回归基线:节点、边(import/call/inherit/启发式)与位置索引。"""


def _node_ids(tree: dict) -> set[str]:
    out = {tree["id"]}
    for c in tree.get("children", []):
        out |= _node_ids(c)
    return out


def _edges(analysis: dict) -> set[tuple[str, str, str]]:
    return {(e["source"], e["target"], e["type"]) for e in analysis["edges"]}


def test_tree_contains_expected_nodes(sample_analysis):
    ids = _node_ids(sample_analysis["tree"])
    expected = {
        "main.py",
        "app.py",
        "pkg/models.py",
        "pkg/models.py::Base",
        "pkg/models.py::User",
        "pkg/models.py::User.greet",
        "pkg/service.py::create_user",
        "pkg/service.py::notify",
        "main.py::main",
    }
    missing = expected - ids
    assert not missing, f"缺少节点: {missing}"


def test_import_edges(sample_analysis):
    edges = _edges(sample_analysis)
    assert ("main.py", "pkg/service.py", "import") in edges
    assert ("pkg/service.py", "pkg/models.py", "import") in edges


def test_inherit_edge(sample_analysis):
    edges = _edges(sample_analysis)
    assert ("pkg/models.py::User", "pkg/models.py::Base", "inherit") in edges


def test_call_edges_certain(sample_analysis):
    edges = _edges(sample_analysis)
    assert ("main.py::main", "pkg/service.py::create_user", "call") in edges
    assert ("main.py::main", "pkg/service.py::notify", "call") in edges
    # self.save() -> 同类继承链上的方法
    assert ("pkg/models.py::User.persist", "pkg/models.py::Base.save", "call") in edges


def test_annotation_heuristic_call(sample_analysis):
    """notify(user: User) 内 user.greet() 应通过类型注解解析为启发式调用。"""
    hits = [
        e
        for e in sample_analysis["edges"]
        if e["source"] == "pkg/service.py::notify"
        and e["target"] == "pkg/models.py::User.greet"
        and e["type"] == "call"
    ]
    assert hits, "缺少注解推断的调用边"
    assert hits[0].get("confidence") == "heuristic"


def test_call_edge_lines(sample_analysis):
    """call 边应携带调用点行号(schema v3),且行号落在源函数范围内。"""
    e = next(
        e
        for e in sample_analysis["edges"]
        if e["source"] == "main.py::main"
        and e["target"] == "pkg/service.py::create_user"
        and e["type"] == "call"
    )
    assert e.get("lines"), "call 边缺少 lines"
    assert all(isinstance(x, int) and x > 0 for x in e["lines"])
    assert e["lines"] == sorted(e["lines"])


def test_local_type_propagation(sample_analysis):
    """u = User(...) 后 u.greet():AST 局部类型传播,默认模式即可解析。"""
    edges = _edges(sample_analysis)
    assert ("main.py::local_flow", "pkg/models.py::User.greet", "call") in edges


def test_jedi_deep_call(sample_analysis_deep):
    """u = make_default()(工厂函数无注解)后 u.persist():仅 jedi 深度模式可解析。"""
    edges = _edges(sample_analysis_deep)
    assert ("main.py::jedi_flow", "pkg/models.py::User.persist", "call") in edges


def test_position_index_and_hashes(sample_analysis):
    pos = sample_analysis["position_index"]
    assert "pkg/models.py" in pos
    assert any(entry["node"] == "pkg/models.py::User" for entry in pos["pkg/models.py"])
    hashes = sample_analysis["file_hashes"]
    assert set(hashes) >= {"main.py", "app.py", "pkg/models.py", "pkg/service.py"}


def test_entrypoints_detected(sample_analysis):
    eps = {(e["kind"], e["method"], e["path"], e["node"]) for e in sample_analysis["entrypoints"]}
    assert ("http", "GET", "/users", "app.py::list_users") in eps
    assert ("http", "POST", "/users", "app.py::add_user") in eps
    assert ("http", "GET", "/health", "app.py::health") in eps
    assert ("main", "", "python main.py", "main.py") in eps


def test_stats_consistent(sample_analysis):
    stats = sample_analysis["project"]["stats"]
    assert stats["files"] == 5
    # stats.nodes 不包含根节点(分析器既有惯例)
    assert stats["nodes"] == len(_node_ids(sample_analysis["tree"])) - 1
    assert stats["edges"] == len(sample_analysis["edges"])

"""TS/JS 分析器冒烟测试(需要 Node.js 与 ts-analyzer 依赖,缺失时跳过)。"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

TS_ANALYZER = Path(__file__).parent.parent / "ts-analyzer"
FIXTURE = Path(__file__).parent / "fixtures" / "ts_sample"

pytestmark = pytest.mark.skipif(
    shutil.which("node") is None or not (TS_ANALYZER / "node_modules" / "typescript").exists(),
    reason="Node.js 或 ts-analyzer 依赖不可用",
)


@pytest.fixture(scope="module")
def ts_analysis(tmp_path_factory) -> dict:
    out = tmp_path_factory.mktemp("ts") / "analysis.json"
    r = subprocess.run(
        ["node", str(TS_ANALYZER / "index.mjs"), str(FIXTURE), str(out)],
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        timeout=120,
    )
    assert r.returncode == 0, r.stderr or r.stdout
    return json.loads(out.read_text(encoding="utf-8"))


def _node_ids(tree: dict) -> set[str]:
    out = {tree["id"]}
    for c in tree.get("children", []):
        out |= _node_ids(c)
    return out


def _edges(analysis: dict) -> set[tuple[str, str, str]]:
    return {(e["source"], e["target"], e["type"]) for e in analysis["edges"]}


def test_tree_nodes(ts_analysis):
    ids = _node_ids(ts_analysis["tree"])
    expected = {
        "models.ts",
        "models.ts::Base",
        "models.ts::User",
        "models.ts::User.greet",
        "service.ts::createUser",
        "service.ts::notify",
        "app.ts::listUsers",
    }
    missing = expected - ids
    assert not missing, f"缺少节点: {missing}"


def test_import_and_inherit_edges(ts_analysis):
    edges = _edges(ts_analysis)
    assert ("service.ts", "models.ts", "import") in edges
    assert ("app.ts", "service.ts", "import") in edges
    assert ("models.ts::User", "models.ts::Base", "inherit") in edges


def test_call_edges(ts_analysis):
    edges = _edges(ts_analysis)
    # new User() -> 类节点;u.greet() 与 user.greet() -> 方法(TypeChecker 级)
    assert ("service.ts::createUser", "models.ts::User", "call") in edges
    assert ("service.ts::createUser", "models.ts::User.greet", "call") in edges
    assert ("service.ts::notify", "models.ts::User.greet", "call") in edges
    # this.save() -> 基类方法
    assert ("models.ts::User.persist", "models.ts::Base.save", "call") in edges
    assert ("app.ts::listUsers", "service.ts::notify", "call") in edges


def test_http_entrypoints(ts_analysis):
    eps = {(e["kind"], e["method"], e["path"], e["node"]) for e in ts_analysis["entrypoints"]}
    assert ("http", "GET", "/users", "app.ts::listUsers") in eps
    assert any(k == "http" and m == "POST" and p == "/users" for k, m, p, _ in eps)


def test_position_index(ts_analysis):
    pos = ts_analysis["position_index"]
    assert "models.ts" in pos
    assert any(e["node"] == "models.ts::User" for e in pos["models.ts"])

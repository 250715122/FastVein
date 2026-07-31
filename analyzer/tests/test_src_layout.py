"""仓库根运行目录项目的 src.* 绝对导入解析。

场景:src/ 本身没有 __init__.py,子包 src/pkg/ 有;代码用
`from src.pkg.mod import X` 导入。修复前包根名被推断为 `pkg.mod`,
与 import 语句对不上,跨包 import/call 边全部丢失。
"""

from pathlib import Path

import pytest

from codemap.python_analyzer import analyze_python_project

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="module")
def src_layout_analysis() -> dict:
    return analyze_python_project(FIXTURES / "src_layout").to_dict()


def _edges(analysis: dict, etype: str) -> set[tuple[str, str]]:
    return {(e["source"], e["target"]) for e in analysis["edges"] if e["type"] == etype}


def test_import_edge_resolved(src_layout_analysis: dict) -> None:
    assert ("app.py", "src/pkg/mod.py") in _edges(src_layout_analysis, "import")


def test_cross_package_call_resolved(src_layout_analysis: dict) -> None:
    calls = _edges(src_layout_analysis, "call")
    assert ("app.py::main", "src/pkg/mod.py::hello") in calls, "跨包函数调用应解析成功"
    assert ("app.py::main", "src/pkg/mod.py::Greeter.greet") in calls, (
        "经类型绑定的跨包方法调用应解析成功"
    )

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


def test_import_edge_records_symbols_and_line(src_layout_analysis: dict) -> None:
    """v5:import 边应带上具体导入的符号名与导入语句行号。"""
    edge = next(
        e
        for e in src_layout_analysis["edges"]
        if e["type"] == "import" and e["source"] == "app.py" and e["target"] == "src/pkg/mod.py"
    )
    assert set(edge.get("symbols", [])) == {"Greeter", "hello"}
    assert edge.get("lines") == [3], "行号应是 import 语句所在行"
    assert edge.get("ref_lines") == [7, 8, 14], "使用点应是符号在模块内被引用的行(不含 import 行)"


def test_cross_package_call_resolved(src_layout_analysis: dict) -> None:
    calls = _edges(src_layout_analysis, "call")
    assert ("app.py::main", "src/pkg/mod.py::hello") in calls, "跨包函数调用应解析成功"
    assert ("app.py::main", "src/pkg/mod.py::Greeter.greet") in calls, (
        "经类型绑定的跨包方法调用应解析成功"
    )


def test_bare_toplevel_run_is_entrypoint(src_layout_analysis: dict) -> None:
    """无 __main__ 守卫、顶层裸调 asyncio.run(...) 的脚本也应识别为 main 入口。"""
    eps = {(e["kind"], e["node"]) for e in src_layout_analysis["entrypoints"]}
    assert ("main", "runner.py") in eps
    assert ("main", "app.py") in eps, "带守卫的传统写法不受影响"
    assert ("main", "src/pkg/mod.py") not in eps, "普通模块不应误判为入口"


def test_add_job_framework_edge(src_layout_analysis: dict) -> None:
    """add_job(fn) 回调注册应产生 via=task 的框架边,目标函数不再是无上游悬空根。"""
    via_edges = {(e["source"], e["target"], e.get("via")) for e in src_layout_analysis["edges"]}
    assert ("runner.py::main", "runner.py::job_tick", "task") in via_edges


def test_factory_class_escape_edge(src_layout_analysis: dict) -> None:
    """函数把类作为返回值交出(工厂模式)应产生 via=factory 的启发式边。"""
    factory = next(
        e
        for e in src_layout_analysis["edges"]
        if e["source"] == "app.py::make_greeter_class" and e["target"] == "src/pkg/mod.py::Greeter"
    )
    assert factory.get("via") == "factory"
    assert factory.get("confidence") == "heuristic"
    assert factory.get("lines") == [14], "行号应是类被引用交出的那一行"


def test_real_call_not_polluted_by_factory(src_layout_analysis: dict) -> None:
    """main 里 Greeter() 是真实实例化调用,不应被标成 factory。"""
    call = next(
        e
        for e in src_layout_analysis["edges"]
        if e["source"] == "app.py::main" and e["target"] == "src/pkg/mod.py::Greeter"
    )
    assert call.get("via") is None


def test_include_router_mount_edge(src_layout_analysis: dict) -> None:
    """include_router(别名导入的 router 变量)应产生 via=mount 的框架边指向来源模块。"""
    mount = next(
        e
        for e in src_layout_analysis["edges"]
        if e["source"] == "server.py" and e["target"] == "src/pkg/web_api.py" and e.get("via")
    )
    assert mount.get("via") == "mount"
    assert mount.get("confidence") == "heuristic"
    assert mount.get("lines") == [8], "行号应是 include_router 调用行"


def test_router_decorator_entrypoint(src_layout_analysis: dict) -> None:
    """@router.get 路由函数应识别为 http 入口。"""
    eps = {(e["kind"], e["node"]) for e in src_layout_analysis["entrypoints"]}
    assert ("http", "src/pkg/web_api.py::ping") in eps
    assert ("main", "server.py") not in eps, "顶层 include_router 裸调不应误判为 main 入口"

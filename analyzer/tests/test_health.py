"""代码体检:死代码识别、循环依赖(Tarjan)、超大节点排序。"""

from codemap.services.health_service import _find_sccs, build_health_report


def test_dead_functions(sample_analysis):
    report = build_health_report(sample_analysis)
    dead_ids = {d["node"] for d in report["dead_functions"]}
    assert "pkg/service.py::unused_helper" in dead_ids
    # 有调用方的、入口函数、main 均不算死代码
    assert "pkg/service.py::create_user" not in dead_ids
    assert "app.py::list_users" not in dead_ids
    assert "main.py::main" not in dead_ids


def test_cycles_detected_synthetic():
    graph = {
        "a.py": {"b.py"},
        "b.py": {"c.py"},
        "c.py": {"a.py"},
        "d.py": set(),
    }
    sccs = _find_sccs(graph)
    assert sccs == [["a.py", "b.py", "c.py"]]


def test_no_cycles_in_sample(sample_analysis):
    report = build_health_report(sample_analysis)
    assert report["cycle_count"] == 0


def test_oversized_sorted(sample_analysis):
    sizes = [x["lines"] for x in build_health_report(sample_analysis)["oversized"]]
    assert sizes == sorted(sizes, reverse=True)
    assert len(sizes) > 0

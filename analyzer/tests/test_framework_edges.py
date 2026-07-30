"""框架隐形边:Celery delay / FastAPI Depends / signal send 的 via 标注。"""


def _via_edges(analysis: dict) -> dict[tuple[str, str], str]:
    return {(e["source"], e["target"]): e["via"] for e in analysis["edges"] if e.get("via")}


def test_celery_task_edge(sample_analysis):
    edges = _via_edges(sample_analysis)
    assert edges.get(("pkg/tasks.py::endpoint", "pkg/tasks.py::send_email")) == "task"


def test_depends_edge(sample_analysis):
    edges = _via_edges(sample_analysis)
    assert edges.get(("pkg/tasks.py::endpoint", "pkg/tasks.py::get_db")) == "di"


def test_signal_edge(sample_analysis):
    edges = _via_edges(sample_analysis)
    assert edges.get(("pkg/tasks.py::save_user", "pkg/tasks.py::on_user_saved")) == "event"


def test_via_edges_are_heuristic(sample_analysis):
    for e in sample_analysis["edges"]:
        if e.get("via"):
            assert e.get("confidence") == "heuristic", e

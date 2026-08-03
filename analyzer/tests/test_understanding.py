"""用户理解层:存储读写与锚点存活校验。"""

from codemap.services import understanding_service as us


def test_load_default_when_missing(tmp_path, monkeypatch):
    monkeypatch.setattr("codemap.store.PROJECTS_DIR", tmp_path)
    data = us.load("nope")
    assert data["notes"] == {}
    assert data["stories"] == []
    assert data["views"] == []


def test_save_and_reload(tmp_path, monkeypatch):
    monkeypatch.setattr("codemap.store.PROJECTS_DIR", tmp_path)
    data = us.load("p1")
    data["notes"]["a.py"] = "# 我的理解"
    data["stories"].append(
        {"id": us.new_id(), "title": "主线", "steps": [{"node": "a.py", "line": 3, "text": "入口"}]}
    )
    us.save("p1", data)
    again = us.load("p1")
    assert again["notes"]["a.py"] == "# 我的理解"
    assert again["stories"][0]["title"] == "主线"


def test_dead_anchor_detection(tmp_path, monkeypatch):
    monkeypatch.setattr("codemap.store.PROJECTS_DIR", tmp_path)
    analysis = {
        "tree": {
            "id": "root",
            "children": [
                {"id": "a.py", "children": [{"id": "a.py::f", "children": []}]},
            ],
        }
    }
    data = us.load("p2")
    data["notes"]["a.py"] = "ok"
    data["notes"]["gone.py"] = "dead"
    data["stories"].append(
        {
            "id": "s1",
            "title": "t",
            "steps": [{"node": "a.py::f", "line": None, "text": ""}, {"node": "gone.py::x"}],
        }
    )
    data["views"].append({"id": "v1", "name": "n", "nodes": ["a.py", "also-gone.py"]})
    dead = us.dead_anchors(data, analysis)
    assert dead == ["also-gone.py", "gone.py", "gone.py::x"]
    assert us.dead_anchors(us.load("empty"), analysis) == []

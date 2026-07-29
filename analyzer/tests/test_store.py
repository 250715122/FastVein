"""store 模块:slugify 稳定性与过期检测。"""

import shutil

from codemap import store


def test_slugify_stable():
    a = store.slugify("gson", r"C:\repos\gson")
    b = store.slugify("gson", r"C:\repos\gson")
    c = store.slugify("gson", r"D:\other\gson")
    assert a == b
    assert a != c
    assert a.startswith("gson-")


def test_staleness_detects_change(sample_root, tmp_path):
    work = tmp_path / "proj"
    shutil.copytree(sample_root, work)
    data = {
        "project": {"root": str(work), "language": "python"},
        "file_hashes": store.compute_file_hashes(work, "python"),
    }
    assert store.check_staleness(data)["stale"] is False

    (work / "main.py").write_text("print('changed')\n", encoding="utf-8")
    (work / "new_mod.py").write_text("X = 1\n", encoding="utf-8")
    (work / "app.py").unlink()

    result = store.check_staleness(data)
    assert result["stale"] is True
    assert "main.py" in result["changed"]
    assert "new_mod.py" in result["added"]
    assert "app.py" in result["removed"]

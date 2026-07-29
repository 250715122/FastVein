"""Java 分析器冒烟:若本机存在 gson 分析缓存,校验关键节点与边仍在。"""

import pytest

from codemap import store


def _load_gson() -> dict | None:
    for meta in store.load_index():
        if meta["name"] == "gson" and meta["language"] == "java":
            return store.load_project(meta["id"])
    return None


@pytest.fixture(scope="module")
def gson():
    data = _load_gson()
    if data is None:
        pytest.skip("本机没有 gson 的 Java 分析缓存,跳过冒烟")
    return data


def test_gson_key_nodes(gson):
    def walk(n, out):
        out.add(n["id"])
        for c in n.get("children", []):
            walk(c, out)

    ids: set[str] = set()
    walk(gson["tree"], ids)
    assert any(i.endswith("Gson.java") for i in ids)
    assert any("Gson.java::Gson" in i for i in ids)


def test_gson_has_call_and_inherit_edges(gson):
    types = {e["type"] for e in gson["edges"]}
    assert {"call", "import", "inherit"} <= types
    assert gson["project"]["stats"]["edges"] > 1000

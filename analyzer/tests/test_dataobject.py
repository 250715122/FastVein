"""schema v4 数据对象识别:role/fields。"""

from codemap.model import SCHEMA_VERSION


def _find(tree: dict, node_id: str) -> dict | None:
    if tree["id"] == node_id:
        return tree
    for c in tree.get("children", []):
        hit = _find(c, node_id)
        if hit:
            return hit
    return None


def test_schema_version_is_5(sample_analysis):
    assert sample_analysis["schema_version"] == SCHEMA_VERSION == 5


def test_dataclass_detected(sample_analysis):
    node = _find(sample_analysis["tree"], "pkg/dto.py::UserDto")
    assert node is not None
    assert node.get("role") == "data"
    fields = {f["name"]: f["type"] for f in node.get("fields", [])}
    assert fields == {"id": "int", "name": "str", "email": "str"}


def test_plain_class_not_data(sample_analysis):
    node = _find(sample_analysis["tree"], "pkg/dto.py::Plain")
    assert node is not None
    assert node.get("role") is None
    assert not node.get("fields")


def test_class_with_methods_not_data(sample_analysis):
    """User 继承普通 Base 类(弱信号)但无 ORM 字段,不应误判。"""
    node = _find(sample_analysis["tree"], "pkg/models.py::User")
    assert node is not None
    assert node.get("role") is None

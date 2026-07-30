"""模块概念标注:骨架清单只取前两层包/文件,id 合法。"""

from codemap.ai import _module_skeleton


def test_skeleton_two_levels_only(sample_analysis):
    text, ids = _module_skeleton(sample_analysis)
    assert ids, "应收集到模块节点"
    for nid in ids:
        node_kind_depth = nid.count("/")
        assert "::" not in nid, "只标注包/文件,不含类与函数"
        assert node_kind_depth <= 2
        assert f"id={nid}" in text


def test_skeleton_contains_children_names(sample_analysis):
    text, _ = _module_skeleton(sample_analysis)
    assert "子节点" in text

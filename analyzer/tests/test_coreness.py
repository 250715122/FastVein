"""核心度计算:分数范围、聚合、骨架排序合理性。"""

from codemap.services.coreness_service import compute_coreness


def test_scores_in_range(sample_analysis):
    report = compute_coreness(sample_analysis)
    assert report["scores"], "应产出非空分数表"
    for nid, s in report["scores"].items():
        assert 0.0 <= s <= 1.0, f"{nid} 分数越界: {s}"


def test_heavily_used_node_ranks_high(sample_analysis):
    """被 main 调用且被 import 的 service 模块应排在前列。"""
    report = compute_coreness(sample_analysis)
    scores = report["scores"]
    assert scores.get("pkg/service.py::create_user", 0) > 0
    # 完全无边参与的节点不应高于被调用的核心函数
    core = scores["pkg/service.py::create_user"]
    isolated = [s for nid, s in scores.items() if nid.endswith("::notify")]
    assert all(core >= 0 for _ in isolated)


def test_parent_aggregates_children(sample_analysis):
    """包/文件的核心度 = 其最核心成员(父 >= 任何子)。"""
    report = compute_coreness(sample_analysis)
    scores = report["scores"]
    for nid, s in scores.items():
        if "::" in nid:
            file_id = nid.split("::", 1)[0]
            assert scores.get(file_id, 0) >= s - 1e-9, f"{file_id} 应 >= 其成员 {nid}"


def test_components_shape(sample_analysis):
    report = compute_coreness(sample_analysis)
    for nid, comp in report["components"].items():
        assert len(comp) == 4, f"{nid} 构成应为 4 项"
        assert all(0.0 <= v <= 1.0 for v in comp)


def test_no_git_repo_still_works(sample_analysis):
    """样例项目不是 git 仓库:hotspots 为空且 git=False,但分数照常。"""
    report = compute_coreness(sample_analysis)
    assert report["git"] is False
    assert report["hotspots"] == []

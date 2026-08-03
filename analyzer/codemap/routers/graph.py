"""大项目懒加载模式的子图查询 API(小项目前端全量计算,不走这些接口)。"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException, Query

from .. import store
from ..services import graph_service
from ..services.state import load_current

router = APIRouter(prefix="/api/graph", tags=["graph"])


def _current() -> tuple[dict, str]:
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    pid = data.get("project", {}).get("id") or store.get_current_id()
    if not pid:
        raise HTTPException(404, "当前项目缺少 id")
    return data, pid


@router.get("/view-edges")
def view_edges(focus: str = "root", expanded: str = ""):
    data, pid = _current()
    exp = [x for x in expanded.split(",") if x]
    return {"edges": graph_service.view_edges(data, pid, focus, exp)}


@router.get("/edge-leaves")
def edge_leaves(source: str, target: str, type: str):
    data, pid = _current()
    return {"leaves": graph_service.edge_leaves(data, pid, source, target, type)}


@router.get("/boundary")
def boundary(focus: str):
    data, pid = _current()
    return graph_service.boundary(data, pid, focus)


@router.get("/file-edges")
def file_edges(path: str):
    data, pid = _current()
    return {"edges": graph_service.file_edges(data, pid, path)}


@router.get("/usages")
def usages(node: str):
    data, pid = _current()
    return graph_service.usages(data, pid, node)


@router.get("/ego")
def ego(node: str, depth: int = 2, direction: str = "out"):
    if direction not in ("out", "in", "both"):
        raise HTTPException(400, "direction 必须是 out/in/both")
    data, pid = _current()
    return graph_service.ego(data, pid, node, depth, direction)


@router.get("/path")
def path(source: str = Query(..., alias="from"), target: str = Query(..., alias="to")):
    data, pid = _current()
    r = graph_service.shortest_path(data, pid, source, target)
    return r if r is not None else {"edges": None, "direction": "forward"}

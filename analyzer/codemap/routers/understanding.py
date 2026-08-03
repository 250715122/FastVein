"""用户理解层 API:笔记 / 故事线 / 自定义视图的 CRUD。"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .. import store
from ..services import understanding_service as us
from ..services.state import load_current, lock

router = APIRouter(prefix="/api/understanding", tags=["understanding"])


def _pid() -> str:
    pid = store.get_current_id()
    if not pid:
        raise HTTPException(404, "尚未分析任何项目")
    return pid


@router.get("")
def get_all():
    pid = _pid()
    data = us.load(pid)
    return {**data, "dead_nodes": us.dead_anchors(data, load_current())}


class NoteReq(BaseModel):
    node: str
    text: str = ""


@router.put("/notes")
def put_note(req: NoteReq):
    pid = _pid()
    with lock:
        data = us.load(pid)
        if req.text.strip():
            data["notes"][req.node] = req.text
        else:
            data["notes"].pop(req.node, None)
        us.save(pid, data)
    return {"notes": data["notes"]}


class StoryStep(BaseModel):
    node: str
    line: int | None = None
    text: str = ""


class StoryReq(BaseModel):
    title: str = "未命名故事线"
    steps: list[StoryStep] = Field(default_factory=list)


@router.post("/stories")
def create_story(req: StoryReq):
    pid = _pid()
    story = {
        "id": us.new_id(),
        "title": req.title,
        "steps": [s.model_dump() for s in req.steps],
    }
    with lock:
        data = us.load(pid)
        data["stories"].append(story)
        us.save(pid, data)
    return story


@router.put("/stories/{sid}")
def update_story(sid: str, req: StoryReq):
    pid = _pid()
    with lock:
        data = us.load(pid)
        for s in data["stories"]:
            if s["id"] == sid:
                s["title"] = req.title
                s["steps"] = [x.model_dump() for x in req.steps]
                us.save(pid, data)
                return s
    raise HTTPException(404, "故事线不存在")


@router.delete("/stories/{sid}")
def delete_story(sid: str):
    pid = _pid()
    with lock:
        data = us.load(pid)
        before = len(data["stories"])
        data["stories"] = [s for s in data["stories"] if s["id"] != sid]
        if len(data["stories"]) == before:
            raise HTTPException(404, "故事线不存在")
        us.save(pid, data)
    return {"ok": True}


class ViewReq(BaseModel):
    name: str = "未命名视图"
    nodes: list[str] = Field(default_factory=list)
    positions: dict[str, list[float]] = Field(default_factory=dict)
    labels: list[str] = Field(default_factory=list)


@router.post("/views")
def create_view(req: ViewReq):
    pid = _pid()
    view = {"id": us.new_id(), **req.model_dump()}
    with lock:
        data = us.load(pid)
        data["views"].append(view)
        us.save(pid, data)
    return view


@router.put("/views/{vid}")
def update_view(vid: str, req: ViewReq):
    pid = _pid()
    with lock:
        data = us.load(pid)
        for v in data["views"]:
            if v["id"] == vid:
                v.update(req.model_dump())
                us.save(pid, data)
                return v
    raise HTTPException(404, "视图不存在")


@router.delete("/views/{vid}")
def delete_view(vid: str):
    pid = _pid()
    with lock:
        data = us.load(pid)
        before = len(data["views"])
        data["views"] = [v for v in data["views"] if v["id"] != vid]
        if len(data["views"]) == before:
            raise HTTPException(404, "视图不存在")
        us.save(pid, data)
    return {"ok": True}

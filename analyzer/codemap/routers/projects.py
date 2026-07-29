"""多项目缓存管理。"""

from __future__ import annotations

import json

from fastapi import APIRouter, HTTPException

from .. import store
from ..services import state

router = APIRouter(prefix="/api/projects", tags=["projects"])


@router.get("")
def list_projects():
    return {"current": store.get_current_id(), "projects": store.load_index()}


@router.post("/{project_id}/activate")
def activate_project(project_id: str):
    data = store.load_project(project_id)
    if data is None:
        raise HTTPException(404, f"项目不存在: {project_id}")
    store.set_current_id(project_id)
    store.LEGACY_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    state.set_cache(data)
    return {"ok": True, "project": data["project"]}


@router.delete("/{project_id}")
def remove_project(project_id: str):
    store.delete_project(project_id)
    state.set_cache(None)
    return {"ok": True}

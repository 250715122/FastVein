"""用户理解层存储:笔记 / 故事线 / 自定义视图。

与 analysis.json 并列存于项目目录(understanding.json),重分析不受影响;
锚点(节点 id)在读取时对照当前分析树做存活校验,失效锚点由前端标记而非静默丢弃。
"""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

from .. import store

SCHEMA = 1


def path(project_id: str) -> Path:
    return store.PROJECTS_DIR / project_id / "understanding.json"


def _default() -> dict[str, Any]:
    return {"schema": SCHEMA, "notes": {}, "stories": [], "views": []}


def load(project_id: str) -> dict[str, Any]:
    p = path(project_id)
    if not p.exists():
        return _default()
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return _default()
    base = _default()
    base.update({k: v for k, v in data.items() if k in ("schema", "notes", "stories", "views")})
    return base


def save(project_id: str, data: dict[str, Any]) -> None:
    p = path(project_id)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


def _tree_ids(analysis: dict) -> set[str]:
    ids: set[str] = set()
    stack = [analysis["tree"]]
    while stack:
        n = stack.pop()
        ids.add(n["id"])
        stack.extend(n.get("children", []))
    return ids


def dead_anchors(data: dict[str, Any], analysis: dict | None) -> list[str]:
    """理解层引用了、但当前分析树里已不存在的节点 id 清单。"""
    if not analysis:
        return []
    referenced: set[str] = set(data.get("notes", {}).keys())
    for s in data.get("stories", []):
        referenced.update(step.get("node", "") for step in s.get("steps", []))
    for v in data.get("views", []):
        referenced.update(v.get("nodes", []))
    referenced.discard("")
    if not referenced:
        return []
    alive = _tree_ids(analysis)
    return sorted(referenced - alive)


def new_id() -> str:
    return uuid.uuid4().hex[:10]

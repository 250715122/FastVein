"""AI 总览与按需解读接口。"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .. import ai as ai_mod
from .. import store
from ..services.state import load_current, save_current

router = APIRouter(prefix="/api/ai", tags=["ai"])


class ExplainRequest(BaseModel):
    path: str = ""
    start_line: int = 0
    end_line: int = 0
    node_id: str = ""
    force: bool = False


@router.post("/overview")
def ai_overview(force: bool = False):
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    aif = data.setdefault("ai", {"overview_md": None, "entries": [], "annotations": {}})
    if aif.get("overview_md") and not force:
        return {"overview_md": aif["overview_md"], "entries": aif["entries"], "cached": True}
    try:
        result = ai_mod.generate_overview(data)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"LLM 调用失败: {e}") from e
    aif["overview_md"] = result["overview_md"]
    aif["entries"] = result["entries"]
    pid = data["project"].get("id") or store.get_current_id()
    save_current(data, pid)
    return {**result, "cached": False}


class NoteRequest(BaseModel):
    node_id: str
    text: str = ""


@router.get("/annotations")
def get_annotations():
    """读取模块业务概念标注缓存(零成本,不触发 LLM)。"""
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    notes = (data.get("ai") or {}).get("module_notes") or {}
    return {"annotations": notes}


@router.post("/annotations")
def generate_annotations(force: bool = False):
    """一次 LLM 调用批量标注前两层模块;用户改写的条目永不覆盖。"""
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    aif = data.setdefault("ai", {"overview_md": None, "entries": [], "annotations": {}})
    notes: dict = aif.setdefault("module_notes", {})
    has_ai = any(v.get("source") == "ai" for v in notes.values())
    if has_ai and not force:
        return {"annotations": notes, "cached": True}
    try:
        generated = ai_mod.annotate_modules(data)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"LLM 调用失败: {e}") from e
    for nid, text in generated.items():
        if notes.get(nid, {}).get("source") == "user":
            continue
        notes[nid] = {"text": text, "source": "ai"}
    pid = data["project"].get("id") or store.get_current_id()
    save_current(data, pid)
    return {"annotations": notes, "cached": False}


@router.put("/annotations")
def edit_annotation(req: NoteRequest):
    """人工改写单条标注(text 为空则删除,恢复无标注状态)。"""
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    aif = data.setdefault("ai", {"overview_md": None, "entries": [], "annotations": {}})
    notes: dict = aif.setdefault("module_notes", {})
    text = req.text.strip()[:60]
    if text:
        notes[req.node_id] = {"text": text, "source": "user"}
    else:
        notes.pop(req.node_id, None)
    pid = data["project"].get("id") or store.get_current_id()
    save_current(data, pid)
    return {"annotations": notes}


def _node_lookup(data: dict, node_id: str) -> dict | None:
    def walk(n: dict):
        if n["id"] == node_id:
            return n
        for c in n.get("children", []):
            found = walk(c)
            if found:
                return found
        return None

    return walk(data["tree"])


@router.post("/explain")
def ai_explain(req: ExplainRequest):
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    aif = data.setdefault("ai", {"overview_md": None, "entries": [], "annotations": {}})
    annotations: dict = aif.setdefault("annotations", {})
    root = Path(data["project"]["root"])

    if req.node_id:
        node = _node_lookup(data, req.node_id)
        if node is None:
            raise HTTPException(404, f"节点不存在: {req.node_id}")
        key = f"node:{req.node_id}"
        if key in annotations and not req.force:
            return {"markdown": annotations[key], "cached": True, "key": key}
        if (
            node.get("path")
            and node.get("start_line")
            and node.get("end_line")
            and node["end_line"] - node["start_line"] <= 600
        ):
            src = (root / node["path"]).read_text(encoding="utf-8", errors="replace")
            code = "\n".join(src.splitlines()[node["start_line"] - 1 : node["end_line"]])
            header = f"节点 {req.node_id}({node['kind']}),代码如下:"
        else:
            sub = {"project": data["project"], "tree": node, "edges": data["edges"]}
            code = ai_mod.build_skeleton(sub, max_chars=12000)
            header = f"节点 {req.node_id}({node['kind']})过大,以下是其内部骨架:"
    elif req.path and req.start_line and req.end_line:
        key = f"range:{req.path}:{req.start_line}-{req.end_line}"
        if key in annotations and not req.force:
            return {"markdown": annotations[key], "cached": True, "key": key}
        target = (root / req.path).resolve()
        if not str(target).startswith(str(root.resolve())) or not target.is_file():
            raise HTTPException(400, "非法路径")
        src = target.read_text(encoding="utf-8", errors="replace")
        lines = src.splitlines()
        end = min(req.end_line, len(lines), req.start_line + 800)
        code = "\n".join(lines[req.start_line - 1 : end])
        header = f"文件 {req.path} 第 {req.start_line}-{end} 行:"
    else:
        raise HTTPException(400, "需要 node_id 或 path+start_line+end_line")

    try:
        md = ai_mod.explain_code(header, code)
    except Exception as e:  # noqa: BLE001
        raise HTTPException(502, f"LLM 调用失败: {e}") from e
    annotations[key] = md
    pid = data["project"].get("id") or store.get_current_id()
    save_current(data, pid)
    return {"markdown": md, "cached": False, "key": key}

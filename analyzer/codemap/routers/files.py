"""源码文件读取(限制在项目根内)。"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException, Query

from ..services.state import load_current

router = APIRouter(prefix="/api", tags=["files"])


@router.get("/file")
def get_file(path: str = Query(..., description="相对仓库根的文件路径")):
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    root = Path(data["project"]["root"]).resolve()
    target = (root / path).resolve()
    if not str(target).startswith(str(root)):
        raise HTTPException(400, "非法路径")
    if not target.is_file():
        raise HTTPException(404, f"文件不存在: {path}")
    return {
        "path": path,
        "abs_path": str(target),
        "content": target.read_text(encoding="utf-8", errors="replace"),
    }

"""分析触发、结果获取与过期检测。"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .. import store
from ..services import analysis_service
from ..services.analysis_service import AnalysisError
from ..services.state import load_current, lock

router = APIRouter(prefix="/api", tags=["analyze"])


class AnalyzeRequest(BaseModel):
    path: str = ""
    git_url: str = ""
    incremental: bool = True  # 指纹未变则跳过;变了则重算并保留 AI 缓存
    force: bool = False  # 强制全量重算
    classpath: str = ""  # Java 额外 jar 路径(分号/冒号分隔)


@router.post("/analyze")
def analyze(req: AnalyzeRequest):
    with lock:
        try:
            if req.git_url:
                root = analysis_service.clone_repo(req.git_url)
            else:
                root = Path(req.path)
                if not root.is_dir():
                    raise HTTPException(400, f"目录不存在: {req.path}")
            return analysis_service.run_analysis(
                root,
                incremental=req.incremental,
                force=req.force,
                classpath=req.classpath,
            )
        except AnalysisError as e:
            raise HTTPException(e.status, str(e)) from e


@router.get("/analysis")
def get_analysis():
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目,请先调用 /api/analyze")
    return data


@router.get("/staleness")
def staleness():
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    return store.check_staleness(data)

"""分析触发(同步/异步)、进度推送、结果获取与过期检测。"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path

from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from .. import store
from ..services import analysis_service, graph_service, tasks
from ..services.analysis_service import AnalysisError
from ..services.state import load_current, lock

router = APIRouter(prefix="/api", tags=["analyze"])


class AnalyzeRequest(BaseModel):
    path: str = ""
    git_url: str = ""
    incremental: bool = True  # 指纹未变则跳过;变了则重算并保留 AI 缓存
    force: bool = False  # 强制全量重算
    classpath: str = ""  # Java 额外 jar 路径(分号/冒号分隔)
    deep: bool = False  # Python 深度解析(jedi 类型推断,慢但调用边更全)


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
                deep=req.deep,
            )
        except AnalysisError as e:
            raise HTTPException(e.status, str(e)) from e


@router.post("/analyze-async")
def analyze_async(req: AnalyzeRequest):
    """提交后台分析任务,立即返回 task_id;进度经 /analyze-events/{id} 推送。"""
    if not req.git_url and not Path(req.path).is_dir():
        raise HTTPException(400, f"目录不存在: {req.path}")
    task = tasks.start_analysis_task(
        path=req.path,
        git_url=req.git_url,
        incremental=req.incremental,
        force=req.force,
        classpath=req.classpath,
        deep=req.deep,
    )
    return {"task_id": task.id}


@router.get("/analyze-status/{task_id}")
def analyze_status(task_id: str):
    task = tasks.get_task(task_id)
    if task is None:
        raise HTTPException(404, "任务不存在(服务可能已重启)")
    return task.to_dict()


@router.get("/analyze-events/{task_id}")
async def analyze_events(task_id: str):
    """SSE 进度流:每次进度变化推一条,任务结束后关闭。"""
    task = tasks.get_task(task_id)
    if task is None:
        raise HTTPException(404, "任务不存在(服务可能已重启)")

    async def stream():
        last_version = -1
        while True:
            t = tasks.get_task(task_id)
            if t is None:
                break
            if t.version != last_version:
                last_version = t.version
                yield f"data: {json.dumps(t.to_dict(), ensure_ascii=False)}\n\n"
                if t.status in ("done", "error"):
                    break
            await asyncio.sleep(0.3)

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/analysis")
def get_analysis():
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目,请先调用 /api/analyze")
    if graph_service.is_lazy(data):
        # 大项目懒加载:树/位置索引照常下发(搜索、结构树本地可用),
        # 全量边不下发,前端改走 /api/graph/* 子图查询
        slim = {
            k: v for k, v in data.items() if k not in ("edges", "file_hashes", "method_sig_map")
        }
        slim["edges"] = []
        slim["lazy"] = True
        slim["lazy_edge_count"] = len(data.get("edges") or [])
        return slim
    return data


@router.get("/staleness")
def staleness():
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    return store.check_staleness(data)

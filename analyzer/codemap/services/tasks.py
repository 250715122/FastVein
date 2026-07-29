"""异步分析任务:后台线程执行 + 进度状态,供轮询/SSE 推送。

单人本地工具,任务串行执行(复用全局 lock),这里只解决"分析期间接口被阻塞、
前端只能干等"的问题;不做持久化,进程重启任务即失效。
"""

from __future__ import annotations

import threading
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import analysis_service
from .analysis_service import AnalysisError
from .state import lock


@dataclass
class Task:
    id: str
    status: str = "pending"  # pending | running | done | error
    progress: str = "排队中"
    percent: float | None = None
    result: dict[str, Any] | None = None
    error: str | None = None
    version: int = 0  # 每次进度更新递增,SSE 据此判断有无新内容

    def to_dict(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status,
            "progress": self.progress,
            "percent": self.percent,
            "result": self.result,
            "error": self.error,
        }


_tasks: dict[str, Task] = {}
_tasks_lock = threading.Lock()
_MAX_TASKS = 50


def get_task(task_id: str) -> Task | None:
    with _tasks_lock:
        return _tasks.get(task_id)


def _evict() -> None:
    """保留最近的任务,防止长时间运行内存增长。"""
    if len(_tasks) <= _MAX_TASKS:
        return
    finished = [t for t in _tasks.values() if t.status in ("done", "error")]
    for t in finished[: len(_tasks) - _MAX_TASKS]:
        _tasks.pop(t.id, None)


def start_analysis_task(
    *,
    path: str = "",
    git_url: str = "",
    incremental: bool = True,
    force: bool = False,
    classpath: str = "",
    deep: bool = False,
) -> Task:
    task = Task(id=uuid.uuid4().hex[:12])
    with _tasks_lock:
        _tasks[task.id] = task
        _evict()

    def report(msg: str, percent: float | None = None) -> None:
        task.progress = msg
        task.percent = percent
        task.version += 1

    def run() -> None:
        task.status = "running"
        task.version += 1
        try:
            if git_url:
                report("克隆仓库中…")
                root = analysis_service.clone_repo(git_url)
            else:
                root = Path(path)
                if not root.is_dir():
                    raise AnalysisError(f"目录不存在: {path}", 400)
            with lock:
                result = analysis_service.run_analysis(
                    root,
                    incremental=incremental,
                    force=force,
                    classpath=classpath,
                    deep=deep,
                    on_progress=report,
                )
            task.result = result
            task.status = "done"
            report("完成", 100.0)
        except AnalysisError as e:
            task.error = str(e)
            task.status = "error"
            task.version += 1
        except Exception as e:  # noqa: BLE001 - 后台线程必须兜住一切异常
            task.error = f"分析失败: {e}"
            task.status = "error"
            task.version += 1

    threading.Thread(target=run, daemon=True, name=f"analyze-{task.id}").start()
    return task

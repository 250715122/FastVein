"""进程内共享状态:当前激活项目缓存与全局锁。"""

from __future__ import annotations

import json
from pathlib import Path
from threading import Lock

from .. import store

BASE_DIR = Path(__file__).resolve().parent.parent.parent  # analyzer/
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(exist_ok=True)
JAVA_JAR = BASE_DIR / "java-analyzer" / "target" / "java-analyzer.jar"

lock = Lock()
_cache: dict | None = None


def load_current() -> dict | None:
    """返回当前激活项目的完整分析数据(带进程内缓存)。"""
    global _cache
    if _cache is not None:
        return _cache
    pid = store.get_current_id()
    if pid:
        _cache = store.load_project(pid)
        return _cache
    if store.LEGACY_FILE.exists():
        _cache = json.loads(store.LEGACY_FILE.read_text(encoding="utf-8"))
        return _cache
    return None


def save_current(data: dict, project_id: str | None = None) -> str:
    global _cache
    pid = store.save_project(data, project_id)
    _cache = data
    return pid


def set_cache(data: dict | None) -> None:
    global _cache
    _cache = data

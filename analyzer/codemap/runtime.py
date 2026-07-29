"""运行时路径:开发模式用仓库目录;PyInstaller 冻结模式区分 只读资源 与 可写数据。"""

from __future__ import annotations

import sys
from pathlib import Path

FROZEN = bool(getattr(sys, "frozen", False))


def bundle_dir() -> Path:
    """打包进 exe 的只读资源目录(java-analyzer / ts-analyzer / web-dist)。"""
    if FROZEN:
        return Path(getattr(sys, "_MEIPASS"))  # noqa: B009 - PyInstaller 注入属性
    return Path(__file__).resolve().parent.parent  # analyzer/


def app_dir() -> Path:
    """可写目录(data/ 与 .env):冻结模式放 exe 旁边,数据随程序走。"""
    if FROZEN:
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent  # analyzer/

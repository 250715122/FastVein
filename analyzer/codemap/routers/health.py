"""代码体检报告。"""

from __future__ import annotations

from fastapi import APIRouter, HTTPException

from ..services.coreness_service import get_coreness
from ..services.health_service import build_health_report
from ..services.state import load_current

router = APIRouter(prefix="/api", tags=["health"])


@router.get("/health-report")
def health_report():
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    return build_health_report(data)


@router.get("/coreness")
def coreness():
    data = load_current()
    if data is None:
        raise HTTPException(404, "尚未分析任何项目")
    return get_coreness(data)

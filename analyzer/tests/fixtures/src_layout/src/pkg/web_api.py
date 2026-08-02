"""子路由模块:函数全是 HTTP 入口,项目内没有代码调用方。"""

from fastapi import APIRouter

router = APIRouter(prefix="/api")


@router.get("/ping")
def ping() -> dict:
    return {"ok": True}

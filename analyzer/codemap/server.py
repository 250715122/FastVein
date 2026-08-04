"""FastAPI 应用装配:路由注册、CORS、静态前端托管、启动入口。

启动:uvicorn codemap.server:app --host 127.0.0.1 --port 8765
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles

from . import store
from .routers import ai, analyze, files, graph, health, projects, understanding
from .runtime import FROZEN, bundle_dir

app = FastAPI(title="FastVein")
# 大项目的树/位置索引响应可达数十 MB,gzip 后约 1/8
app.add_middleware(GZipMiddleware, minimum_size=8192)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_methods=["*"],
    allow_headers=["*"],
)

store.migrate_legacy()

app.include_router(analyze.router)
app.include_router(projects.router)
app.include_router(files.router)
app.include_router(ai.router)
app.include_router(health.router)
app.include_router(graph.router)
app.include_router(understanding.router)

# 前端构建产物托管(打包模式必有;开发模式下若 web/dist 存在也可直接用后端访问)
_web_dist = bundle_dir() / "web-dist" if FROZEN else bundle_dir().parent / "web" / "dist"
if _web_dist.is_dir():
    app.mount("/", StaticFiles(directory=str(_web_dist), html=True), name="web")


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)

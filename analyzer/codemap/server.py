"""FastAPI 应用装配:路由注册、CORS、启动入口。

启动:uvicorn codemap.server:app --host 127.0.0.1 --port 8765
"""

from __future__ import annotations

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from . import store
from .routers import ai, analyze, files, health, projects

app = FastAPI(title="codemap")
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


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8765)

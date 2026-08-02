"""FastAPI 装配根:include_router 路由挂载应产生 via=mount 框架边。"""

from fastapi import FastAPI

from src.pkg.web_api import router as web_router

app = FastAPI()
app.include_router(web_router)

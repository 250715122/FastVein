"""Web 入口模块:覆盖 路由装饰器入口识别 场景(FastAPI/Flask 风格)。"""

from pkg.service import create_user


class _FakeApp:
    def get(self, path):
        def deco(fn):
            return fn

        return deco

    def post(self, path):
        def deco(fn):
            return fn

        return deco

    def route(self, path, methods=None):
        def deco(fn):
            return fn

        return deco


app = _FakeApp()


@app.get("/users")
def list_users():
    return []


@app.post("/users")
def add_user(name: str):
    return create_user(name)


@app.route("/health", methods=["GET"])
def health():
    return "ok"

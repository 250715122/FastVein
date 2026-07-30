"""框架隐形边样例:Celery 任务 / Depends 注入 / signal 配对。"""


class _FakeCelery:
    def task(self, fn):
        return fn


app = _FakeCelery()


@app.task
def send_email(to: str) -> None:
    print("send", to)


class _FakeSignal:
    def connect(self, fn) -> None:
        pass

    def send(self, sender) -> None:
        pass


user_saved = _FakeSignal()


def on_user_saved(sender) -> None:
    print("saved", sender)


user_saved.connect(on_user_saved)


def get_db() -> object:
    return object()


def Depends(fn):  # noqa: N802 - 模拟 FastAPI API
    return fn


def endpoint(db=Depends(get_db)) -> None:
    send_email.delay("a@b.c")


def save_user() -> None:
    user_saved.send(None)

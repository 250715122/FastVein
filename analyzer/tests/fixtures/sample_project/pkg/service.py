"""业务服务:覆盖 import/直接调用/类型注解启发式调用 场景。"""

from .models import User


def create_user(name):
    u = User(name)
    u.greet()
    return u


def notify(user: User):
    # 通过类型注解推断的启发式调用
    return user.greet()


def make_default():
    # 无返回类型注解:调用方拿到的类型只有 jedi 能推断
    return create_user("default")


def unused_helper(x):
    # 故意无人调用:体检面板的"疑似死代码"样例
    return x * 2

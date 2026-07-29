"""入口模块:覆盖 跨模块 import 与调用 场景。"""

from pkg.models import User
from pkg.service import create_user, make_default, notify


def main():
    u = create_user("bob")
    notify(u)
    return u


def local_flow():
    """局部变量 = 构造器:靠 AST 局部类型传播解析(默认开启)。"""
    u = User("alice")
    return u.greet()


def jedi_flow():
    """局部变量 = 无注解工厂函数:只有 jedi 深度模式能解析。"""
    worker = make_default()
    return worker.persist()


if __name__ == "__main__":
    main()

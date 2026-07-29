"""入口模块:覆盖 跨模块 import 与调用 场景。"""

from pkg.service import create_user, notify


def main():
    u = create_user("bob")
    notify(u)
    return u


if __name__ == "__main__":
    main()

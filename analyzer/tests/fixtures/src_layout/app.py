"""仓库根运行目录 + src.* 绝对导入(src/ 无 __init__.py,子包有)。"""

from src.pkg.mod import Greeter, hello


def main() -> None:
    print(hello("app"))
    g = Greeter()
    print(g.greet())


def make_greeter_class() -> type:
    # 工厂模式:类作为返回值交出,调用方拿到后再实例化(类引用逃逸)
    return Greeter


if __name__ == "__main__":
    main()

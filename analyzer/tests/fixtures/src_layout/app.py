"""仓库根运行目录 + src.* 绝对导入(src/ 无 __init__.py,子包有)。"""

from src.pkg.mod import Greeter, hello


def main() -> None:
    print(hello("app"))
    g = Greeter()
    print(g.greet())


if __name__ == "__main__":
    main()

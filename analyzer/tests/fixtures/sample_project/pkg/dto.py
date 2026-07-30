"""数据对象样例(schema v4 role/fields 识别用)。"""

from dataclasses import dataclass


@dataclass
class UserDto:
    id: int
    name: str
    email: str = ""


class Plain:
    """普通类,不应识别为数据对象。"""

    def work(self) -> None:
        pass

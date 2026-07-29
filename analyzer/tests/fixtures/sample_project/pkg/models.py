"""数据模型:覆盖 类/继承/方法调用 场景。"""


class Base:
    """基类。"""

    def save(self):
        return "saved"


class User(Base):
    """用户实体。"""

    def __init__(self, name):
        self.name = name

    def greet(self):
        return f"hi {self.name}"

    def persist(self):
        return self.save()

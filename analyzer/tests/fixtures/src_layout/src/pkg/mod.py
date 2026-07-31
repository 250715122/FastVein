def hello(name: str) -> str:
    return f"hello {name}"


class Greeter:
    def greet(self) -> str:
        return hello("world")

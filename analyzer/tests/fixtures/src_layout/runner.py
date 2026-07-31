"""无 __main__ 守卫、顶层裸调 asyncio.run 的脚本 + APScheduler 风格 add_job 注册。"""

import asyncio

from src.pkg.mod import hello


def job_tick() -> None:
    hello("tick")


class FakeScheduler:
    def add_job(self, fn, trigger=None):
        self.fn = fn

    def start(self) -> None:
        pass


_sched = FakeScheduler()


async def main() -> None:
    _sched.add_job(job_tick)
    _sched.start()


asyncio.run(main())

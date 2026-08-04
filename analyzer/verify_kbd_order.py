# -*- coding: utf-8 -*-
"""验证:调用顺序序号、一键全部关闭、收起后 fitView、键盘缩放/平移。"""
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = "http://localhost:5173"
SHOTS = Path(__file__).parent / "shots"
SHOTS.mkdir(exist_ok=True)


def viewport_transform(page) -> str:
    return page.locator(".react-flow__viewport").first.get_attribute("style") or ""


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1680, "height": 950})
        page.goto(BASE)
        page.wait_for_selector(".code-node", timeout=30000)
        page.wait_for_timeout(1500)
        skip = page.get_by_role("button", name="跳过")
        if skip.count() > 0:
            skip.first.click()
            page.wait_for_timeout(400)

        # ---- 1. 调用顺序序号:下钻 DifyUtil.py,选一个多出向调用的函数,边上应出现 ① ----
        page.goto(BASE + "#f=utils/DifyUtil.py")
        page.reload()
        page.wait_for_selector(".code-node", timeout=30000)
        page.wait_for_timeout(2000)
        page.locator(".code-node", has_text="continue_existing_conversation").first.click()
        page.wait_for_timeout(1500)
        body_text = page.locator(".graph-pane").inner_text()
        assert "①" in body_text and "②" in body_text, "未找到调用顺序序号①②"
        print("[ok] 选中函数后出向调用边显示 ①②③ 序号")
        page.screenshot(path=str(SHOTS / "kbd_order.png"))

        # ---- 2. 键盘平移与 Alt 缩放 ----
        page.locator(".react-flow__pane").first.click(position={"x": 60, "y": 400})
        page.wait_for_timeout(300)
        t0 = viewport_transform(page)
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(400)
        t1 = viewport_transform(page)
        assert t0 != t1, "按 → 后视口未平移"
        page.keyboard.press("Alt+ArrowUp")
        page.wait_for_timeout(400)
        t2 = viewport_transform(page)
        assert t1 != t2, "Alt+↑ 后视口未缩放"
        print("[ok] 方向键平移、Alt+↑ 缩放生效")

        # ---- 3. 一键全部关闭 + 收起后自动 fitView ----
        # 打开两个文件:先点内部函数(打开本文件),再点外部边界节点(打开另一文件)
        page.locator(".code-node", has_text="continue_existing_conversation").first.click()
        page.wait_for_timeout(1000)
        ext = page.locator(".code-node.external").first
        assert ext.count() > 0, "没有外部边界节点可点"
        ext.click()
        page.wait_for_timeout(1000)
        # 关掉可能弹出的节点详情/用法抽屉,避免遮挡标签栏
        drawer_close = page.locator(".usage-drawer button", has_text="关闭")
        if drawer_close.count() > 0:
            drawer_close.first.click()
            page.wait_for_timeout(400)
        tabs = page.locator(".file-tab")
        assert tabs.count() >= 2, f"文件标签数不足:{tabs.count()}"
        before = viewport_transform(page)
        page.locator(".tabs-close-all").click()
        page.wait_for_timeout(800)
        assert page.locator(".file-tab").count() == 0, "全部关闭后仍有标签"
        assert page.locator(".splitter.collapsed").count() == 1, "代码区未收起"
        after = viewport_transform(page)
        assert before != after, "收起后图谱未重新适配(viewport 未变)"
        print("[ok] 全部关闭:标签清空、代码区收起、图谱重新居中")
        page.screenshot(path=str(SHOTS / "kbd_closeall.png"))

        browser.close()
        print("全部通过")


if __name__ == "__main__":
    main()

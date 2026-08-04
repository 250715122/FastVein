# -*- coding: utf-8 -*-
"""验证节点形状/色彩改版:顶层(包/文件)、文件下钻(类/函数)、数据视图(圆柱)截图。"""
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = "http://localhost:5173"
SHOTS = Path(__file__).parent / "shots"
SHOTS.mkdir(exist_ok=True)


def main() -> None:
    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page(viewport={"width": 1680, "height": 950})
        page.goto(BASE)
        page.wait_for_selector(".code-node", timeout=30000)
        page.wait_for_timeout(1500)

        # 图例应包含五种节点形状小样
        legend = page.locator(".legend")
        for label in ["包", "文件", "类", "函数", "数据"]:
            assert label in legend.inner_text(), f"图例缺少节点类型:{label}"
        print("[ok] 图例包含五种节点小样")

        page.screenshot(path=str(SHOTS / "shapes_top.png"))
        print("[ok] 顶层截图(文件夹/文档形)")

        # 关闭导读弹窗,避免遮挡
        skip = page.get_by_role("button", name="跳过")
        if skip.count() > 0:
            skip.first.click()
            page.wait_for_timeout(500)

        # 下钻到 chat.py,看类(卡片)与函数(药丸)
        for name in ["src", "ai_custormer_service", "agents", "chat.py"]:
            node = page.locator(".code-node", has_text=name).first
            node.dblclick()
            page.wait_for_timeout(1800)
        page.screenshot(path=str(SHOTS / "shapes_file.png"))
        print("[ok] 文件下钻截图(卡片/药丸形)")

        # 下钻进一个类,节点少 fitView 会放大,便于看清卡片/药丸形状
        page.locator(".code-node.kind-class").first.dblclick()
        page.wait_for_timeout(2000)
        page.screenshot(path=str(SHOTS / "shapes_file_zoom.png"))
        print("[ok] 类内方法放大截图")

        # 直达 models.py:数据对象类应呈圆柱形
        page.goto(BASE + "#f=" + "src/ai_custormer_service/zendesk_client.py")
        page.reload()
        page.wait_for_selector(".code-node", timeout=30000)
        page.wait_for_timeout(2500)
        page.screenshot(path=str(SHOTS / "shapes_models.png"))
        print("[ok] models.py 数据对象圆柱截图")

        # 数据视图:点开一个数据对象,看圆柱形星图
        page.get_by_role("button", name="数据视图").click()
        page.wait_for_timeout(2000)
        page.locator(".data-panel li, .data-list li").first.click()
        page.wait_for_timeout(2500)
        page.screenshot(path=str(SHOTS / "shapes_data.png"))
        print("[ok] 数据视图截图(圆柱形)")

        browser.close()


if __name__ == "__main__":
    main()

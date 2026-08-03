# -*- coding: utf-8 -*-
"""代码内跳转 + 文件边界节点端到端验证:
1. 文件下钻出现灰色外部边界节点,「外部关系」开关可控;
2. 单击外部节点可看代码;
3. 代码区 Ctrl+Click 跳转到定义(跨文件),Shift+F12 打开引用抽屉。
"""

import sys
import urllib.parse

from playwright.sync_api import sync_playwright

WEB = "http://127.0.0.1:5173"
FILE = "src/app/api/v1/webhook/routes.py"
ok = []


def check(name: str, cond: bool) -> None:
    ok.append((name, cond))
    print(("PASS " if cond else "FAIL ") + name)


with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 1680, "height": 950})

    # ---------- 1. 文件下钻:外部边界节点 ----------
    page.goto(f"{WEB}/#f={urllib.parse.quote(FILE, safe='')}")
    page.wait_for_selector(".react-flow__node", timeout=20000)
    page.wait_for_timeout(1500)
    ext = page.locator(".code-node.external")
    check("文件下钻出现外部边界节点", ext.count() >= 1)
    check("外部节点带「外部」角标", page.locator(".external-badge").count() >= 1)
    page.screenshot(path="shots/boundary_on.png")

    # 开关:关掉「外部关系」后外部节点消失
    page.get_by_text("外部关系").click()
    page.wait_for_timeout(800)
    check("关闭开关后外部节点消失", page.locator(".code-node.external").count() == 0)
    page.get_by_text("外部关系").click()
    page.wait_for_timeout(800)
    check("重新打开开关外部节点恢复", page.locator(".code-node.external").count() >= 1)

    # 单击外部节点 → 右侧代码打开对应文件
    first_ext = page.locator(".code-node.external").first
    ext_name = first_ext.locator(".node-name").inner_text()
    first_ext.click()
    page.wait_for_timeout(1200)
    code_path = page.locator(".code-path").inner_text()
    check(f"单击外部节点打开其代码({ext_name})", ext_name in code_path)
    page.screenshot(path="shots/boundary_click_ext.png")

    # ---------- 2. 代码内跳转:Ctrl+Click 跳定义 ----------
    # 打开 routes.py(点击内部节点 handle_webhook)
    page.goto(f"{WEB}/#f={urllib.parse.quote(FILE, safe='')}")
    page.wait_for_selector(".react-flow__node-code:not(:has(.external-badge))", timeout=20000)
    page.wait_for_timeout(1200)
    internal = page.locator(".react-flow__node-code:not(:has(.external-badge))").first
    internal.click()
    page.wait_for_timeout(1500)
    check("打开焦点文件代码", FILE in page.locator(".code-path").inner_text())

    # 在编辑器里定位调用点 "WebhookResponse(" 里词的精确屏幕坐标(Monaco token 不是独立 span,
    # 用 Range API 算子串包围盒),再 Ctrl+Click
    page.wait_for_selector(".view-line", timeout=20000)
    page.wait_for_timeout(2000)
    box = page.evaluate(
        """() => {
      const cands = [...document.querySelectorAll('.view-line span span, .view-line span')]
        .filter(sp => !sp.children.length && (sp.textContent || '').trim() === 'WebhookResponse');
      const sp = cands[cands.length - 1];  // 最后一个 = return 语句的调用点
      if (!sp) return null;
      const rect = sp.getBoundingClientRect();
      return { x: rect.left + rect.width * 0.6, y: rect.top + rect.height / 2 };
    }"""
    )
    check("编辑器内找到调用点词", box is not None)
    page.keyboard.down("Control")
    page.mouse.click(box["x"], box["y"])
    page.keyboard.up("Control")
    page.wait_for_timeout(1500)
    code_path2 = page.locator(".code-path").inner_text()
    check("Ctrl+Click 跳到定义所在文件", "webhook_schemas.py" in code_path2)
    check("跳转后 URL 选中目标节点", "WebhookResponse" in urllib.parse.unquote(page.url))
    page.screenshot(path="shots/jump_def.png")

    # ---------- 3. Shift+F12 查引用 ----------
    # 回到 routes.py 标签
    page.locator(".file-tab", has_text="routes.py").first.click()
    page.wait_for_timeout(1000)
    line = page.locator(".view-line span", has_text="handle_webhook").first
    line.click()
    page.keyboard.press("Shift+F12")
    page.wait_for_selector(".usage-drawer", timeout=8000)
    check("Shift+F12 打开引用抽屉", page.locator(".usage-drawer").count() == 1)
    page.screenshot(path="shots/jump_refs.png")

    browser.close()

failed = [n for n, c in ok if not c]
print(f"\n{len(ok) - len(failed)}/{len(ok)} passed")
sys.exit(1 if failed else 0)

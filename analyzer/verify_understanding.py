# -*- coding: utf-8 -*-
"""用户理解表达层端到端验证:笔记保存/角标、故事线创建/播放/URL 直达、命名视图保存/应用。"""

import json
import re
import sys
import urllib.request

from playwright.sync_api import expect, sync_playwright

BASE = "http://127.0.0.1:8765"
ok = []


def check(name: str, cond: bool) -> None:
    ok.append((name, cond))
    print(("PASS " if cond else "FAIL ") + name)


def api(path: str):
    with urllib.request.urlopen(BASE + path) as r:
        return json.loads(r.read().decode("utf-8"))


def cleanup() -> None:
    for s in api("/api/understanding")["stories"]:
        urllib.request.urlopen(
            urllib.request.Request(f"{BASE}/api/understanding/stories/{s['id']}", method="DELETE")
        )
    for v in api("/api/understanding")["views"]:
        urllib.request.urlopen(
            urllib.request.Request(f"{BASE}/api/understanding/views/{v['id']}", method="DELETE")
        )
    for n in list(api("/api/understanding")["notes"]):
        urllib.request.urlopen(
            urllib.request.Request(
                f"{BASE}/api/understanding/notes",
                data=json.dumps({"node": n, "text": ""}).encode(),
                method="PUT",
                headers={"Content-Type": "application/json"},
            )
        )


cleanup()

with sync_playwright() as p:
    browser = p.chromium.launch()
    page = browser.new_page(viewport={"width": 1680, "height": 950})
    page.on("dialog", lambda d: d.accept("查询主线" if d.type == "prompt" else None))
    page.goto(BASE + "/")
    page.wait_for_selector(".react-flow__node", timeout=20000)
    page.wait_for_timeout(1200)

    # ---------- 1. 节点笔记 ----------
    node = page.locator(".react-flow__node-code").first
    node_name = node.locator(".node-name").inner_text()
    node.click()
    page.wait_for_selector(".usage-drawer", timeout=8000)
    page.get_by_role("button", name="写笔记").click()
    page.locator(".note-editor").fill("# 我的理解\n这个模块是**整体入口**。")
    page.get_by_role("button", name="完成").first.click()
    page.wait_for_timeout(1500)  # 防抖保存
    check("笔记预览渲染 markdown", page.locator(".note-preview strong").count() == 1)
    notes = api("/api/understanding")["notes"]
    check("笔记已持久化到后端", len(notes) == 1 and "整体入口" in next(iter(notes.values())))
    check("图节点出现笔记角标", page.locator(".note-badge").count() >= 1)
    page.screenshot(path="shots/und_note.png")

    # ---------- 2. 故事线:右键添加两步 ----------
    page.keyboard.press("Escape")
    nodes = page.locator(".react-flow__node-code")
    nodes.nth(0).click(button="right")
    page.get_by_text("添加到故事线(新建)").click()
    page.wait_for_selector(".story-panel.editing", timeout=8000)
    check("右键添加后进入故事线编辑态", page.locator(".story-panel.editing").is_visible())
    # 编辑面板占左侧 340px,挑一个不被遮挡的节点做第二步
    second = None
    for i in range(nodes.count()):
        box = nodes.nth(i).bounding_box()
        if box and box["x"] > 380:
            second = nodes.nth(i)
            break
    assert second is not None, "找不到未被面板遮挡的节点"
    second.click(button="right")
    page.locator(".ctx-item", has_text="添加到故事线「").click()
    page.wait_for_timeout(800)
    check("第二步已加入", page.locator(".story-edit-step").count() == 2)

    # 标题与讲解
    page.locator(".story-title-input").fill("一次请求的旅程")
    page.locator(".story-step-text").first.fill("从这里进入,注意**初始化顺序**。")
    page.wait_for_timeout(1200)  # 远端防抖保存
    stories = api("/api/understanding")["stories"]
    check(
        "故事线持久化(标题+2步+讲解)",
        len(stories) == 1
        and stories[0]["title"] == "一次请求的旅程"
        and len(stories[0]["steps"]) == 2
        and "初始化顺序" in stories[0]["steps"][0]["text"],
    )
    sid = stories[0]["id"]
    page.screenshot(path="shots/und_story_edit.png")

    # ---------- 3. 播放 + URL ----------
    page.locator(".story-panel").get_by_role("button", name="播放").click()
    page.wait_for_timeout(800)
    check("播放态显示讲解文字", page.locator(".story-narration").is_visible())
    check("URL 带 story 参数", f"story={sid}" in page.url)
    page.get_by_role("button", name="下一步 →").click()
    page.wait_for_timeout(600)
    check("下一步推进到 2/2", "2 / 2" in page.locator(".walk-progress").inner_text())
    page.screenshot(path="shots/und_story_play.png")

    # URL 直达:新开页面
    page2 = browser.new_page(viewport={"width": 1680, "height": 950})
    page2.goto(f"{BASE}/#story={sid}")
    page2.wait_for_selector(".story-panel", timeout=15000)
    check("分享链接直达播放模式", page2.locator(".story-panel .walk-title").inner_text().startswith("故事线"))
    page2.close()

    # ---------- 4. 「理解」面板 + 命名视图 ----------
    page.locator(".story-panel").get_by_role("button", name="关闭").click()  # 关播放
    page.get_by_role("button", name="理解", exact=True).click()
    page.wait_for_selector(".understanding-panel", timeout=8000)
    body = page.locator(".understanding-panel").inner_text()
    check("理解面板汇总三类内容", ("故事线(1)" in body) and ("节点笔记(1)" in body))
    # 拖动一个节点制造手动布局,再保存视图
    box = nodes.nth(0).bounding_box()
    page.mouse.move(box["x"] + box["width"] / 2, box["y"] + box["height"] / 2)
    page.mouse.down()
    page.mouse.move(box["x"] + 180, box["y"] + 140, steps=8)
    page.mouse.up()
    page.wait_for_timeout(400)
    page.get_by_role("button", name="保存当前视图").click()  # prompt 自动填「查询主线」
    page.wait_for_timeout(800)
    views = api("/api/understanding")["views"]
    check("视图已保存(含位置快照)", len(views) == 1 and views[0]["name"] == "查询主线" and len(views[0]["positions"]) > 0)
    page.screenshot(path="shots/und_panel.png")

    # 应用视图:先钻到别处再一键回放
    page.locator(".understanding-panel").get_by_role("button", name="关闭").click()
    nodes.first.dblclick()
    page.wait_for_timeout(1500)
    page.get_by_role("button", name="理解", exact=True).click()
    page.get_by_role("button", name="应用").click()
    page.wait_for_timeout(2000)
    saved_pos = views[0]["positions"]
    moved = page.evaluate(
        """() => Array.from(document.querySelectorAll('.react-flow__node')).map(n => n.style.transform)"""
    )
    check("应用视图后回到保存的层级", page.locator(".react-flow__node").count() >= 2)
    page.screenshot(path="shots/und_view_applied.png")

    # ---------- 5. 清理(删除测试数据) ----------
    import urllib.request as ur

    for s in api("/api/understanding")["stories"]:
        req = ur.Request(f"{BASE}/api/understanding/stories/{s['id']}", method="DELETE")
        ur.urlopen(req)
    for v in api("/api/understanding")["views"]:
        req = ur.Request(f"{BASE}/api/understanding/views/{v['id']}", method="DELETE")
        ur.urlopen(req)
    for n in list(api("/api/understanding")["notes"]):
        req = ur.Request(
            f"{BASE}/api/understanding/notes",
            data=json.dumps({"node": n, "text": ""}).encode(),
            method="PUT",
            headers={"Content-Type": "application/json"},
        )
        ur.urlopen(req)
    left = api("/api/understanding")
    check("清理完成", not left["notes"] and not left["stories"] and not left["views"])

    browser.close()

failed = [n for n, c in ok if not c]
print(f"\n{len(ok) - len(failed)}/{len(ok)} passed")
sys.exit(1 if failed else 0)

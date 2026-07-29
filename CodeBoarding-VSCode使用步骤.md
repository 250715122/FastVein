# CodeBoarding 在 VS Code 中的使用步骤

> 目标：在 VS Code（或 Cursor）里以**交互式架构图**的方式查看 CodeBoarding 的分析结果，支持点击节点逐层下钻、跳转到源码。

---

## 0. 背景与当前环境

CodeBoarding 的产物是 `<仓库>/.codeboarding/analysis.json`（一份**数据**，不是图片）。
VS Code 里看到的交互式架构图，是由 **CodeBoarding 扩展**读取这份 `analysis.json` 渲染出来的——**扩展 = 渲染器**。

已部署/已完成的内容：

| 项 | 值 |
|---|---|
| 分析服务器 | `gt@192.168.56.101`（Ubuntu 22.04） |
| CodeBoarding 安装目录 | `/opt/CodeBoarding` |
| 包管理器 uv | `~/.local/bin/uv` |
| 已分析的仓库 | `/home/gt/zendesk-ai-customer-service` |
| 分析结果 | `/home/gt/zendesk-ai-customer-service/.codeboarding/analysis.json` |
| LLM 配置 | `~/.codeboarding/config.toml`（OpenAI，已配好） |

因为**仓库和分析结果都在远程服务器上**，有两种看法：
- **方法 A：Remote-SSH 直接连服务器看**（推荐，零拷贝，源码/结果都在服务器现成的）
- **方法 B：把仓库拷到本地再看**

---

## 安装扩展（两种编辑器二选一）

- **VS Code**：扩展市场搜索 `CodeBoarding`，或访问
  https://marketplace.visualstudio.com/items?itemName=Codeboarding.codeboarding
- **Cursor / Windsurf 等**：用 Open VSX（Cursor 默认用这个市场）：
  https://open-vsx.org/extension/CodeBoarding/codeboarding

> 仅“查看”已有的 `analysis.json` 时，**不需要**给扩展单独配 API Key。
> 只有当你想让扩展**自己重新跑分析**时，才需要在扩展设置里填它的 Key（默认用 Google Gemini）。

---

## 方法 A：Remote-SSH 连服务器查看（推荐）

1. 在 VS Code 装 **Remote - SSH** 扩展（Cursor 同样在 Open VSX 里有）。
2. 左下角绿色 `><` 按钮 → `Connect to Host...` → 输入 `gt@192.168.56.101` → 连接。
   （本机已能 `ssh gt@192.168.56.101`，所以可直接连。）
3. 连上后的远程窗口里：`File → Open Folder...` → 选 `/home/gt/zendesk-ai-customer-service`。
4. **在远程端安装 CodeBoarding 扩展**：扩展面板里找到 CodeBoarding，点 **Install in SSH: 192.168.56.101**
   （Remote-SSH 模式下，扩展必须装在“远程”一侧才能读到远程的文件）。
5. 打开命令面板 `Ctrl+Shift+P` → 运行 CodeBoarding 的显示命令（如 `CodeBoarding: Open / Show Diagram`），
   或点状态栏/侧边栏的 CodeBoarding 图标。它会自动读取 `.codeboarding/analysis.json` 并画出架构图。
6. 在图上：
   - **点击组件节点** → 下钻到该组件的子图（前提是分析做了多层，见“下钻深度”一节）。
   - **点击节点上的源码链接** → 跳到对应 `文件:行号`（结果里每个节点都带源码位置）。

---

## 方法 B：把仓库拷到本地查看

1. 在本机 PowerShell 拷贝整个仓库（含 `.codeboarding/`，源码也要在本地才能跳转）：

```powershell
scp -r gt@192.168.56.101:/home/gt/zendesk-ai-customer-service "d:\tools\git\zendesk-ai-customer-service"
```

2. VS Code `Open Folder` 打开 `d:\tools\git\zendesk-ai-customer-service`。
3. 本地安装 CodeBoarding 扩展（见上文）。
4. `Ctrl+Shift+P` 运行 CodeBoarding 显示命令，扩展读取本地 `.codeboarding/analysis.json` 渲染架构图。

---

## 下钻深度（很重要）

当前结果是用默认 `--depth-level 1` 生成的，**只到顶层 9 个组件这一层**，点进组件不一定有更深的子图。
想要你设想的“逐层下钻子图”，需要在服务器重跑更深的分析：

```bash
ssh gt@192.168.56.101
cd /opt/CodeBoarding
~/.local/bin/uv run python main.py full --local /home/gt/zendesk-ai-customer-service --depth-level 2
```

重跑后 `analysis.json` 会包含更多层级，扩展里就能层层点进去。
（`--force` 可强制忽略缓存全量重算。）

---

## 常用命令速查（在服务器上执行）

```bash
# 进入工具目录
cd /opt/CodeBoarding

# 分析某个本地仓库（结果写到该仓库的 .codeboarding/）
~/.local/bin/uv run python main.py full --local /要分析的/仓库路径

# 加大下钻深度
~/.local/bin/uv run python main.py full --local /路径 --depth-level 2

# 只重算改动部分（增量）
~/.local/bin/uv run python main.py incremental --local /路径

# 只更新某一个组件（按组件 ID）
~/.local/bin/uv run python main.py partial --local /路径 --component-id "1.2"

# 直接分析远程仓库（会先 clone 到当前目录）
~/.local/bin/uv run python main.py full https://github.com/用户/仓库
```

---

## 常见问题

- **打开 `analysis.json` 只看到一堆文本？**
  那是数据文件，本身不是图。必须装 CodeBoarding 扩展、用它的“显示图”命令来渲染。

- **扩展提示分析结果 outdated / 过期？**
  说明代码比 `analysis.json` 新。只想看旧图可忽略；想更新就在服务器重跑 `full` 或 `incremental`。

- **点击节点不能跳源码 / 没有子图？**
  确认源码和 `.codeboarding/` 在同一处（方法 A 在远程、方法 B 都在本地）；子图需要 `--depth-level 2` 及以上。

- **Java 项目**：扩展要求本机装 Java 21+（本仓库是 Python，无需）。

---

## 本次分析结果概览（zendesk-ai-customer-service）

静态分析：75 个 Python 文件、约 7896 个符号、606 节点 / 732 边。
LLM 聚类出 **9 个顶层组件**：

1. Message Processing（消息处理，核心）
2. Notification and Rating（通知与会话评分）
3. Dify and Redis Utilities（Dify API 与 Redis）
4. Configuration and Initialization（配置与初始化）
5. AI and Classification Services（AI/分类服务）
6. Order and Logistics Tracking（订单与物流跟踪）
7. Switchboard Management（Switchboard 集成管理）
8. Email and Service Management（邮件服务管理）
9. Miscellaneous Utilities（杂项工具）

每个组件都带 `key_entities`，精确到 `文件:起止行`（例：`service/livechat/MessageHandle.py:349-435`），即“节点跳代码入口”所需的信息。

# CodeMap - 源码可视化解读工具

以**静态分析为骨架**的源码可视化工具:指定一个仓库(支持 **Python / Java**),得到可逐层下钻的代码结构地图(结构/依赖/调用),左图右码双向联动;大模型只作轻量辅助(总览讲解 + 功能入口识别),细致解读由用户圈选后按需触发。设计详见 [设计方案.md](设计方案.md),操作说明详见 [使用手册.md](使用手册.md)。

## 目录

```
analyzer/                Python 后端:静态分析引擎 + FastAPI 服务 + LLM 轻量层
analyzer/java-analyzer/  Java 分析器(JavaParser + SymbolSolver,Maven 构建)
web/                     前端:Vite + React + React Flow + ELK.js + Monaco Editor
```

## 环境要求

- Python 3.12+(依赖:`pip install -r analyzer/requirements.txt`)
- Node.js 18+(`cd web && npm install`)
- 分析 Java 项目时:JDK 21 + Maven(构建一次分析器:`cd analyzer/java-analyzer && mvn package`)
- AI 功能:在 `analyzer/.env` 配置 `OPENAI_API_KEY`(可选 `OPENAI_MODEL`,默认 gpt-4o-mini;`OPENAI_BASE_URL` 支持兼容接口)

## 启动

```powershell
# 1. 后端(端口 8765)
cd analyzer
python -m uvicorn codemap.server:app --port 8765

# 2. 前端(端口 5173)
cd web
npm run dev
```

浏览器打开 http://localhost:5173 ,首页输入**本地仓库路径**或 **Git 仓库地址**开始分析(自动识别 Python / Java 项目)。

也可以用命令行直接产出 analysis.json:

```powershell
cd analyzer
python -m codemap.cli D:\repos\某个项目 -o data\analysis.json
```

## 使用

- **单击**图谱节点:右侧 Monaco 打开所在完整文件并高亮该节点的起止行;
- **双击**节点:下钻进入内部(面包屑可返回任意上层),深度随代码真实结构(包 → 模块 → 类 → 函数);
- **点击代码**任意行:反查最内层节点,图谱自动切层并选中(码 → 图 反向联动);
- **调用链视图**:选中节点后点「看调用链」,BFS 展开从该入口出发的调用树(可调深度 1–6);
- **过滤栏**:隐藏 test/docs、边类型开关、仅相关边(ego)、隐藏启发式边;
- **多项目缓存**:顶栏下拉切换已分析项目;源码变更时顶部黄条提示「增量刷新」;
- 边类型:实线 = 调用、灰虚线 = 导入、紫线 = 继承、点线 = 启发式调用(置信度较低);
- 顶栏搜索框可按名称定位任意类/函数/模块;
- **在 IDEA 中打开**(预留功能):通过 IDEA 内置 REST(端口 63342)定位到文件行号,需 IDEA 正在运行。

## AI 功能(按需、低依赖)

- **AI 总览**(顶栏按钮):LLM 只读**签名与依赖骨架**(不读实现体),生成中文架构讲解 + 功能入口清单;入口可点击直接跳到对应节点。结果缓存在分析产物里,重复打开不再计费,可手动"重新生成"。
- **AI 解读节点**(选中图节点后出现):只把该节点的代码(大节点则只给内部骨架)交给 LLM 解读。
- **AI 解读选中**(在代码里圈选若干行后出现):只解读圈选的这一段。
- 所有解读结果按范围缓存;不点按钮就不会有任何 LLM 调用。

## 路线图(见设计方案第 7 节)

- [x] 阶段一:设计文档
- [x] 阶段二:Python 静态管线 + Web 查看器(下钻/聚合边/双向联动)
- [x] 阶段三:Java 分析器(JavaParser + SymbolSolver CLI)
- [x] 阶段四:轻量 LLM 层(功能入口识别 + 总览讲解)+ 圈选按需 AI 解读
- [x] 增强:调用链视图、过滤聚焦、多项目缓存、增量/过期检测、Java classpath、Python 边置信度
- [ ] 阶段五:GitHub 地址异步分析队列、搜索增强
- [ ] 预留:IntelliJ IDEA 深度集成(当前仅保留 63342 跳转按钮)

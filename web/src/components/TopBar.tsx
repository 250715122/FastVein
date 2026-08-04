import { useMemo, useState } from "react";
import { kindIcon, kindLabel, pathFromRoot, searchNodes } from "../model";
import { useAppStore } from "../store/appStore";
import type { TreeNode } from "../types";

export default function TopBar() {
  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const mode = useAppStore((s) => s.mode);
  const focusId = useAppStore((s) => s.focusId);
  const selectedId = useAppStore((s) => s.selectedId);
  const query = useAppStore((s) => s.query);
  const projects = useAppStore((s) => s.projects);

  const setQuery = useAppStore((s) => s.setQuery);
  const setMode = useAppStore((s) => s.setMode);
  const setFocusId = useAppStore((s) => s.setFocusId);
  const gotoNode = useAppStore((s) => s.gotoNode);
  const switchProject = useAppStore((s) => s.switchProject);
  const startNewProject = useAppStore((s) => s.startNewProject);
  const openOverview = useAppStore((s) => s.openOverview);
  const openExplain = useAppStore((s) => s.openExplain);
  const openUsages = useAppStore((s) => s.openUsages);
  const toggleEntryPanel = useAppStore((s) => s.toggleEntryPanel);
  const toggleHealthPanel = useAppStore((s) => s.toggleHealthPanel);
  const toggleUnderstandingPanel = useAppStore((s) => s.toggleUnderstandingPanel);
  const understandingOpen = useAppStore((s) => s.understandingOpen);
  const canBack = useAppStore((s) => s.past.length > 0);
  const canForward = useAppStore((s) => s.future.length > 0);
  const goBack = useAppStore((s) => s.goBack);
  const goForward = useAppStore((s) => s.goForward);

  const breadcrumb = useMemo(
    () => (idx && mode === "structure" ? pathFromRoot(focusId, idx) : []),
    [idx, focusId, mode],
  );

  const recentNodeIds = useAppStore((s) => s.recentNodeIds);
  const toggleSidebar = useAppStore((s) => s.toggleSidebar);
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const annotating = useAppStore((s) => s.annotating);
  const moduleNotes = useAppStore((s) => s.moduleNotes);
  const annotateModules = useAppStore((s) => s.annotateModules);
  const startTour = useAppStore((s) => s.startTour);
  const hasNotes = Object.keys(moduleNotes).length > 0;

  // 命中按类型分组展示:类 / 函数 / 模块 / 包
  const searchGroups = useMemo(() => {
    if (!idx) return [];
    const hits = searchNodes(idx, query, recentNodeIds);
    const order: TreeNode["kind"][] = ["class", "function", "module", "package"];
    return order
      .map((kind) => ({ kind, nodes: hits.filter((h) => h.node.kind === kind).map((h) => h.node) }))
      .filter((g) => g.nodes.length > 0);
  }, [idx, query, recentNodeIds]);

  // 键盘导航:↑↓ 在展平的命中列表里移动,Enter 跳转,Esc 清空
  const flatHits = useMemo(() => searchGroups.flatMap((g) => g.nodes), [searchGroups]);
  const [activeIdx, setActiveIdx] = useState(-1);
  const activeId = activeIdx >= 0 ? flatHits[activeIdx]?.id : undefined;
  const onSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (flatHits.length === 0) {
      if (e.key === "Escape") setQuery("");
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, flatHits.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = flatHits[activeIdx] ?? flatHits[0];
      if (target) gotoNode(target);
      setActiveIdx(-1);
    } else if (e.key === "Escape") {
      setQuery("");
      setActiveIdx(-1);
    }
  };

  // 深层级面包屑折叠成 首层 / … / 最后两层,点 … 展开当前层完整路径
  const [crumbsExpandKey, setCrumbsExpandKey] = useState("");
  const crumbs: (TreeNode | null)[] =
    breadcrumb.length > 4 && crumbsExpandKey !== focusId
      ? [breadcrumb[0], null, ...breadcrumb.slice(-2)]
      : breadcrumb;

  if (!analysis) return null;
  const selectedNode = selectedId ? idx?.nodeMap.get(selectedId) : null;

  return (
    <header className="topbar">
      <span className="brand" title="迅脉:快速理清代码脉络">
        FastVein
      </span>
      <div className="nav-history">
        <button className="btn" disabled={!canBack} onClick={goBack} title="后退 (Alt+←)">
          ←
        </button>
        <button className="btn" disabled={!canForward} onClick={goForward} title="前进 (Alt+→)">
          →
        </button>
      </div>
      <select
        className="project-select"
        value={analysis.project.id ?? ""}
        onChange={(e) => {
          if (e.target.value) void switchProject(e.target.value);
        }}
        title="切换已缓存的项目"
      >
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name} ({p.language})
          </option>
        ))}
        {!projects.find((p) => p.id === analysis.project.id) && (
          <option value={analysis.project.id ?? ""}>{analysis.project.name}</option>
        )}
      </select>
      <button className="btn" onClick={startNewProject} title="分析新项目">
        + 新项目
      </button>
      <button
        className={`btn${sidebarOpen ? " active" : ""}`}
        onClick={toggleSidebar}
        title="IDE 式项目结构树,与图联动"
      >
        结构树
      </button>

      {mode === "structure" && (
        <nav className="breadcrumb">
          {crumbs.map((n, i) => (
            <span key={n ? n.id : "crumb-more"}>
              {i > 0 && <span className="crumb-sep">/</span>}
              {n ? (
                <button
                  className={`crumb${n.id === focusId ? " current" : ""}`}
                  onClick={() => setFocusId(n.id)}
                  title={moduleNotes[n.id] ? `${n.name} — ${moduleNotes[n.id].text}` : n.name}
                >
                  {n.name}
                </button>
              ) : (
                <button
                  className="crumb crumb-more"
                  title="展开完整路径"
                  onClick={() => setCrumbsExpandKey(focusId)}
                >
                  …
                </button>
              )}
            </span>
          ))}
        </nav>
      )}
      {mode === "callchain" && (
        <span className="breadcrumb callchain-label">
          调用链 · 从 <code>{selectedId?.split("::").pop() ?? "?"}</code> 出发
          <button className="btn" onClick={() => setMode("structure")}>
            返回结构
          </button>
        </span>
      )}

      <div className="search-box">
        <input
          placeholder="搜索类 / 函数 / 模块…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIdx(-1);
          }}
          onKeyDown={onSearchKeyDown}
        />
        {searchGroups.length > 0 && (
          <ul className="search-results">
            {searchGroups.map((g) => (
              <li key={g.kind} className="sr-group">
                <div className="sr-group-head">{kindLabel(g.kind)}</div>
                <ul>
                  {g.nodes.map((n) => (
                    <li
                      key={n.id}
                      className={n.id === activeId ? "active" : undefined}
                      ref={
                        n.id === activeId
                          ? (el) => el?.scrollIntoView({ block: "nearest" })
                          : undefined
                      }
                      onMouseDown={() => gotoNode(n)}
                    >
                      <span className={`node-icon kind-${n.kind}`}>{kindIcon(n.kind)}</span>
                      <span className="sr-name">{n.name}</span>
                      <span className="sr-path">{n.id}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
      <button
        className="btn"
        onClick={startTour}
        title="四步导读:概况 → 核心模块 → 入口 → 场景走读"
      >
        导读
      </button>
      <button className="btn" onClick={toggleEntryPanel} title="静态识别的框架入口与 AI 推断入口">
        入口清单
      </button>
      <button className="btn" onClick={toggleHealthPanel} title="死代码 / 循环依赖 / 超大节点">
        代码体检
      </button>
      <button
        className={`btn${understandingOpen ? " active" : ""}`}
        onClick={toggleUnderstandingPanel}
        title="沉淀你的理解:节点笔记 / 故事线走读 / 命名视图"
      >
        理解
      </button>
      <button className="btn ai" onClick={() => openOverview(false)}>
        AI 总览
      </button>
      <button
        className="btn ai"
        disabled={annotating}
        onClick={() => void annotateModules(hasNotes)}
        title="一次 LLM 调用为前两层模块生成一句话业务概念,双击节点副标题可人工改写"
      >
        {annotating ? "标注中…" : hasNotes ? "重新标注" : "标注概念"}
      </button>
      {selectedNode && (
        <>
          <button
            className="btn"
            onClick={() => setMode("callchain")}
            title="查看从该节点出发的调用链"
          >
            看调用链
          </button>
          <button
            className="btn"
            onClick={() => openUsages(selectedNode.id)}
            title="查找用法:列出谁调用/继承/导入了该节点(含其内部方法),按被调方法分组"
          >
            用法
          </button>
          <button
            className="btn ai"
            onClick={() =>
              openExplain({ node_id: selectedNode.id }, `AI 解读:${selectedNode.name}`)
            }
          >
            AI 解读节点
          </button>
        </>
      )}
      <span className="stats">
        {analysis.project.stats.files} 文件 · {analysis.project.stats.nodes} 节点 ·{" "}
        {analysis.project.stats.edges} 边
      </span>
    </header>
  );
}

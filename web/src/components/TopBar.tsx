import { useMemo } from "react";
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
  const toggleEntryPanel = useAppStore((s) => s.toggleEntryPanel);
  const toggleHealthPanel = useAppStore((s) => s.toggleHealthPanel);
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

  // 命中按类型分组展示:类 / 函数 / 模块 / 包
  const searchGroups = useMemo(() => {
    if (!idx) return [];
    const hits = searchNodes(idx, query, recentNodeIds);
    const order: TreeNode["kind"][] = ["class", "function", "module", "package"];
    return order
      .map((kind) => ({ kind, nodes: hits.filter((h) => h.node.kind === kind).map((h) => h.node) }))
      .filter((g) => g.nodes.length > 0);
  }, [idx, query, recentNodeIds]);

  if (!analysis) return null;
  const selectedNode = selectedId ? idx?.nodeMap.get(selectedId) : null;

  return (
    <header className="topbar">
      <span className="brand">CodeMap</span>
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
          {breadcrumb.map((n, i) => (
            <span key={n.id}>
              {i > 0 && <span className="crumb-sep">/</span>}
              <button
                className={`crumb${n.id === focusId ? " current" : ""}`}
                onClick={() => setFocusId(n.id)}
              >
                {n.name}
              </button>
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
          onChange={(e) => setQuery(e.target.value)}
        />
        {searchGroups.length > 0 && (
          <ul className="search-results">
            {searchGroups.map((g) => (
              <li key={g.kind} className="sr-group">
                <div className="sr-group-head">{kindLabel(g.kind)}</div>
                <ul>
                  {g.nodes.map((n) => (
                    <li key={n.id} onMouseDown={() => gotoNode(n)}>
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
      <button className="btn" onClick={toggleEntryPanel} title="静态识别的框架入口与 AI 推断入口">
        入口清单
      </button>
      <button className="btn" onClick={toggleHealthPanel} title="死代码 / 循环依赖 / 超大节点">
        代码体检
      </button>
      <button className="btn ai" onClick={() => openOverview(false)}>
        AI 总览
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

import { useEffect, useMemo, useRef, useState } from "react";
import AiDrawer from "./ai/AiDrawer";
import CodePanel from "./code/CodePanel";
import EntryDrawer from "./components/EntryDrawer";
import HealthDrawer from "./components/HealthDrawer";
import Landing from "./components/Landing";
import StaleBanner from "./components/StaleBanner";
import TopBar from "./components/TopBar";
import FilterBar from "./graph/FilterBar";
import GraphPanel from "./graph/GraphPanel";
import { computeView } from "./model";
import { useAppStore } from "./store/appStore";
import type { TreeNode } from "./types";

export default function App() {
  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const loading = useAppStore((s) => s.loading);
  const error = useAppStore((s) => s.error);
  const focusId = useAppStore((s) => s.focusId);
  const selectedId = useAppStore((s) => s.selectedId);
  const file = useAppStore((s) => s.file);
  const highlight = useAppStore((s) => s.highlight);
  const mode = useAppStore((s) => s.mode);
  const filters = useAppStore((s) => s.filters);
  const expandedIds = useAppStore((s) => s.expandedIds);

  const init = useAppStore((s) => s.init);
  const selectNode = useAppStore((s) => s.selectNode);
  const drillNode = useAppStore((s) => s.drillNode);
  const toggleExpand = useAppStore((s) => s.toggleExpand);
  const lineClick = useAppStore((s) => s.lineClick);
  const openExplain = useAppStore((s) => s.openExplain);

  const [leftPct, setLeftPct] = useState(55);
  const dragging = useRef(false);

  useEffect(() => {
    void init();
  }, [init]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey) return;
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        useAppStore.getState().goBack();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        useAppStore.getState().goForward();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!dragging.current) return;
      setLeftPct(Math.min(80, Math.max(25, (e.clientX / window.innerWidth) * 100)));
    };
    const up = () => {
      dragging.current = false;
      document.body.style.cursor = "";
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
    return () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
    };
  }, []);

  const view = useMemo(() => {
    if (!analysis || !idx)
      return {
        nodes: [] as TreeNode[],
        edges: [],
        expandedChildren: new Map<string, TreeNode[]>(),
      };
    return computeView(analysis, idx, focusId, selectedId, mode, filters, expandedIds);
  }, [analysis, idx, focusId, selectedId, mode, filters, expandedIds]);

  if (loading) return <div className="center-page">加载中…</div>;
  if (error && !analysis) return <div className="center-page error">{error}</div>;
  if (!analysis) return <Landing />;

  return (
    <div className="app">
      <TopBar />
      <StaleBanner />
      <FilterBar viewNodes={view.nodes} viewEdges={view.edges} />

      <div className="main">
        <div className="graph-pane" style={{ width: `${leftPct}%` }}>
          {mode === "callchain" && !selectedId ? (
            <div className="code-empty">
              <p>请先在结构视图中选中一个节点,再看调用链</p>
            </div>
          ) : view.nodes.length === 0 ? (
            <div className="code-empty">
              <p>当前过滤条件下无节点可显示</p>
            </div>
          ) : (
            <GraphPanel
              levelNodes={view.nodes}
              levelEdges={view.edges}
              expandedChildren={view.expandedChildren}
              selectedId={selectedId}
              onSelect={selectNode}
              onDrill={drillNode}
              onToggleExpand={toggleExpand}
            />
          )}
          <div className="legend">
            <span>
              <i className="line call" /> 调用
            </span>
            <span>
              <i className="line import" /> 导入
            </span>
            <span>
              <i className="line inherit" /> 继承
            </span>
            <span>
              <i className="line heuristic" /> 启发式
            </span>
            <span className="hint">
              {mode === "callchain" ? "单击看代码" : "单击看代码 · 双击下钻"}
            </span>
          </div>
        </div>
        <div
          className="splitter"
          onMouseDown={() => {
            dragging.current = true;
            document.body.style.cursor = "col-resize";
          }}
        />
        <div className="code-pane" style={{ width: `${100 - leftPct}%` }}>
          <CodePanel
            file={file}
            highlight={highlight}
            onLineClick={lineClick}
            onExplainRange={(path, start, end) =>
              openExplain(
                { path, start_line: start, end_line: end },
                `AI 解读:${path.split("/").pop()} L${start}-${end}`,
              )
            }
          />
        </div>
      </div>
      <AiDrawer />
      <EntryDrawer />
      <HealthDrawer />
    </div>
  );
}

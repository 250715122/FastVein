import { useEffect, useMemo, useRef, useState } from "react";
import AiDrawer from "./ai/AiDrawer";
import CodePanel from "./code/CodePanel";
import ContextMenu from "./components/ContextMenu";
import EdgeDrawer from "./components/EdgeDrawer";
import EntryDrawer from "./components/EntryDrawer";
import HealthDrawer from "./components/HealthDrawer";
import Landing from "./components/Landing";
import PathBar from "./components/PathBar";
import StaleBanner from "./components/StaleBanner";
import StoryPanel from "./components/StoryPanel";
import TopBar from "./components/TopBar";
import UnderstandingPanel from "./components/UnderstandingPanel";
import TourGuide from "./components/TourGuide";
import TreeSidebar from "./components/TreeSidebar";
import UsageDrawer from "./components/UsageDrawer";
import WalkPanel from "./components/WalkPanel";
import DataPanel from "./components/DataPanel";
import FilterBar from "./graph/FilterBar";
import GraphPanel from "./graph/GraphPanel";
import { fetchBoundary, fetchEgo, fetchGraphPath, type BoundaryResponse } from "./api";
import {
  aggregateLeafEdges,
  ancestorUnderFocus,
  applyEdgeLod,
  applyLazyFilters,
  computeCallOrder,
  computeView,
  focusKeepSet,
  encodeFilters,
  filterEdgeTypes,
  findPath,
  isFileLevelFocus,
  lazyToAggEdges,
  type PathResult,
} from "./model";
import { useAppStore } from "./store/appStore";
import type { RawEdge, TreeNode } from "./types";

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

  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const pathFrom = useAppStore((s) => s.pathFrom);
  const pathTo = useAppStore((s) => s.pathTo);
  const pulse = useAppStore((s) => s.pulse);
  const coreness = useAppStore((s) => s.coreness);
  const init = useAppStore((s) => s.init);
  const selectNode = useAppStore((s) => s.selectNode);
  const drillNode = useAppStore((s) => s.drillNode);
  const toggleExpand = useAppStore((s) => s.toggleExpand);
  const lineClick = useAppStore((s) => s.lineClick);
  const openExplain = useAppStore((s) => s.openExplain);
  const openEdgeDetail = useAppStore((s) => s.openEdgeDetail);
  const openCtxMenu = useAppStore((s) => s.openCtxMenu);
  const pathBetween = useAppStore((s) => s.pathBetween);
  const setFilters = useAppStore((s) => s.setFilters);
  const clearSelection = useAppStore((s) => s.clearSelection);

  const [leftPct, setLeftPct] = useState(() => {
    const saved = Number(localStorage.getItem("codemap.leftPct"));
    return Number.isFinite(saved) && saved >= 15 && saved <= 92 ? saved : 55;
  });
  const codeCollapsed = useAppStore((s) => s.codeCollapsed);
  const setCodeCollapsed = useAppStore((s) => s.setCodeCollapsed);
  const dragging = useRef(false);

  // 分栏比例记忆:下次打开保持用户习惯的布局
  useEffect(() => {
    try {
      localStorage.setItem("codemap.leftPct", String(Math.round(leftPct)));
    } catch {
      /* 忽略写入失败 */
    }
  }, [leftPct]);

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
      setLeftPct(Math.min(92, Math.max(15, (e.clientX / window.innerWidth) * 100)));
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

  const lazy = analysis?.lazy === true;
  const lazyEdges = useAppStore((s) => s.lazyEdges);
  const refreshLazyEdges = useAppStore((s) => s.refreshLazyEdges);

  // 懒加载模式:焦点/展开变化时向服务端拉当前层聚合边
  useEffect(() => {
    if (lazy && (mode === "structure" || mode === "data")) void refreshLazyEdges();
  }, [lazy, mode, focusId, expandedIds, refreshLazyEdges]);

  // 懒加载模式:文件/类焦点时拉外部边界(带 key 缓存,渲染时按 key 匹配)
  const boundaryKey = (() => {
    if (!lazy || mode !== "structure" || !filters.showExternal || !idx) return null;
    const f = idx.nodeMap.get(focusId);
    return f && isFileLevelFocus(f) ? focusId : null;
  })();
  const [boundaryState, setBoundaryState] = useState<{
    key: string;
    data: BoundaryResponse;
  } | null>(null);
  useEffect(() => {
    if (!boundaryKey) return;
    let alive = true;
    fetchBoundary(boundaryKey)
      .then((data) => {
        if (alive) setBoundaryState({ key: boundaryKey, data });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [boundaryKey]);
  const boundaryData = boundaryKey && boundaryState?.key === boundaryKey ? boundaryState.data : null;

  // 懒加载模式:调用链走服务端 ego BFS(叶级边回来后本地聚合)。
  // 结果带请求 key 缓存,渲染时按 key 匹配,避免在 effect 里同步清 state
  const egoKey =
    lazy && mode === "callchain" && selectedId
      ? `${selectedId}|${filters.callDepth}|${filters.chainDirection}`
      : null;
  const [egoState, setEgoState] = useState<{
    key: string;
    data: { nodes: string[]; edges: RawEdge[] };
  } | null>(null);
  useEffect(() => {
    if (!egoKey || !selectedId) return;
    let alive = true;
    fetchEgo(selectedId, filters.callDepth, filters.chainDirection)
      .then((r) => alive && setEgoState({ key: egoKey, data: r }))
      .catch(() => alive && setEgoState({ key: egoKey, data: { nodes: [], edges: [] } }));
    return () => {
      alive = false;
    };
  }, [egoKey, selectedId, filters.callDepth, filters.chainDirection]);
  const egoData = egoKey && egoState?.key === egoKey ? egoState.data : null;

  // 懒加载模式:路径查询走服务端 BFS
  const pathKey = lazy && mode === "path" && pathFrom && pathTo ? `${pathFrom}|${pathTo}` : null;
  const [pathState, setPathState] = useState<{ key: string; data: PathResult | null } | null>(null);
  useEffect(() => {
    if (!pathKey || !pathFrom || !pathTo || !idx) return;
    let alive = true;
    fetchGraphPath(pathFrom, pathTo)
      .then((r) => {
        if (!alive) return;
        if (r.edges === null) {
          setPathState({ key: pathKey, data: null });
          return;
        }
        const nodeIds = new Set<string>();
        for (const e of r.edges) {
          nodeIds.add(e.source);
          nodeIds.add(e.target);
        }
        if (nodeIds.size === 0) nodeIds.add(r.direction === "forward" ? pathFrom : pathTo);
        setPathState({
          key: pathKey,
          data: {
            nodes: [...nodeIds].map((id) => idx.nodeMap.get(id)).filter((n): n is TreeNode => !!n),
            edges: aggregateLeafEdges(r.edges),
            direction: r.direction,
          },
        });
      })
      .catch(() => alive && setPathState({ key: pathKey, data: null }));
    return () => {
      alive = false;
    };
  }, [pathKey, pathFrom, pathTo, idx]);
  const lazyPath = pathKey && pathState?.key === pathKey ? pathState.data : null;

  const view = useMemo(() => {
    if (!analysis || !idx)
      return {
        nodes: [] as TreeNode[],
        edges: [],
        expandedChildren: new Map<string, TreeNode[]>(),
        egoHidden: 0,
        lodHidden: 0,
        lodEdgeHidden: 0,
      };
    const base = computeView(
      analysis,
      idx,
      focusId,
      selectedId,
      mode,
      filters,
      expandedIds,
      coreness?.scores ?? null,
    );
    if (!lazy) return base;
    // 懒加载:结构视图的边来自服务端聚合,应用过滤器后限定到可见节点
    if (mode === "structure") {
      const selAnc = selectedId
        ? (ancestorUnderFocus(selectedId, focusId, idx) ?? selectedId)
        : null;
      const focusMode = filters.focusSelected && !!selectedId && !!selAnc;
      const stats = { egoHidden: 0 };
      let edges = applyLazyFilters(
        lazyEdges ?? [],
        focusMode ? { ...filters, egoOnly: true } : filters,
        selAnc,
        idx,
        stats,
      );
      // 聚焦选中:节点过滤在边过滤之后做(边在服务端,computeView 内拿不到)
      let nodes = base.nodes;
      let focusHidden = 0;
      if (focusMode && selectedId) {
        const keep = focusKeepSet(
          edges,
          selectedId,
          focusId,
          idx,
          new Set(base.expandedChildren.keys()),
        );
        const before = nodes.length;
        nodes = nodes.filter(
          (n) =>
            keep.has(n.id) ||
            (base.expandedChildren.get(n.id)?.some((k) => keep.has(k.id)) ?? false),
        );
        focusHidden = before - nodes.length;
      }
      const visible = new Set(nodes.map((n) => n.id));
      for (const [gid, kids] of base.expandedChildren) {
        if (visible.has(gid)) kids.forEach((k) => visible.add(k.id));
      }
      edges = edges.filter((e) => visible.has(e.source) && visible.has(e.target));
      const edgeLod = applyEdgeLod(edges, selectedId);
      let finalNodes = nodes;
      let finalEdges = edgeLod.edges;
      // 文件/类焦点:合并服务端返回的外部边界(灰色节点 + 跨界聚合边)
      let externalIds: Set<string> | undefined;
      let externalHidden = 0;
      if (boundaryData) {
        const extSet = new Set(boundaryData.external);
        const extKept = new Set<string>();
        const bEdges = applyLazyFilters(
          lazyToAggEdges(boundaryData.edges),
          { ...filters, egoOnly: false },
          null,
          idx,
        ).filter((e) => {
          const ext = extSet.has(e.source) ? e.source : e.target;
          const internal = ext === e.source ? e.target : e.source;
          if (!visible.has(internal)) return false;
          extKept.add(ext);
          return true;
        });
        if (extKept.size > 0) {
          const extNodes = [...extKept]
            .map((f) => idx.nodeMap.get(f))
            .filter((n): n is TreeNode => !!n);
          finalNodes = [...nodes, ...extNodes];
          finalEdges = [...edgeLod.edges, ...bEdges];
        }
        externalIds = extKept;
        externalHidden = boundaryData.hidden;
      }
      return {
        ...base,
        nodes: finalNodes,
        edges: finalEdges,
        egoHidden: stats.egoHidden,
        focusHidden,
        lodEdgeHidden: edgeLod.hidden,
        externalIds,
        externalHidden,
      };
    }
    if (mode === "callchain" && egoData) {
      const filtered = filterEdgeTypes(egoData.edges, {
        ...filters,
        showCall: true,
        showImport: false,
        showInherit: false,
      });
      const visited = new Set(egoData.nodes);
      const nodes = egoData.nodes
        .map((id) => idx.nodeMap.get(id))
        .filter((n): n is TreeNode => !!n);
      return {
        ...base,
        nodes,
        edges: aggregateLeafEdges(
          filtered.filter((e) => visited.has(e.source) && visited.has(e.target)),
        ),
      };
    }
    return base;
  }, [
    analysis,
    idx,
    focusId,
    selectedId,
    mode,
    filters,
    expandedIds,
    coreness,
    lazy,
    lazyEdges,
    egoData,
    boundaryData,
  ]);

  // 路径查询结果:path 模式下作为图内容渲染,同时供 PathBar 展示结论
  const localPathResult = useMemo(() => {
    if (lazy || mode !== "path" || !analysis || !idx || !pathFrom || !pathTo) return null;
    return findPath(analysis, idx, pathFrom, pathTo);
  }, [lazy, mode, analysis, idx, pathFrom, pathTo]);
  const pathResult = lazy ? lazyPath : localPathResult;

  const graphNodes = mode === "path" ? (pathResult?.nodes ?? []) : view.nodes;
  const graphEdges = useMemo(
    () => (mode === "path" ? (pathResult?.edges ?? []) : view.edges),
    [mode, pathResult, view.edges],
  );

  // 选中节点的出向调用先后:按调用点行号编号,边标签显示 ①②③(数据视图的边另有语义,不标)
  const callOrder = useMemo(
    () =>
      idx && mode !== "data"
        ? computeCallOrder(graphEdges, selectedId, focusId, idx)
        : new Map<string, number>(),
    [graphEdges, selectedId, focusId, idx, mode],
  );

  // 视图状态进 URL:刷新不丢位置,链接可直接分享(含过滤器、路径起终点与播放中的故事线)
  const playingStoryId = useAppStore((s) => s.playingStoryId);
  useEffect(() => {
    if (!analysis) return;
    const params = new URLSearchParams();
    if (mode !== "structure" && mode !== "path") params.set("m", mode);
    if (focusId !== "root") params.set("f", focusId);
    if (selectedId) params.set("s", selectedId);
    const flt = encodeFilters(filters);
    if (flt) params.set("flt", flt);
    if (mode === "path" && pathFrom && pathTo) {
      params.set("pf", pathFrom);
      params.set("pt", pathTo);
    }
    if (playingStoryId) params.set("story", playingStoryId);
    const hash = params.toString();
    window.history.replaceState(null, "", hash ? `#${hash}` : window.location.pathname);
  }, [analysis, mode, focusId, selectedId, filters, pathFrom, pathTo, playingStoryId]);

  if (loading) return <div className="center-page">加载中…</div>;
  if (error && !analysis) return <div className="center-page error">{error}</div>;
  if (!analysis) return <Landing />;

  return (
    <div className="app">
      <TopBar />
      <StaleBanner />
      <FilterBar viewNodes={graphNodes} viewEdges={graphEdges} />
      <PathBar result={pathResult} />

      <div className="main">
        {sidebarOpen && <TreeSidebar />}
        <div className="graph-pane" style={{ width: codeCollapsed ? "100%" : `${leftPct}%` }}>
          {mode === "callchain" && !selectedId ? (
            <div className="code-empty">
              <p>请先在结构视图中选中一个节点,再看调用链</p>
            </div>
          ) : mode === "path" && !pathResult ? (
            <div className="code-empty">
              <p>
                {pathTo
                  ? "两点之间没有找到调用路径"
                  : "Shift+单击另一个节点直接查路径,或右键选「路径查询:→ 此节点」"}
              </p>
            </div>
          ) : graphNodes.length === 0 ? (
            <div className="code-empty">
              <p>
                {mode === "data"
                  ? "在左侧列表点选一个数据对象,查看谁创建它、谁读取它"
                  : "当前过滤条件下无节点可显示"}
              </p>
            </div>
          ) : (
            <GraphPanel
              levelNodes={graphNodes}
              levelEdges={graphEdges}
              expandedChildren={view.expandedChildren}
              selectedId={selectedId}
              pulse={pulse}
              coreness={coreness}
              externalIds={mode === "structure" ? (view.externalIds ?? null) : null}
              callOrder={callOrder}
              onSelect={selectNode}
              onDrill={drillNode}
              onToggleExpand={toggleExpand}
              onEdgeClick={openEdgeDetail}
              onNodeContextMenu={(n, x, y) => openCtxMenu(n.id, x, y)}
              onNodeShiftClick={(n) => {
                if (selectedId && selectedId !== n.id) pathBetween(selectedId, n.id);
              }}
              onPaneClick={clearSelection}
            />
          )}
          {mode === "structure" && ((view.lodHidden ?? 0) > 0 || (view.lodEdgeHidden ?? 0) > 0) && (
            <div className="ego-hint">
              {(view.lodHidden ?? 0) > 0 &&
                `本层节点较多:按核心度只显示前 ${view.nodes.length} 项,其余 ${view.lodHidden} 项请从左侧结构树或搜索进入`}
              {(view.lodHidden ?? 0) > 0 && (view.lodEdgeHidden ?? 0) > 0 && ";"}
              {(view.lodEdgeHidden ?? 0) > 0 &&
                `已按权重省略 ${view.lodEdgeHidden} 条低频关系边(选中节点的边不受影响)`}
            </div>
          )}
          {mode === "structure" && filters.focusSelected && (view.focusHidden ?? 0) > 0 && (
            <div className="ego-hint">
              聚焦模式:已隐藏 {view.focusHidden} 个与选中节点无关的节点(点空白处取消选中也可恢复)
              <button
                className="btn mini"
                onClick={() => setFilters({ ...filters, focusSelected: false })}
              >
                显示全部
              </button>
            </div>
          )}
          {mode === "structure" && (view.externalHidden ?? 0) > 0 && (
            <div className="ego-hint">
              还有 {view.externalHidden}{" "}
              个外部文件未显示,用节点详情的「被调用/它调用了谁」查看全部
            </div>
          )}
          {mode === "structure" &&
            !filters.focusSelected &&
            filters.egoOnly &&
            (view.egoHidden ?? 0) > 0 && (
              <div className="ego-hint">
                仅相关边:已隐藏 {view.egoHidden} 条与选中节点无关的边(点击空白处取消选中也可恢复)
                <button
                  className="btn mini"
                  onClick={() => setFilters({ ...filters, egoOnly: false })}
                >
                  显示全部
                </button>
              </div>
            )}
          <WalkPanel />
          <StoryPanel />
          <DataPanel />
          <div className="legend">
            <span title="包/目录:文件夹形(顶部页签),琥珀色">
              <i className="lg-node lg-pkg" /> 包
            </span>
            <span title="文件/模块:文档形(右上折角),青绿色">
              <i className="lg-node lg-mod" /> 文件
            </span>
            <span title="类:卡片形(顶部色带),紫色">
              <i className="lg-node lg-cls" /> 类
            </span>
            <span title="函数/方法:药丸形,蓝色">
              <i className="lg-node lg-fn" /> 函数
            </span>
            <span title="核心数据对象:圆柱形(数据库),绿色">
              <i className="lg-node lg-data" /> 数据
            </span>
            <span className="legend-sep" />
            <span title="函数/方法之间的直接调用;线越粗调用次数越多,数字为聚合次数">
              <i className="line call" /> 调用
            </span>
            <span title="模块导入关系(import / from … import);灰色长虚线,开放箭头">
              <i className="line import" /> 导入
            </span>
            <span title="类继承关系;紫色粗实线,开放箭头(UML 惯例)">
              <i className="line inherit" /> 继承
            </span>
            <span title="静态分析无法完全确定、按线索推测的低置信调用(半透明细密点线);可在过滤栏「隐藏启发式边」关闭">
              <i className="line heuristic" /> 启发式
            </span>
            <span title="运行时才成立的框架关系:依赖注入(Depends/@Autowired)、异步任务(Celery)、事件/信号、消息队列;橙色点划线,点边看具体机制">
              <i className="line framework" /> 框架边
            </span>
            <span className="hint">
              {mode === "callchain" ? "单击看代码" : "单击看代码 · 双击下钻 · Shift+单击查路径"}
            </span>
          </div>
        </div>
        <div
          className={`splitter${codeCollapsed ? " collapsed" : ""}`}
          onMouseDown={() => {
            if (codeCollapsed) return;
            dragging.current = true;
            document.body.style.cursor = "col-resize";
          }}
          onDoubleClick={() => setCodeCollapsed(!codeCollapsed)}
        >
          <button
            className="split-toggle"
            title={codeCollapsed ? "展开代码区" : "收起代码区(双击分隔条同效)"}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={() => setCodeCollapsed(!codeCollapsed)}
          >
            {codeCollapsed ? "⟨" : "⟩"}
          </button>
        </div>
        {!codeCollapsed && (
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
        )}
      </div>
      <AiDrawer />
      <TourGuide />
      <EntryDrawer />
      <HealthDrawer />
      <EdgeDrawer />
      <UsageDrawer />
      <UnderstandingPanel />
      <ContextMenu />
    </div>
  );
}

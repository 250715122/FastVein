import { useEffect, useMemo, useRef, useState } from "react";
import {
  applyNodeChanges,
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge as FlowEdge,
  type Node as FlowNode,
  type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { marked } from "marked";
import type { AggEdge } from "../model";
import { kindIcon, kindLabel, VIA_LABELS } from "../model";
import { graphPositions } from "./positionsRef";
import { useAppStore } from "../store/appStore";
import type { CorenessReport, EdgeType, TreeNode } from "../types";
import { layoutLevel, type LevelLayout } from "./layout";

interface GraphPanelProps {
  levelNodes: TreeNode[];
  levelEdges: AggEdge[];
  expandedChildren: Map<string, TreeNode[]>;
  selectedId: string | null;
  /** 跳转落点脉冲:命中节点播放一次高亮动画 */
  pulse?: { id: string; seq: number } | null;
  /** 核心度报告(节点视觉分级 + 悬停构成) */
  coreness?: CorenessReport | null;
  /** 文件下钻时的外部边界文件节点 id(灰色虚线样式) */
  externalIds?: Set<string> | null;
  /** 选中节点出向调用的先后序号(键 `${source}|${target}|${type}`,按调用点行号排序) */
  callOrder?: Map<string, number> | null;
  onSelect: (node: TreeNode) => void;
  onDrill: (node: TreeNode) => void;
  onToggleExpand: (node: TreeNode) => void;
  onEdgeClick?: (edge: AggEdge) => void;
  onNodeContextMenu?: (node: TreeNode, x: number, y: number) => void;
  /** Shift+单击节点(快捷路径查询) */
  onNodeShiftClick?: (node: TreeNode) => void;
  /** 点击画布空白处(取消选中) */
  onPaneClick?: () => void;
}

interface CodeNodeData extends Record<string, unknown> {
  tree: TreeNode;
  selected: boolean;
  expandable: boolean;
  /** 非 null 时渲染脉冲光环,seq 变化触发动画重放 */
  pulseSeq: number | null;
  /** 核心度层级:hi=当前层前 20%,mid=前 50%;null=无数据 */
  coreTier: "hi" | "mid" | null;
  /** 核心度分数与构成 [PageRank, fan-in, 入口可达, 热点] */
  coreScore?: number;
  coreComp?: number[];
  /** 外部边界节点(文件下钻时子树外的调用方/被调方文件) */
  external?: boolean;
  onToggleExpand?: (node: TreeNode) => void;
}

const COMP_LABELS = ["依赖枢纽", "被引用", "入口可达", "变更热点"];

/** MiniMap 按节点类型上色,与 --kc 类型色保持一致 */
const KIND_COLORS: Record<string, string> = {
  project: "#e5c07b",
  package: "#d8a657",
  module: "#7daea3",
  class: "#c678dd",
  function: "#5b8def",
};
const ORDER_CHARS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
/** 调用顺序序号显示:1-20 用圆圈数字,更多用 "21." */
function circledNo(n: number): string {
  return n >= 1 && n <= 20 ? ORDER_CHARS[n - 1] : `${n}.`;
}

function minimapColor(node: FlowNode): string {
  const t = (node.data as { tree?: TreeNode; external?: boolean }).tree;
  if (!t) return "#2c3242";
  if ((node.data as { external?: boolean }).external) return "#454c5c";
  if (t.role === "data") return "#7bc47f";
  return KIND_COLORS[t.kind] ?? "#8a8f9d";
}

function CodeNode({ data }: NodeProps<FlowNode<CodeNodeData>>) {
  const n = data.tree;
  const note = useAppStore((s) => s.moduleNotes[n.id]);
  const userNote = useAppStore((s) => s.understanding?.notes[n.id]);
  const editModuleNote = useAppStore((s) => s.editModuleNote);
  const drillable = n.children.length > 0;
  const editNote = (e: React.MouseEvent) => {
    e.stopPropagation();
    const next = window.prompt("业务概念标注(留空删除):", note?.text ?? "");
    if (next !== null) void editModuleNote(n.id, next);
  };
  const docLines = n.docstring ? n.docstring.split("\n").slice(0, 3).join("\n") : "";
  const userNoteHtml = useMemo(
    () => (userNote ? (marked.parse(userNote) as string) : ""),
    [userNote],
  );
  const tierCls = data.coreTier ? ` core-${data.coreTier}` : "";
  const isData = n.role === "data";
  return (
    <div
      className={`code-node kind-${n.kind}${data.selected ? " selected" : ""}${tierCls}${isData ? " role-data" : ""}${data.external ? " external" : ""}`}
    >
      {data.pulseSeq != null && <span key={data.pulseSeq} className="pulse-ring" />}
      {data.external && (
        <span className="external-badge" title="外部文件:焦点子树外的调用方/被调方,单击看代码,双击下钻">
          外部
        </span>
      )}
      <Handle type="target" position={Position.Top} className="port" />
      <div className="node-head">
        <span className={`node-icon kind-${n.kind}`}>{isData ? "◈" : kindIcon(n.kind)}</span>
        <span className="node-name">{n.name}</span>
        {userNote && (
          <span className="note-badge" title={`我的笔记:${userNote.split("\n")[0]}`}>
            🔖
          </span>
        )}
      </div>
      {note && (
        <div
          className={`node-note${note.source === "user" ? " user" : ""}`}
          title="双击修改标注"
          onDoubleClick={editNote}
        >
          {note.text}
        </div>
      )}
      <div className="node-sub">
        {kindLabel(n.kind)}
        {n.start_line != null && n.end_line != null && ` · ${n.end_line - n.start_line + 1} 行`}
        {drillable && <span className="drill-badge">{n.children.length} 项 ▾</span>}
        {data.expandable && data.onToggleExpand && (
          <button
            className="expand-btn"
            title="在原图展开子节点"
            onClick={(e) => {
              e.stopPropagation();
              data.onToggleExpand!(n);
            }}
          >
            ⊞
          </button>
        )}
      </div>
      {/* 悬停 300ms 后浮出的预览(CSS transition-delay 控制) */}
      <div className="node-tip">
        <div className="tip-loc">
          {n.path ?? n.id}
          {n.start_line != null && `:${n.start_line}`}
        </div>
        {n.signature && <code className="tip-sig">{n.signature}</code>}
        {docLines && <p className="tip-doc">{docLines}</p>}
        {userNote && (
          <div className="tip-note">
            <div className="tip-note-label">我的笔记</div>
            {/* 悬停卡片不接鼠标(pointer-events:none),超长只裁切,全文看单击详情 */}
            <div
              className="tip-note-body ai-markdown"
              dangerouslySetInnerHTML={{ __html: userNoteHtml }}
            />
          </div>
        )}
        {isData && n.fields && n.fields.length > 0 && (
          <div className="tip-fields">
            {n.fields.slice(0, 8).map((f) => (
              <div key={f.name}>
                <span className="tip-field-name">{f.name}</span>
                {f.type && <span className="tip-field-type">: {f.type}</span>}
              </div>
            ))}
            {n.fields.length > 8 && <div>… 共 {n.fields.length} 个字段</div>}
          </div>
        )}
        {data.coreScore != null && (
          <div className="tip-core">
            核心度 {Math.round(data.coreScore * 100)}%
            {data.coreComp && (
              <span className="tip-core-comp">
                {data.coreComp
                  .map((v, i) => (v > 0.05 ? `${COMP_LABELS[i]} ${Math.round(v * 100)}%` : null))
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            )}
          </div>
        )}
      </div>
      <Handle type="source" position={Position.Bottom} className="port" />
    </div>
  );
}

interface GroupNodeData extends Record<string, unknown> {
  tree: TreeNode;
  selected: boolean;
  onToggleExpand?: (node: TreeNode) => void;
}

/** 原图展开的分组框:标题栏 + 收起按钮,子节点由 React Flow 以 parentId 渲染进来 */
function GroupNode({ data }: NodeProps<FlowNode<GroupNodeData>>) {
  const n = data.tree;
  return (
    <div className={`code-group kind-${n.kind}${data.selected ? " selected" : ""}`}>
      <Handle type="target" position={Position.Top} className="port" />
      <div className="group-head">
        <span className={`node-icon kind-${n.kind}`}>{kindIcon(n.kind)}</span>
        <span className="node-name">{n.name}</span>
        <button
          className="expand-btn"
          title="收起"
          onClick={(e) => {
            e.stopPropagation();
            data.onToggleExpand?.(n);
          }}
        >
          ⊟
        </button>
      </div>
      <Handle type="source" position={Position.Bottom} className="port" />
    </div>
  );
}

const nodeTypes = { code: CodeNode, codeGroup: GroupNode };

// 三重编码拉开区分度:颜色 + 线型 + 箭头形状(open=开放箭头,UML 惯例用于继承)
const EDGE_STYLE: Record<
  EdgeType,
  { stroke: string; dash?: string; width?: number; open?: boolean }
> = {
  call: { stroke: "#5b8def" },
  import: { stroke: "#8a8f9d", dash: "8 5", open: true },
  inherit: { stroke: "#c678dd", width: 0.5, open: true },
};

function InnerGraph(props: GraphPanelProps) {
  const {
    levelNodes,
    levelEdges,
    expandedChildren,
    selectedId,
    pulse,
    coreness,
    externalIds,
    callOrder,
    onSelect,
    onDrill,
    onToggleExpand,
    onEdgeClick,
    onNodeContextMenu,
    onNodeShiftClick,
    onPaneClick,
  } = props;
  const [layout, setLayout] = useState<LevelLayout>({ top: [], groups: new Map() });
  const { fitView, zoomIn, zoomOut, getViewport, setViewport } = useReactFlow();

  // 代码区收起/展开后图谱容器宽度变化,等渲染完成再重新居中适配
  const codeCollapsed = useAppStore((s) => s.codeCollapsed);
  const prevCollapsed = useRef(codeCollapsed);
  useEffect(() => {
    if (prevCollapsed.current === codeCollapsed) return;
    prevCollapsed.current = codeCollapsed;
    const t = window.setTimeout(() => fitView({ padding: 0.15, duration: 300 }), 60);
    return () => window.clearTimeout(t);
  }, [codeCollapsed, fitView]);

  // 键盘控制视口:Alt+↑/↓ 缩放,方向键平移(输入框/走读步进等场景让位)
  useEffect(() => {
    const PAN_STEP = 120;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable))
        return;
      const isArrow = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(e.key);
      if (!isArrow) return;
      if (e.altKey) {
        // Alt+←/→ 保留给历史后退/前进(App 层处理)
        if (e.key === "ArrowUp") {
          e.preventDefault();
          void zoomIn({ duration: 150 });
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          void zoomOut({ duration: 150 });
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.shiftKey) return;
      // 走读/故事线播放中 ↑↓ 是步进导航,平移让位
      const s = useAppStore.getState();
      if ((s.walkEntryId || s.playingStoryId) && (e.key === "ArrowUp" || e.key === "ArrowDown"))
        return;
      e.preventDefault();
      const v = getViewport();
      // 语义:按 → 看画布更右边的内容(内容向左挪)
      const dx = e.key === "ArrowLeft" ? PAN_STEP : e.key === "ArrowRight" ? -PAN_STEP : 0;
      const dy = e.key === "ArrowUp" ? PAN_STEP : e.key === "ArrowDown" ? -PAN_STEP : 0;
      void setViewport({ ...v, x: v.x + dx, y: v.y + dy }, { duration: 100 });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomIn, zoomOut, getViewport, setViewport]);
  // 双击防误触:单击延迟 250ms 生效,窗口内出现双击则取消单击
  const clickTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (clickTimer.current != null) window.clearTimeout(clickTimer.current);
    },
    [],
  );

  // 概念标注影响节点高度,布局需要知道哪些节点带副标题(只取 id 集合,文本变化不触发重排)
  const moduleNotes = useAppStore((s) => s.moduleNotes);
  const noteKey = Object.keys(moduleNotes).sort().join("|");
  const noteIds = useMemo(() => new Set(noteKey ? noteKey.split("|") : []), [noteKey]);

  // 布局只随"内容签名"变化重算:单击选中等操作会产生新数组引用但内容不变,
  // 若按引用触发会白跑一次 ELK,还会把用户手动拖动的节点位置冲掉
  const layoutKey = useMemo(() => {
    const nk = levelNodes.map((n) => n.id).join(",");
    const ek = levelEdges.map((e) => `${e.source}>${e.target}:${e.type}`).join(",");
    const xk = [...expandedChildren.keys()].join(",");
    return `${nk}|${ek}|${xk}|${noteKey}`;
  }, [levelNodes, levelEdges, expandedChildren, noteKey]);

  useEffect(() => {
    let cancelled = false;
    layoutLevel(levelNodes, levelEdges, expandedChildren, noteIds).then((laid) => {
      if (cancelled) return;
      setLayout(laid);
      requestAnimationFrame(() => fitView({ padding: 0.15, duration: 300 }));
    });
    return () => {
      cancelled = true;
    };
    // 依赖内容签名而非数组引用,闭包里的数组与签名同源,内容一致
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layoutKey, fitView]);

  // 核心度分层(相对当前层):前 20% = hi(亮边框+粗名字),前 50% = mid
  const coreTiers = useMemo(() => {
    const map = new Map<string, "hi" | "mid">();
    if (!coreness) return map;
    const scored = levelNodes
      .map((n) => ({ id: n.id, s: coreness.scores[n.id] ?? 0 }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s);
    if (scored.length < 3) return map;
    const hiCount = Math.ceil(scored.length * 0.2);
    const midCount = Math.ceil(scored.length * 0.5);
    scored.forEach((x, i) => {
      if (i < hiCount) map.set(x.id, "hi");
      else if (i < midCount) map.set(x.id, "mid");
    });
    return map;
  }, [levelNodes, coreness]);

  const flowNodes = useMemo<FlowNode[]>(() => {
    const out: FlowNode[] = [];
    for (const l of layout.top) {
      const isGroup = layout.groups.has(l.node.id);
      if (isGroup) {
        out.push({
          id: l.node.id,
          type: "codeGroup",
          position: { x: l.x, y: l.y },
          width: l.width,
          height: l.height,
          data: {
            tree: l.node,
            selected: l.node.id === selectedId,
            onToggleExpand,
          } satisfies GroupNodeData,
        });
      } else {
        out.push({
          id: l.node.id,
          type: "code",
          position: { x: l.x, y: l.y },
          width: l.width,
          height: l.height,
          data: {
            tree: l.node,
            selected: l.node.id === selectedId,
            expandable: l.node.children.length > 0,
            pulseSeq: pulse && pulse.id === l.node.id ? pulse.seq : null,
            coreTier: coreTiers.get(l.node.id) ?? null,
            coreScore: coreness?.scores[l.node.id],
            coreComp: coreness?.components[l.node.id],
            external: externalIds?.has(l.node.id) ?? false,
            onToggleExpand,
          } satisfies CodeNodeData,
        });
      }
    }
    // 子节点必须排在父节点之后(React Flow 要求)
    for (const [gid, kids] of layout.groups) {
      for (const k of kids) {
        out.push({
          id: k.node.id,
          type: "code",
          position: { x: k.x, y: k.y },
          width: k.width,
          height: k.height,
          parentId: gid,
          extent: "parent",
          data: {
            tree: k.node,
            selected: k.node.id === selectedId,
            expandable: false,
            pulseSeq: pulse && pulse.id === k.node.id ? pulse.seq : null,
            coreTier: null,
            coreScore: coreness?.scores[k.node.id],
            coreComp: coreness?.components[k.node.id],
          } satisfies CodeNodeData,
        });
      }
    }
    return out;
  }, [layout, selectedId, pulse, coreness, coreTiers, externalIds, onToggleExpand]);

  // 受控 nodes 无法响应拖动:镜像到本地 state,由 applyNodeChanges 应用拖动位移。
  // flowNodes 因选中/脉冲等重建但 layout 未变时,保留用户手动拖出的位置;
  // layout 真正重算(下钻/过滤/展开)才整体归位。"渲染期间调整 state"为官方推荐模式。
  const [rfState, setRfState] = useState<{
    src: FlowNode[];
    srcLayout: LevelLayout;
    nodes: FlowNode[];
  }>({ src: [], srcLayout: layout, nodes: [] });
  if (rfState.src !== flowNodes) {
    const prevPos =
      rfState.srcLayout === layout ? new Map(rfState.nodes.map((n) => [n.id, n.position])) : null;
    const merged = prevPos
      ? flowNodes.map((n) => {
          const p = prevPos.get(n.id);
          return p ? { ...n, position: p } : n;
        })
      : flowNodes;
    setRfState({ src: flowNodes, srcLayout: layout, nodes: merged });
  }
  const rfNodes = rfState.nodes;

  // 位置镜像:「保存当前视图」从 positionsRef 取快照(非响应式,不触发重渲染)
  useEffect(() => {
    graphPositions.current = Object.fromEntries(
      rfNodes.map((n) => [n.id, [n.position.x, n.position.y] as [number, number]]),
    );
  }, [rfNodes]);

  // 应用命名视图存下的手动布局:等目标层布局到位(节点 id 大面积重合)再恢复位置。
  // 位置合并走"渲染期间调整 state",store 清理放 effect(外部系统更新)
  const pendingViewPositions = useAppStore((s) => s.pendingViewPositions);
  const clearPendingViewPositions = useAppStore((s) => s.clearPendingViewPositions);
  const [appliedPending, setAppliedPending] = useState<typeof pendingViewPositions>(null);
  if (pendingViewPositions && pendingViewPositions !== appliedPending && rfNodes.length > 0) {
    const hit = rfNodes.filter((n) => pendingViewPositions[n.id]).length;
    if (hit / rfNodes.length >= 0.5) {
      setAppliedPending(pendingViewPositions);
      setRfState((s) => ({
        ...s,
        nodes: s.nodes.map((n) => {
          const p = pendingViewPositions[n.id];
          return p ? { ...n, position: { x: p[0], y: p[1] } } : n;
        }),
      }));
    }
  }
  useEffect(() => {
    if (appliedPending && pendingViewPositions === appliedPending) {
      clearPendingViewPositions();
      requestAnimationFrame(() => fitView({ padding: 0.15, duration: 300 }));
    }
  }, [appliedPending, pendingViewPositions, clearPendingViewPositions, fitView]);

  // 密集图降级:标签与小地图是大图渲染的主要开销
  const dense = levelNodes.length > 200 || levelEdges.length > 400;

  const flowEdges = useMemo<FlowEdge[]>(
    () =>
      levelEdges.map((e, i) => {
        const st = EDGE_STYLE[e.type];
        // 数据视图:创建 = 绿色实线,读取 = 灰蓝虚线;框架隐形边 = 橙色点线
        const stroke =
          e.dataRel === "create"
            ? "#7bc47f"
            : e.dataRel === "read"
              ? "#8a9db8"
              : e.via
                ? "#e5a37b"
                : st.stroke;
        // 框架边用点划线,与启发式的细密点线区分
        const dash =
          e.dataRel === "read"
            ? "6 4"
            : e.dataRel === "create"
              ? undefined
              : e.via
                ? "10 4 2 4"
                : st.dash;
        // 选中节点出向调用的先后序号(按调用点行号的静态文本顺序)
        const ord = callOrder?.get(`${e.source}|${e.target}|${e.type}`);
        const baseLabel = e.dataRel
          ? `${e.dataRel === "create" ? "创建" : "读取"}${e.weight > 1 ? ` x${e.weight}` : ""}`
          : e.type === "call" && e.weight > 1
            ? `${e.weight}`
            : undefined;
        const label = dense
          ? undefined
          : ord != null
            ? `${circledNo(ord)}${baseLabel ? ` ${baseLabel}` : ""}`
            : baseLabel;
        const ordTitle =
          ord != null
            ? `第 ${ord} 个调用(按调用点行号的静态先后,循环/分支下与运行时可能不同)`
            : undefined;
        const kindTitle = e.via
          ? `框架边:${VIA_LABELS[e.via] ?? e.via}`
          : e.confidence === "heuristic"
            ? "启发式边(置信度较低)"
            : undefined;
        return {
          id: `e${i}`,
          source: e.source,
          target: e.target,
          label,
          style: {
            stroke,
            strokeDasharray: e.confidence === "heuristic" && !e.dataRel && !e.via ? "2 3" : dash,
            strokeWidth: Math.min(1 + (st.width ?? 0) + Math.log2(e.weight + 1), 3),
            opacity: e.confidence === "heuristic" && !e.dataRel && !e.via ? 0.65 : 1,
          },
          labelStyle:
            ord != null
              ? { fill: "#8ab4ff", fontSize: 11, fontWeight: 700 }
              : { fill: "#9aa1af", fontSize: 10 },
          labelBgStyle: { fill: "#151821", fillOpacity: 0.85 },
          markerEnd: {
            type: st.open && !e.dataRel && !e.via ? MarkerType.Arrow : MarkerType.ArrowClosed,
            color: stroke,
            width: 14,
            height: 14,
          },
          animated: false,
          title: ordTitle && kindTitle ? `${ordTitle} · ${kindTitle}` : (ordTitle ?? kindTitle),
        };
      }),
    [levelEdges, dense, callOrder],
  );

  return (
    <ReactFlow
      nodes={rfNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
      onNodesChange={(changes) =>
        setRfState((s) => ({ ...s, nodes: applyNodeChanges(changes, s.nodes) }))
      }
      onNodeClick={(e, n) => {
        const tree = (n.data as CodeNodeData).tree;
        if (clickTimer.current != null) window.clearTimeout(clickTimer.current);
        if (e.shiftKey && onNodeShiftClick) {
          onNodeShiftClick(tree);
          return;
        }
        clickTimer.current = window.setTimeout(() => {
          clickTimer.current = null;
          onSelect(tree);
        }, 250);
      }}
      onNodeDoubleClick={(_, n) => {
        if (clickTimer.current != null) {
          window.clearTimeout(clickTimer.current);
          clickTimer.current = null;
        }
        onDrill((n.data as CodeNodeData).tree);
      }}
      onNodeContextMenu={(e, n) => {
        e.preventDefault();
        // 阻断冒泡:React 会在本事件内同步挂上"点击任意处关闭"的 window 监听,
        // 不阻断的话菜单会被同一个事件立即关掉
        e.stopPropagation();
        onNodeContextMenu?.((n.data as CodeNodeData).tree, e.clientX, e.clientY);
      }}
      onEdgeClick={(_, e) => {
        const agg = levelEdges[Number(e.id.slice(1))];
        if (agg) onEdgeClick?.(agg);
      }}
      onPaneClick={() => onPaneClick?.()}
      minZoom={0.05}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      nodesDraggable
      onlyRenderVisibleElements
      colorMode="dark"
    >
      <Background gap={24} size={1.5} />
      {levelNodes.length <= 500 && (
        <MiniMap pannable zoomable className="minimap" nodeColor={minimapColor} />
      )}
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}

export default function GraphPanel(props: GraphPanelProps) {
  return (
    <ReactFlowProvider>
      <InnerGraph {...props} />
    </ReactFlowProvider>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import {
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
import type { AggEdge } from "../model";
import { kindIcon, kindLabel } from "../model";
import type { EdgeType, TreeNode } from "../types";
import { layoutLevel, type LevelLayout } from "./layout";

interface GraphPanelProps {
  levelNodes: TreeNode[];
  levelEdges: AggEdge[];
  expandedChildren: Map<string, TreeNode[]>;
  selectedId: string | null;
  /** 跳转落点脉冲:命中节点播放一次高亮动画 */
  pulse?: { id: string; seq: number } | null;
  onSelect: (node: TreeNode) => void;
  onDrill: (node: TreeNode) => void;
  onToggleExpand: (node: TreeNode) => void;
  onEdgeClick?: (edge: AggEdge) => void;
  onNodeContextMenu?: (node: TreeNode, x: number, y: number) => void;
  /** Shift+单击节点(快捷路径查询) */
  onNodeShiftClick?: (node: TreeNode) => void;
}

interface CodeNodeData extends Record<string, unknown> {
  tree: TreeNode;
  selected: boolean;
  expandable: boolean;
  /** 非 null 时渲染脉冲光环,seq 变化触发动画重放 */
  pulseSeq: number | null;
  onToggleExpand?: (node: TreeNode) => void;
}

function CodeNode({ data }: NodeProps<FlowNode<CodeNodeData>>) {
  const n = data.tree;
  const drillable = n.children.length > 0;
  const docLines = n.docstring ? n.docstring.split("\n").slice(0, 3).join("\n") : "";
  return (
    <div className={`code-node kind-${n.kind}${data.selected ? " selected" : ""}`}>
      {data.pulseSeq != null && <span key={data.pulseSeq} className="pulse-ring" />}
      <Handle type="target" position={Position.Top} className="port" />
      <div className="node-head">
        <span className={`node-icon kind-${n.kind}`}>{kindIcon(n.kind)}</span>
        <span className="node-name">{n.name}</span>
      </div>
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

const EDGE_STYLE: Record<EdgeType, { stroke: string; dash?: string }> = {
  call: { stroke: "#5b8def" },
  import: { stroke: "#8a8f9d", dash: "6 4" },
  inherit: { stroke: "#c678dd" },
};

function InnerGraph(props: GraphPanelProps) {
  const {
    levelNodes,
    levelEdges,
    expandedChildren,
    selectedId,
    pulse,
    onSelect,
    onDrill,
    onToggleExpand,
    onEdgeClick,
    onNodeContextMenu,
    onNodeShiftClick,
  } = props;
  const [layout, setLayout] = useState<LevelLayout>({ top: [], groups: new Map() });
  const { fitView } = useReactFlow();
  // 双击防误触:单击延迟 250ms 生效,窗口内出现双击则取消单击
  const clickTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (clickTimer.current != null) window.clearTimeout(clickTimer.current);
    },
    [],
  );

  // 布局只随层级内容变化重算(异步 ELK);选中态由 useMemo 派生
  useEffect(() => {
    let cancelled = false;
    layoutLevel(levelNodes, levelEdges, expandedChildren).then((laid) => {
      if (cancelled) return;
      setLayout(laid);
      requestAnimationFrame(() => fitView({ padding: 0.15, duration: 300 }));
    });
    return () => {
      cancelled = true;
    };
  }, [levelNodes, levelEdges, expandedChildren, fitView]);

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
          } satisfies CodeNodeData,
        });
      }
    }
    return out;
  }, [layout, selectedId, pulse, onToggleExpand]);

  // 密集图降级:标签与小地图是大图渲染的主要开销
  const dense = levelNodes.length > 200 || levelEdges.length > 400;

  const flowEdges = useMemo<FlowEdge[]>(
    () =>
      levelEdges.map((e, i) => {
        const st = EDGE_STYLE[e.type];
        return {
          id: `e${i}`,
          source: e.source,
          target: e.target,
          label: !dense && e.type === "call" && e.weight > 1 ? `${e.weight}` : undefined,
          style: {
            stroke: st.stroke,
            strokeDasharray: e.confidence === "heuristic" ? "2 3" : st.dash,
            strokeWidth: Math.min(1 + Math.log2(e.weight + 1), 2.5),
            opacity: e.confidence === "heuristic" ? 0.65 : 1,
          },
          labelStyle: { fill: "#9aa1af", fontSize: 10 },
          labelBgStyle: { fill: "#151821", fillOpacity: 0.85 },
          markerEnd: { type: MarkerType.ArrowClosed, color: st.stroke, width: 14, height: 14 },
          animated: false,
          title: e.confidence === "heuristic" ? "启发式边(置信度较低)" : undefined,
        };
      }),
    [levelEdges, dense],
  );

  return (
    <ReactFlow
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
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
      minZoom={0.05}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      nodesDraggable
      onlyRenderVisibleElements
      colorMode="dark"
    >
      <Background gap={24} size={1.5} />
      {levelNodes.length <= 500 && <MiniMap pannable zoomable className="minimap" />}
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

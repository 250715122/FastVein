import { useEffect, useMemo, useState } from "react";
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
import { layoutLevel } from "./layout";

interface GraphPanelProps {
  levelNodes: TreeNode[];
  levelEdges: AggEdge[];
  selectedId: string | null;
  onSelect: (node: TreeNode) => void;
  onDrill: (node: TreeNode) => void;
}

interface CodeNodeData extends Record<string, unknown> {
  tree: TreeNode;
  selected: boolean;
}

function CodeNode({ data }: NodeProps<FlowNode<CodeNodeData>>) {
  const n = data.tree;
  const drillable = n.children.length > 0;
  const docLines = n.docstring ? n.docstring.split("\n").slice(0, 3).join("\n") : "";
  return (
    <div className={`code-node kind-${n.kind}${data.selected ? " selected" : ""}`}>
      <Handle type="target" position={Position.Top} className="port" />
      <div className="node-head">
        <span className={`node-icon kind-${n.kind}`}>{kindIcon(n.kind)}</span>
        <span className="node-name">{n.name}</span>
      </div>
      <div className="node-sub">
        {kindLabel(n.kind)}
        {n.start_line != null && n.end_line != null && ` · ${n.end_line - n.start_line + 1} 行`}
        {drillable && <span className="drill-badge">{n.children.length} 项 ▾</span>}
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

const nodeTypes = { code: CodeNode };

const EDGE_STYLE: Record<EdgeType, { stroke: string; dash?: string }> = {
  call: { stroke: "#5b8def" },
  import: { stroke: "#8a8f9d", dash: "6 4" },
  inherit: { stroke: "#c678dd" },
};

interface LaidNode {
  node: TreeNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

function InnerGraph(props: GraphPanelProps) {
  const { levelNodes, levelEdges, selectedId, onSelect, onDrill } = props;
  const [laidNodes, setLaidNodes] = useState<LaidNode[]>([]);
  const { fitView } = useReactFlow();

  // 布局只随层级内容变化重算(异步 ELK);选中态由 useMemo 派生
  useEffect(() => {
    let cancelled = false;
    layoutLevel(levelNodes, levelEdges).then((laid) => {
      if (cancelled) return;
      setLaidNodes(laid);
      requestAnimationFrame(() => fitView({ padding: 0.15, duration: 300 }));
    });
    return () => {
      cancelled = true;
    };
  }, [levelNodes, levelEdges, fitView]);

  const flowNodes = useMemo<FlowNode<CodeNodeData>[]>(
    () =>
      laidNodes.map((l) => ({
        id: l.node.id,
        type: "code",
        position: { x: l.x, y: l.y },
        width: l.width,
        height: l.height,
        data: { tree: l.node, selected: l.node.id === selectedId },
      })),
    [laidNodes, selectedId],
  );

  const flowEdges = useMemo<FlowEdge[]>(
    () =>
      levelEdges.map((e, i) => {
        const st = EDGE_STYLE[e.type];
        return {
          id: `e${i}`,
          source: e.source,
          target: e.target,
          label: e.type === "call" && e.weight > 1 ? `${e.weight}` : undefined,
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
    [levelEdges],
  );

  return (
    <ReactFlow
      nodes={flowNodes}
      edges={flowEdges}
      nodeTypes={nodeTypes}
      onNodeClick={(_, n) => onSelect((n.data as CodeNodeData).tree)}
      onNodeDoubleClick={(_, n) => onDrill((n.data as CodeNodeData).tree)}
      minZoom={0.05}
      proOptions={{ hideAttribution: true }}
      nodesConnectable={false}
      nodesDraggable
      colorMode="dark"
    >
      <Background gap={24} size={1.5} />
      <MiniMap pannable zoomable className="minimap" />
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

import ELK from "elkjs/lib/elk-api.js";
import type { AggEdge } from "../model";
import type { TreeNode } from "../types";

// ELK 布局跑在 Web Worker 里,大图布局不再阻塞主线程
const elk = new ELK({
  workerFactory: () =>
    new Worker(new URL("elkjs/lib/elk-worker.min.js", import.meta.url), { type: "module" }),
});

export interface LaidOutNode {
  node: TreeNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LevelLayout {
  top: LaidOutNode[];
  /** 展开节点 id -> 组内子节点(坐标相对分组框) */
  groups: Map<string, LaidOutNode[]>;
}

export function nodeSize(n: TreeNode, noteIds?: Set<string>): { width: number; height: number } {
  // 函数节点为药丸形,两端圆角会吃掉文字空间,额外补偿宽度
  const pillPad = n.kind === "function" ? 18 : 0;
  const width = Math.max(150, Math.min(280, n.name.length * 8.5 + 90)) + pillPad;
  // 带概念标注副标题的节点渲染更高,布局尺寸必须跟上,否则分组框会低估高度导致子节点溢出重叠
  const height = noteIds?.has(n.id) ? 72 : 52;
  return { width, height };
}

const GROUP_PAD = 14;
const GROUP_HEADER = 36;
const CELL_GAP = 12;

/** 分组框内子节点网格布局,返回子节点相对坐标与分组框整体尺寸。 */
function gridLayout(
  children: TreeNode[],
  noteIds?: Set<string>,
): {
  placed: LaidOutNode[];
  width: number;
  height: number;
} {
  const sizes = children.map((c) => nodeSize(c, noteIds));
  const cellW = Math.max(...sizes.map((s) => s.width)) + CELL_GAP;
  const cellH = Math.max(...sizes.map((s) => s.height)) + CELL_GAP;
  const cols = Math.min(children.length, Math.max(2, Math.ceil(Math.sqrt(children.length))));
  const rows = Math.ceil(children.length / cols);
  const placed = children.map((c, i) => ({
    node: c,
    x: GROUP_PAD + (i % cols) * cellW,
    y: GROUP_HEADER + Math.floor(i / cols) * cellH,
    ...sizes[i],
  }));
  return {
    placed,
    width: cols * cellW - CELL_GAP + GROUP_PAD * 2,
    height: GROUP_HEADER + rows * cellH - CELL_GAP + GROUP_PAD,
  };
}

export async function layoutLevel(
  nodes: TreeNode[],
  edges: AggEdge[],
  expandedChildren: Map<string, TreeNode[]> = new Map(),
  noteIds?: Set<string>,
): Promise<LevelLayout> {
  if (nodes.length === 0) return { top: [], groups: new Map() };

  const groups = new Map<string, LaidOutNode[]>();
  const groupSizes = new Map<string, { width: number; height: number }>();
  for (const [id, kids] of expandedChildren) {
    const g = gridLayout(kids, noteIds);
    groups.set(id, g.placed);
    groupSizes.set(id, { width: g.width, height: g.height });
  }

  // 聚合到顶层节点的边参与 ELK 布局(指向组内子节点的边归到其父)
  const childToGroup = new Map<string, string>();
  for (const [gid, kids] of expandedChildren) {
    for (const k of kids) childToGroup.set(k.id, gid);
  }
  const topEdges = edges
    .map((e) => ({
      source: childToGroup.get(e.source) ?? e.source,
      target: childToGroup.get(e.target) ?? e.target,
    }))
    .filter((e) => e.source !== e.target);

  const graph = {
    id: "level",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.layered.spacing.nodeNodeBetweenLayers": "70",
      "elk.spacing.nodeNode": "40",
      // 大图降级:NETWORK_SIMPLEX 质量最好但代价高,超阈值换快速策略
      "elk.layered.nodePlacement.strategy": nodes.length > 300 ? "SIMPLE" : "NETWORK_SIMPLEX",
    },
    children: nodes.map((n) => ({ id: n.id, ...(groupSizes.get(n.id) ?? nodeSize(n, noteIds)) })),
    edges: topEdges.map((e, i) => ({
      id: `e${i}`,
      sources: [e.source],
      targets: [e.target],
    })),
  };
  const res = await elk.layout(graph);
  const pos = new Map((res.children ?? []).map((c) => [c.id, c]));
  const top = nodes.map((n) => {
    const p = pos.get(n.id);
    const size = groupSizes.get(n.id) ?? nodeSize(n, noteIds);
    return { node: n, x: p?.x ?? 0, y: p?.y ?? 0, ...size };
  });
  return { top, groups };
}

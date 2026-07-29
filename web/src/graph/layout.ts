import ELK from "elkjs/lib/elk.bundled.js";
import type { AggEdge } from "../model";
import type { TreeNode } from "../types";

const elk = new ELK();

export interface LaidOutNode {
  node: TreeNode;
  x: number;
  y: number;
  width: number;
  height: number;
}

export function nodeSize(n: TreeNode): { width: number; height: number } {
  const width = Math.max(150, Math.min(280, n.name.length * 8.5 + 90));
  return { width, height: 52 };
}

export async function layoutLevel(nodes: TreeNode[], edges: AggEdge[]): Promise<LaidOutNode[]> {
  if (nodes.length === 0) return [];
  const graph = {
    id: "level",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "DOWN",
      "elk.layered.spacing.nodeNodeBetweenLayers": "70",
      "elk.spacing.nodeNode": "40",
      "elk.layered.nodePlacement.strategy": "NETWORK_SIMPLEX",
    },
    children: nodes.map((n) => ({ id: n.id, ...nodeSize(n) })),
    edges: edges.map((e, i) => ({
      id: `e${i}`,
      sources: [e.source],
      targets: [e.target],
    })),
  };
  const res = await elk.layout(graph);
  const pos = new Map((res.children ?? []).map((c) => [c.id, c]));
  return nodes.map((n) => {
    const p = pos.get(n.id);
    const size = nodeSize(n);
    return { node: n, x: p?.x ?? 0, y: p?.y ?? 0, ...size };
  });
}

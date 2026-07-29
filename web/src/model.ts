import type { Analysis, GraphFilters, PositionEntry, RawEdge, TreeNode, ViewMode } from "./types";

export interface TreeIndex {
  nodeMap: Map<string, TreeNode>;
  parentMap: Map<string, string>;
}

export function indexTree(root: TreeNode): TreeIndex {
  const nodeMap = new Map<string, TreeNode>();
  const parentMap = new Map<string, string>();
  const walk = (n: TreeNode, parent: TreeNode | null) => {
    nodeMap.set(n.id, n);
    if (parent) parentMap.set(n.id, parent.id);
    n.children.forEach((c) => walk(c, n));
  };
  walk(root, null);
  return { nodeMap, parentMap };
}

export function pathFromRoot(id: string, idx: TreeIndex): TreeNode[] {
  const path: TreeNode[] = [];
  let cur: string | undefined = id;
  while (cur !== undefined) {
    const n = idx.nodeMap.get(cur);
    if (!n) break;
    path.unshift(n);
    cur = idx.parentMap.get(cur);
  }
  return path;
}

export function ancestorUnderFocus(id: string, focusId: string, idx: TreeIndex): string | null {
  let cur: string | undefined = id;
  while (cur !== undefined) {
    const parent = idx.parentMap.get(cur);
    if (parent === focusId) return cur;
    cur = parent;
  }
  return null;
}

export interface AggEdge {
  source: string;
  target: string;
  type: RawEdge["type"];
  weight: number;
  confidence?: RawEdge["confidence"];
}

const NOISE_RE =
  /(^|\/)(test|tests|testing|docs?|doc|examples?|sample|samples|benchmark|benchmarks|__tests__)(\/|$)/i;

export function isNoiseNode(n: TreeNode): boolean {
  const p = (n.path || n.id).replace(/\\/g, "/");
  return NOISE_RE.test(p);
}

export function filterEdgeTypes(edges: RawEdge[], f: GraphFilters): RawEdge[] {
  return edges.filter((e) => {
    if (e.type === "call" && !f.showCall) return false;
    if (e.type === "import" && !f.showImport) return false;
    if (e.type === "inherit" && !f.showInherit) return false;
    if (f.hideHeuristic && e.confidence === "heuristic") return false;
    return true;
  });
}

/** 把叶子级边聚合到当前视图层;展开的节点(expanded)多下钻一层到其子节点。 */
export function aggregateEdges(
  edges: RawEdge[],
  focusId: string,
  idx: TreeIndex,
  filters: GraphFilters,
  selectedId: string | null,
  expanded: Set<string> = new Set(),
): AggEdge[] {
  const filtered = filterEdgeTypes(edges, filters);
  const agg = new Map<string, AggEdge>();
  const visibleAncestor = (leafId: string): string | null => {
    const a = ancestorUnderFocus(leafId, focusId, idx);
    if (!a) return null;
    if (expanded.has(a) && leafId !== a) {
      const deeper = ancestorUnderFocus(leafId, a, idx);
      if (deeper) return deeper;
    }
    return a;
  };
  for (const e of filtered) {
    const s = visibleAncestor(e.source);
    const t = visibleAncestor(e.target);
    if (!s || !t || s === t) continue;
    if (filters.hideNoise) {
      const sn = idx.nodeMap.get(s);
      const tn = idx.nodeMap.get(t);
      if ((sn && isNoiseNode(sn)) || (tn && isNoiseNode(tn))) continue;
    }
    if (filters.egoOnly && selectedId) {
      const selAnc = visibleAncestor(selectedId) ?? selectedId;
      if (s !== selAnc && t !== selAnc) continue;
    }
    const key = `${s}|${t}|${e.type}`;
    const cur = agg.get(key);
    if (cur) {
      cur.weight += e.weight;
      if (e.confidence === "certain") cur.confidence = "certain";
    } else {
      agg.set(key, {
        source: s,
        target: t,
        type: e.type,
        weight: e.weight,
        confidence: e.confidence,
      });
    }
  }
  return [...agg.values()];
}

/** 从入口节点沿 call 边 BFS,得到调用链子图。方向由 filters.chainDirection 决定。 */
export function buildCallChain(
  analysis: Analysis,
  idx: TreeIndex,
  entryId: string,
  depth: number,
  filters: GraphFilters,
): { nodes: TreeNode[]; edges: AggEdge[] } {
  const callEdges = filterEdgeTypes(analysis.edges, {
    ...filters,
    showCall: true,
    showImport: false,
    showInherit: false,
  }).filter((e) => e.type === "call");

  // 正/反向邻接表
  const out = new Map<string, RawEdge[]>();
  const inc = new Map<string, RawEdge[]>();
  for (const e of callEdges) {
    if (!out.has(e.source)) out.set(e.source, []);
    out.get(e.source)!.push(e);
    if (!inc.has(e.target)) inc.set(e.target, []);
    inc.get(e.target)!.push(e);
  }

  const dir = filters.chainDirection;
  const visited = new Set<string>([entryId]);
  const queue: { id: string; d: number }[] = [{ id: entryId, d: 0 }];
  const chainEdges: RawEdge[] = [];

  while (queue.length) {
    const { id, d } = queue.shift()!;
    if (d >= depth) continue;
    if (dir === "out" || dir === "both") {
      for (const e of out.get(id) ?? []) {
        chainEdges.push(e);
        if (!visited.has(e.target)) {
          visited.add(e.target);
          queue.push({ id: e.target, d: d + 1 });
        }
      }
    }
    if (dir === "in" || dir === "both") {
      for (const e of inc.get(id) ?? []) {
        chainEdges.push(e);
        if (!visited.has(e.source)) {
          visited.add(e.source);
          queue.push({ id: e.source, d: d + 1 });
        }
      }
    }
  }

  const nodes = [...visited].map((id) => idx.nodeMap.get(id)).filter((n): n is TreeNode => !!n);

  const agg = new Map<string, AggEdge>();
  for (const e of chainEdges) {
    if (!visited.has(e.source) || !visited.has(e.target)) continue;
    const key = `${e.source}|${e.target}|call`;
    const cur = agg.get(key);
    if (cur) {
      cur.weight += e.weight;
      if (e.confidence === "certain") cur.confidence = "certain";
    } else {
      agg.set(key, {
        source: e.source,
        target: e.target,
        type: "call",
        weight: e.weight,
        confidence: e.confidence,
      });
    }
  }
  return { nodes, edges: [...agg.values()] };
}

/** 结构视图下的可见节点(应用噪声过滤)。 */
export function visibleChildren(focus: TreeNode, filters: GraphFilters): TreeNode[] {
  let kids = focus.children;
  if (filters.hideNoise) kids = kids.filter((n) => !isNoiseNode(n));
  return kids;
}

export function findNodeAtLine(entries: PositionEntry[] | undefined, line: number): string | null {
  if (!entries) return null;
  let best: PositionEntry | null = null;
  for (const e of entries) {
    if (e.start <= line && line <= e.end) {
      if (!best || e.start >= best.start) best = e;
    }
    if (e.start > line) break;
  }
  return best?.node ?? null;
}

export function fileOfNode(n: TreeNode): string | null {
  if (n.kind === "module" || n.kind === "class" || n.kind === "function") return n.path ?? null;
  return null;
}

export function kindIcon(kind: TreeNode["kind"]): string {
  switch (kind) {
    case "project":
      return "\u25C6";
    case "package":
      return "\u25A3";
    case "module":
      return "\u25A4";
    case "class":
      return "C";
    case "function":
      return "\u0192";
  }
}

export function kindLabel(kind: TreeNode["kind"]): string {
  switch (kind) {
    case "project":
      return "项目";
    case "package":
      return "包";
    case "module":
      return "模块";
    case "class":
      return "类";
    case "function":
      return "函数";
  }
}

export const DEFAULT_FILTERS: GraphFilters = {
  hideNoise: true,
  showCall: true,
  showImport: true,
  showInherit: true,
  egoOnly: false,
  hideHeuristic: false,
  callDepth: 2,
  chainDirection: "out",
};

export interface ViewResult {
  nodes: TreeNode[];
  edges: AggEdge[];
  /** 原图展开:节点 id -> 其可见子节点(仅结构视图) */
  expandedChildren: Map<string, TreeNode[]>;
}

export function computeView(
  analysis: Analysis,
  idx: TreeIndex,
  focusId: string,
  selectedId: string | null,
  mode: ViewMode,
  filters: GraphFilters,
  expandedIds: string[] = [],
): ViewResult {
  const none = new Map<string, TreeNode[]>();
  if (mode === "callchain") {
    if (!selectedId) return { nodes: [], edges: [], expandedChildren: none };
    return {
      ...buildCallChain(analysis, idx, selectedId, filters.callDepth, filters),
      expandedChildren: none,
    };
  }
  const focus = idx.nodeMap.get(focusId) ?? analysis.tree;
  const nodes = visibleChildren(focus, filters);
  // 只对当前层内、有可见子节点的节点生效
  const expandedChildren = new Map<string, TreeNode[]>();
  const levelIds = new Set(nodes.map((n) => n.id));
  for (const id of expandedIds) {
    if (!levelIds.has(id)) continue;
    const n = idx.nodeMap.get(id);
    if (!n) continue;
    const kids = visibleChildren(n, filters);
    if (kids.length > 0) expandedChildren.set(id, kids);
  }
  const expandedSet = new Set(expandedChildren.keys());
  const edges = aggregateEdges(analysis.edges, focusId, idx, filters, selectedId, expandedSet);
  return { nodes, edges, expandedChildren };
}

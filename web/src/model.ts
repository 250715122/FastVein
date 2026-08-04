import type {
  Analysis,
  GraphFilters,
  LazyAggEdge,
  PositionEntry,
  RawEdge,
  TreeNode,
  ViewMode,
} from "./types";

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
  /** 构成这条聚合边的叶子级原始边(点边看明细用) */
  leaves: RawEdge[];
  /** 数据视图专用:该边对数据对象是"创建"还是"读取" */
  dataRel?: "create" | "read";
  /** 框架隐形边标注(所有叶子边同 via 时才向上传播) */
  via?: string;
}

export const VIA_LABELS: Record<string, string> = {
  di: "依赖注入",
  task: "异步任务",
  event: "事件/信号",
  mq: "消息队列",
  factory: "工厂/引用",
  mount: "路由挂载",
};

export const VIA_DESC: Record<string, string> = {
  di: "经依赖注入(运行时由框架装配,源码中无直接调用)",
  task: "经异步任务队列(如 Celery,调用点与执行点解耦)",
  event: "经事件/信号(发布-订阅,发送方不直接引用处理函数)",
  mq: "经消息队列 topic(跨服务/跨进程投递)",
  factory: "类作为值被交出(工厂映射/返回值/回调注册),运行时由调用方实例化",
  mount: "子路由经 include_router 注册进应用,HTTP 请求由框架分发到路由函数",
};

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
    // 框架边天然是 heuristic,只受「框架边」开关控制,不被「隐藏启发式边」连带藏掉
    if (f.hideHeuristic && e.confidence === "heuristic" && !e.via) return false;
    if (!f.showFramework && e.via) return false;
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
  stats?: { egoHidden: number },
): AggEdge[] {
  const filtered = filterEdgeTypes(edges, filters);
  const agg = new Map<string, AggEdge>();
  const egoHiddenKeys = new Set<string>();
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
      if (s !== selAnc && t !== selAnc) {
        egoHiddenKeys.add(`${s}|${t}|${e.type}`);
        continue;
      }
    }
    const key = `${s}|${t}|${e.type}`;
    const cur = agg.get(key);
    if (cur) {
      cur.weight += e.weight;
      if (e.confidence === "certain") cur.confidence = "certain";
      if (cur.via !== (e.via ?? undefined)) cur.via = undefined; // 混合来源不标 via
      cur.leaves.push(e);
    } else {
      agg.set(key, {
        source: s,
        target: t,
        type: e.type,
        weight: e.weight,
        confidence: e.confidence,
        via: e.via ?? undefined,
        leaves: [e],
      });
    }
  }
  if (stats) stats.egoHidden = egoHiddenKeys.size;
  return [...agg.values()];
}

// ---------- 大项目懒加载模式:服务端聚合边的本地适配 ----------

/** 服务端聚合边 -> AggEdge(叶明细为空,点边时按需拉取) */
export function lazyToAggEdges(list: LazyAggEdge[]): AggEdge[] {
  return list.map((e) => ({
    source: e.source,
    target: e.target,
    type: e.type,
    weight: e.weight,
    confidence: e.confidence ?? undefined,
    via: e.via ?? undefined,
    leaves: [],
  }));
}

/** 懒加载模式下在聚合边上应用过滤器(全量模式在叶边上做,语义一致)。 */
export function applyLazyFilters(
  edges: AggEdge[],
  filters: GraphFilters,
  selAnc: string | null,
  idx: TreeIndex,
  stats?: { egoHidden: number },
): AggEdge[] {
  let hidden = 0;
  const out = edges.filter((e) => {
    if (e.type === "call" && !filters.showCall) return false;
    if (e.type === "import" && !filters.showImport) return false;
    if (e.type === "inherit" && !filters.showInherit) return false;
    if (filters.hideHeuristic && e.confidence === "heuristic" && !e.via) return false;
    if (!filters.showFramework && e.via) return false;
    if (filters.hideNoise) {
      const sn = idx.nodeMap.get(e.source);
      const tn = idx.nodeMap.get(e.target);
      if ((sn && isNoiseNode(sn)) || (tn && isNoiseNode(tn))) return false;
    }
    if (filters.egoOnly && selAnc && e.source !== selAnc && e.target !== selAnc) {
      hidden += 1;
      return false;
    }
    return true;
  });
  if (stats) stats.egoHidden = hidden;
  return out;
}

/**
 * 选中节点的出向调用先后顺序:按调用点行号(源码文本顺序)给出向 call 边编号。
 * 返回 Map,键为 `${source}|${target}|${type}`,值为从 1 开始的序号。
 * 行号只在同一文件内可比,来源节点为包/项目层(调用点散落多个文件)时不编号;
 * 懒加载模式聚合边无叶明细拿不到行号,自然返回空表。
 */
export function computeCallOrder(
  edges: AggEdge[],
  selectedId: string | null,
  focusId: string,
  idx: TreeIndex,
): Map<string, number> {
  const order = new Map<string, number>();
  if (!selectedId) return order;
  const anchor =
    selectedId === focusId ? focusId : (ancestorUnderFocus(selectedId, focusId, idx) ?? selectedId);
  const cands: { key: string; line: number }[] = [];
  for (const e of edges) {
    if (e.type !== "call") continue;
    if (e.source !== anchor && e.source !== selectedId) continue;
    const srcNode = idx.nodeMap.get(e.source);
    if (!srcNode || srcNode.kind === "package" || srcNode.kind === "project") continue;
    let min = Infinity;
    for (const leaf of e.leaves) {
      for (const ln of leaf.lines ?? []) if (ln < min) min = ln;
    }
    if (!Number.isFinite(min)) continue;
    cands.push({ key: `${e.source}|${e.target}|${e.type}`, line: min });
  }
  // 只有一条出向调用时序号没有信息量,不标
  if (cands.length < 2) return order;
  cands.sort((a, b) => a.line - b.line);
  cands.forEach((c, i) => order.set(c.key, i + 1));
  return order;
}

/** 叶级边直接聚合(懒加载调用链视图:服务端 BFS 返回叶边,前端聚合渲染)。 */
export function aggregateLeafEdges(edges: RawEdge[]): AggEdge[] {
  const agg = new Map<string, AggEdge>();
  for (const e of edges) {
    const key = `${e.source}|${e.target}|${e.type}`;
    const cur = agg.get(key);
    if (cur) {
      cur.weight += e.weight;
      if (e.confidence === "certain") cur.confidence = "certain";
      if (cur.via !== (e.via ?? undefined)) cur.via = undefined;
      cur.leaves.push(e);
    } else {
      agg.set(key, {
        source: e.source,
        target: e.target,
        type: e.type,
        weight: e.weight,
        confidence: e.confidence,
        via: e.via ?? undefined,
        leaves: [e],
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

  // 多源起点:调用边挂在方法级叶子上,选中文件/类时精确匹配一步都扩不出去,
  // 以子树内实际出现在边端点上的节点为起点(没有则退回选中节点本身)
  const startNode = idx.nodeMap.get(entryId);
  let starts = [entryId];
  if (startNode && startNode.children.length > 0) {
    const subtree: string[] = [];
    const walk = (n: TreeNode) => {
      subtree.push(n.id);
      n.children.forEach(walk);
    };
    walk(startNode);
    const touched = subtree.filter((id) => out.has(id) || inc.has(id));
    if (touched.length) starts = touched;
  }

  const dir = filters.chainDirection;
  const visited = new Set<string>(starts);
  const queue: { id: string; d: number }[] = starts.map((id) => ({ id, d: 0 }));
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
      if (cur.via !== (e.via ?? undefined)) cur.via = undefined;
      cur.leaves.push(e);
    } else {
      agg.set(key, {
        source: e.source,
        target: e.target,
        type: "call",
        weight: e.weight,
        confidence: e.confidence,
        via: e.via ?? undefined,
        leaves: [e],
      });
    }
  }
  return { nodes, edges: [...agg.values()] };
}

// ---------- 用法清单:某节点(及其子树)被谁调用/导入 ----------

export interface UsageGroup {
  /** 被使用的目标(选中节点子树内的方法/类/模块 id) */
  target: string;
  /** 使用总次数(weight 之和) */
  count: number;
  /** 使用方明细(每条 = 一条叶子级边) */
  refs: RawEdge[];
}

export interface UsagesResult {
  /** call/inherit/框架边,按被调目标分组,次数降序 */
  groups: UsageGroup[];
  /** 仅导入、未检出任何调用的文件(调用必然伴随导入,已在调用组的文件不重复列) */
  importOnly: RawEdge[];
  /** 调用/继承/框架边总处数 */
  callCount: number;
  /** 引用总处数(调用处 + 仅导入文件数) */
  total: number;
}

/** IDE"查找用法"式反查:收集 source 在选中子树外、target 在子树内的所有边。 */
export function computeUsages(analysis: Analysis, idx: TreeIndex, nodeId: string): UsagesResult {
  const root = idx.nodeMap.get(nodeId);
  const inside = new Set<string>([nodeId]);
  if (root) {
    const walk = (n: TreeNode) => {
      inside.add(n.id);
      n.children.forEach(walk);
    };
    walk(root);
  }
  const byTarget = new Map<string, UsageGroup>();
  const imports: RawEdge[] = [];
  for (const e of analysis.edges) {
    if (!inside.has(e.target) || inside.has(e.source)) continue;
    if (e.type === "import") {
      imports.push(e);
      continue;
    }
    let g = byTarget.get(e.target);
    if (!g) byTarget.set(e.target, (g = { target: e.target, count: 0, refs: [] }));
    g.count += e.weight;
    g.refs.push(e);
  }
  const groups = [...byTarget.values()].sort((a, b) => b.count - a.count);
  for (const g of groups) g.refs.sort((a, b) => a.source.localeCompare(b.source));
  // 调用 ⇒ 必然导入:已在调用组出现的文件不再重复列,只留"仅导入"差集提醒人工确认
  const callerFiles = new Set(groups.flatMap((g) => g.refs.map((r) => r.source.split("::")[0])));
  const importOnly = imports
    .filter((e) => !callerFiles.has(e.source.split("::")[0]))
    .sort((a, b) => a.source.localeCompare(b.source));
  const callCount = groups.reduce((s, g) => s + g.refs.length, 0);
  return { groups, importOnly, callCount, total: callCount + importOnly.length };
}

export interface OutgoingGroup {
  /** 被依赖的目标文件(聚合键) */
  file: string;
  /** 使用总次数(weight 之和) */
  count: number;
  /** 出向边明细(每条 = 一条叶子级边,target 为对方方法/类) */
  refs: RawEdge[];
}

export interface OutgoingResult {
  /** 按目标文件聚合,次数降序,截断到 maxGroups */
  groups: OutgoingGroup[];
  /** 出向调用/继承/框架边总处数 */
  callCount: number;
  /** 目标文件总数(截断前) */
  fileCount: number;
}

/** 与 computeUsages 对称的出向视角:选中子树内发出、落在子树外的 call/inherit/框架边。 */
export function computeOutgoing(
  analysis: Analysis,
  idx: TreeIndex,
  nodeId: string,
  maxGroups = 10,
): OutgoingResult {
  const root = idx.nodeMap.get(nodeId);
  const inside = new Set<string>([nodeId]);
  if (root) {
    const walk = (n: TreeNode) => {
      inside.add(n.id);
      n.children.forEach(walk);
    };
    walk(root);
  }
  const byFile = new Map<string, OutgoingGroup>();
  let callCount = 0;
  for (const e of analysis.edges) {
    if (!inside.has(e.source) || inside.has(e.target)) continue;
    if (e.type === "import") continue;
    const file = e.target.split("::")[0];
    let g = byFile.get(file);
    if (!g) byFile.set(file, (g = { file, count: 0, refs: [] }));
    g.count += e.weight;
    g.refs.push(e);
    callCount += 1;
  }
  const all = [...byFile.values()].sort((a, b) => b.count - a.count);
  for (const g of all) g.refs.sort((a, b) => b.weight - a.weight);
  return { groups: all.slice(0, maxGroups), callCount, fileCount: all.length };
}

/** 路径查询结果:节点链 + 沿途的边;direction 标记实际找到的方向 */
export interface PathResult {
  nodes: TreeNode[];
  edges: AggEdge[];
  direction: "forward" | "reverse";
}

/**
 * 两点之间最短调用路径(BFS,call+import+inherit 里只用 call)。
 * 起终点若是包/模块,按"其下任意叶子"匹配。先查 from->to,查不到再查 to->from。
 */
export function findPath(
  analysis: Analysis,
  idx: TreeIndex,
  fromId: string,
  toId: string,
): PathResult | null {
  const callEdges = analysis.edges.filter((e) => e.type === "call");
  const out = new Map<string, RawEdge[]>();
  for (const e of callEdges) {
    if (!out.has(e.source)) out.set(e.source, []);
    out.get(e.source)!.push(e);
  }

  // 节点及其全部后代 id(包/类作为起终点时展开成叶子集合)
  const descendants = (id: string): Set<string> => {
    const root = idx.nodeMap.get(id);
    const set = new Set<string>();
    if (!root) return set;
    const stack = [root];
    while (stack.length) {
      const n = stack.pop()!;
      set.add(n.id);
      stack.push(...n.children);
    }
    return set;
  };

  const bfs = (starts: Set<string>, goals: Set<string>): RawEdge[] | null => {
    const prev = new Map<string, RawEdge>();
    const visited = new Set(starts);
    let frontier = [...starts];
    if ([...starts].some((s) => goals.has(s))) return [];
    while (frontier.length) {
      const next: string[] = [];
      for (const id of frontier) {
        for (const e of out.get(id) ?? []) {
          if (visited.has(e.target)) continue;
          visited.add(e.target);
          prev.set(e.target, e);
          if (goals.has(e.target)) {
            const path: RawEdge[] = [];
            let cur = e.target;
            while (prev.has(cur) && !starts.has(cur)) {
              const pe = prev.get(cur)!;
              path.unshift(pe);
              cur = pe.source;
            }
            return path;
          }
          next.push(e.target);
        }
      }
      frontier = next;
    }
    return null;
  };

  const fromSet = descendants(fromId);
  const toSet = descendants(toId);
  let direction: PathResult["direction"] = "forward";
  let path = bfs(fromSet, toSet);
  if (path === null) {
    path = bfs(toSet, fromSet);
    direction = "reverse";
  }
  if (path === null) return null;

  const nodeIds = new Set<string>();
  for (const e of path) {
    nodeIds.add(e.source);
    nodeIds.add(e.target);
  }
  if (nodeIds.size === 0) {
    // 起终点重合/包含,退化为单节点
    nodeIds.add(direction === "forward" ? fromId : toId);
  }
  const nodes = [...nodeIds].map((id) => idx.nodeMap.get(id)).filter((n): n is TreeNode => !!n);
  const edges: AggEdge[] = path.map((e) => ({
    source: e.source,
    target: e.target,
    type: e.type,
    weight: e.weight,
    confidence: e.confidence,
    leaves: [e],
  }));
  return { nodes, edges, direction };
}

// ---------- 数据视图:核心数据对象及其创建/读取关系(schema v4) ----------

export interface DataObjectInfo {
  node: TreeNode;
  /** 使用度:指向该对象(含其成员)的边数 */
  usage: number;
}

/** 项目内全部数据对象(排除 test/docs 下的),按使用度降序 */
export function listDataObjects(analysis: Analysis, idx: TreeIndex): DataObjectInfo[] {
  const dataNodes = [...idx.nodeMap.values()].filter((n) => n.role === "data" && !isNoiseNode(n));
  if (dataNodes.length === 0) return [];
  // target -> 所属数据对象(自身或最近的 data 祖先)
  const ownerOf = (id: string): string | null => {
    let cur: string | undefined = id;
    while (cur !== undefined) {
      const n = idx.nodeMap.get(cur);
      if (n?.role === "data") return cur;
      cur = idx.parentMap.get(cur);
    }
    return null;
  };
  const usage = new Map<string, number>();
  for (const e of analysis.edges) {
    const owner = ownerOf(e.target);
    if (!owner || ownerOf(e.source)) continue;
    const sn = idx.nodeMap.get(e.source);
    if (!sn || isNoiseNode(sn)) continue; // 测试代码的引用不计入使用度
    usage.set(owner, (usage.get(owner) ?? 0) + e.weight);
  }
  return dataNodes
    .map((node) => ({ node, usage: usage.get(node.id) ?? 0 }))
    .sort((a, b) => b.usage - a.usage || a.node.name.localeCompare(b.node.name));
}

const DATA_STAR_MAX_NEIGHBORS = 30;

/**
 * 数据对象星形图:中心是数据对象,周围是创建它(调用类本身/构造器)
 * 与读取它(调用成员方法/import 引用)的节点。
 */
export function buildDataStar(
  analysis: Analysis,
  idx: TreeIndex,
  dataId: string,
): { nodes: TreeNode[]; edges: AggEdge[] } {
  const center = idx.nodeMap.get(dataId);
  if (!center) return { nodes: [], edges: [] };
  const memberIds = new Set<string>();
  const walk = (n: TreeNode) => {
    memberIds.add(n.id);
    n.children.forEach(walk);
  };
  walk(center);
  const ctorNames = new Set([center.name, "__init__", "<init>", "constructor"]);

  // source 节点 -> {create 权重, read 权重, 原始边}
  const bySource = new Map<string, { create: number; read: number; leaves: RawEdge[] }>();
  for (const e of analysis.edges) {
    if (!memberIds.has(e.target) || memberIds.has(e.source)) continue;
    const sn = idx.nodeMap.get(e.source);
    if (!sn || isNoiseNode(sn)) continue;
    let entry = bySource.get(e.source);
    if (!entry) {
      entry = { create: 0, read: 0, leaves: [] };
      bySource.set(e.source, entry);
    }
    const targetNode = idx.nodeMap.get(e.target);
    const isCreate =
      e.type === "call" && (e.target === dataId || ctorNames.has(targetNode?.name ?? ""));
    if (isCreate) entry.create += e.weight;
    else entry.read += e.weight;
    entry.leaves.push(e);
  }

  const ranked = [...bySource.entries()]
    .sort((a, b) => b[1].create + b[1].read - (a[1].create + a[1].read))
    .slice(0, DATA_STAR_MAX_NEIGHBORS);

  const nodes: TreeNode[] = [center];
  const edges: AggEdge[] = [];
  for (const [srcId, info] of ranked) {
    const sn = idx.nodeMap.get(srcId)!;
    nodes.push(sn);
    if (info.create > 0) {
      edges.push({
        source: srcId,
        target: dataId,
        type: "call",
        weight: info.create,
        leaves: info.leaves.filter((l) => l.type === "call"),
        dataRel: "create",
      });
    }
    if (info.read > 0) {
      edges.push({
        source: srcId,
        target: dataId,
        type: "call",
        weight: info.read,
        leaves: info.leaves,
        dataRel: "read",
      });
    }
  }
  return { nodes, edges };
}

// ---------- 场景走读:从入口沿 call 边生成"有顺序的阅读路线" ----------

export interface WalkStep {
  /** 调用层级(0 = 入口的直接调用) */
  depth: number;
  caller: string;
  /** 被调用节点 id;为空字符串时表示"折叠占位"步骤 */
  callee: string;
  /** 调用点行号(caller 所在文件内),分析器未记录时为 null */
  line: number | null;
  /** 该 callee 已在前面步骤展开过,本步不再重复展开 */
  revisit: boolean;
  /** 此步为折叠占位时,被折叠的次要调用数 */
  foldedCount?: number;
}

export interface Walkthrough {
  entryId: string;
  steps: WalkStep[];
  truncated: boolean;
}

const WALK_MAX_DEPTH = 4;
const WALK_MAX_STEPS = 120;
const WALK_MAX_CALLS_PER_NODE = 8;

/**
 * 从入口函数沿 call 边 DFS 生成走读路线。
 * 同一函数内的调用按调用点行号升序 = 近似执行顺序;
 * 单个函数的调用超过上限时按 callee 核心度保留,其余折叠为一条占位步骤;
 * 已展开过的 callee 标记 revisit 不再深入(防环、防重复)。
 */
export function buildWalkthrough(
  analysis: Analysis,
  idx: TreeIndex,
  entryId: string,
  corenessScores: Record<string, number> | null,
): Walkthrough {
  const out = new Map<string, RawEdge[]>();
  for (const e of analysis.edges) {
    if (e.type !== "call" || e.source === e.target) continue;
    if (!out.has(e.source)) out.set(e.source, []);
    out.get(e.source)!.push(e);
  }

  const expanded = new Set<string>([entryId]);
  const steps: WalkStep[] = [];
  let truncated = false;

  const visit = (nodeId: string, depth: number) => {
    if (depth >= WALK_MAX_DEPTH || truncated) return;
    let events: { edge: RawEdge; line: number | null }[] = [];
    for (const e of out.get(nodeId) ?? []) {
      const t = idx.nodeMap.get(e.target);
      if (!t || isNoiseNode(t)) continue;
      if (e.lines && e.lines.length > 0) {
        for (const ln of e.lines) events.push({ edge: e, line: ln });
      } else {
        events.push({ edge: e, line: null });
      }
    }
    events.sort(
      (a, b) => (a.line ?? Number.MAX_SAFE_INTEGER) - (b.line ?? Number.MAX_SAFE_INTEGER),
    );
    let folded = 0;
    if (events.length > WALK_MAX_CALLS_PER_NODE) {
      const ranked = events
        .map((ev, i) => ({ i, s: corenessScores?.[ev.edge.target] ?? 0 }))
        .sort((a, b) => b.s - a.s);
      const keep = new Set(ranked.slice(0, WALK_MAX_CALLS_PER_NODE).map((x) => x.i));
      folded = events.length - WALK_MAX_CALLS_PER_NODE;
      events = events.filter((_, i) => keep.has(i));
    }
    for (const ev of events) {
      if (steps.length >= WALK_MAX_STEPS) {
        truncated = true;
        return;
      }
      const callee = ev.edge.target;
      const revisit = expanded.has(callee);
      steps.push({ depth, caller: nodeId, callee, line: ev.line, revisit });
      if (!revisit) {
        expanded.add(callee);
        visit(callee, depth + 1);
      }
    }
    if (folded > 0 && steps.length < WALK_MAX_STEPS) {
      steps.push({
        depth,
        caller: nodeId,
        callee: "",
        line: null,
        revisit: false,
        foldedCount: folded,
      });
    }
  };

  visit(entryId, 0);
  return { entryId, steps, truncated };
}

/** 结构视图下的可见节点(应用噪声过滤)。 */
export function visibleChildren(focus: TreeNode, filters: GraphFilters): TreeNode[] {
  let kids = focus.children;
  if (filters.hideNoise) kids = kids.filter((n) => !isNoiseNode(n));
  return kids;
}

/** 名字的缩写串:驼峰大写字母 + 下划线/连字符后的首字母,如 getUserById -> gubi */
function abbrevOf(name: string): string {
  let out = name[0] ?? "";
  for (let i = 1; i < name.length; i++) {
    const c = name[i];
    if (c >= "A" && c <= "Z") out += c;
    else if ((name[i - 1] === "_" || name[i - 1] === "-") && /[a-zA-Z]/.test(c)) out += c;
  }
  return out.toLowerCase();
}

export interface SearchHit {
  node: TreeNode;
  score: number;
}

/**
 * 节点搜索:精确 > 前缀 > 子串 > 驼峰缩写;最近访问过的节点加分。
 * 返回按分数降序的命中列表(上限 limit)。
 */
export function searchNodes(
  idx: TreeIndex,
  query: string,
  recentIds: string[] = [],
  limit = 30,
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const recentRank = new Map(recentIds.map((id, i) => [id, recentIds.length - i]));
  const hits: SearchHit[] = [];
  for (const n of idx.nodeMap.values()) {
    if (n.kind === "project") continue;
    const name = n.name.toLowerCase();
    let score: number;
    if (name === q) score = 100;
    else if (name.startsWith(q)) score = 80;
    else if (name.includes(q)) score = 60;
    else if (abbrevOf(n.name).startsWith(q)) score = 40;
    else continue;
    score += (recentRank.get(n.id) ?? 0) * 2; // 最近访问优先
    if (n.kind === "class" || n.kind === "function") score += 5; // 通常搜的是符号而非目录
    hits.push({ node: n, score });
  }
  hits.sort((a, b) => b.score - a.score || a.node.name.length - b.node.name.length);
  return hits.slice(0, limit);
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

// ---------- 代码内跳转定义(Ctrl+Click / F12) ----------

/** 节点 id 末段符号名:Java 签名去参数括号,如 a/B.java::B.foo(int) -> foo */
export function symbolNameOf(id: string): string {
  const qual = id.includes("::") ? id.slice(id.indexOf("::") + 2) : id;
  const last = qual.split(".").pop() ?? qual;
  return last.replace(/\(.*\)$/, "");
}

/** 行号 -> 该行可跳转的 {词, 目标节点} 候选 */
export type JumpIndex = Map<number, { word: string; targetId: string }[]>;

/**
 * 为单个文件建跳转索引:出向 call/inherit 边按调用点行号记目标方法名,
 * import 边按导入行 + 使用点行号记各符号名(符号能定位到目标文件内的定义节点时用之)。
 */
export function buildJumpIndex(edges: RawEdge[], path: string, idx: TreeIndex): JumpIndex {
  const map: JumpIndex = new Map();
  const add = (line: number, word: string, targetId: string) => {
    if (!word) return;
    let list = map.get(line);
    if (!list) {
      list = [];
      map.set(line, list);
    }
    if (!list.some((c) => c.word === word && c.targetId === targetId)) {
      list.push({ word, targetId });
    }
  };
  const prefix = path + "::";
  for (const e of edges) {
    if (e.source !== path && !e.source.startsWith(prefix)) continue;
    if (!e.lines?.length && !e.ref_lines?.length) continue;
    if (e.type === "import") {
      const symbols = e.symbols ?? [];
      const lines = [...(e.lines ?? []), ...(e.ref_lines ?? [])];
      for (const ln of lines) {
        if (symbols.length === 0) {
          add(ln, symbolNameOf(e.target), e.target);
          continue;
        }
        for (const s of symbols) {
          const symbolNode = `${e.target}::${s}`;
          add(ln, s, idx.nodeMap.has(symbolNode) ? symbolNode : e.target);
        }
      }
    } else {
      const word = symbolNameOf(e.target);
      for (const ln of e.lines ?? []) add(ln, word, e.target);
    }
  }
  return map;
}

/** 全局符号名索引(类/函数):兜底跳转用,名字 -> 节点 id 列表 */
export function buildNameIndex(idx: TreeIndex): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const n of idx.nodeMap.values()) {
    if (n.kind !== "class" && n.kind !== "function") continue;
    const list = map.get(n.name);
    if (list) list.push(n.id);
    else map.set(n.name, [n.id]);
  }
  return map;
}

/**
 * 解析跳转目标:优先当前行的边记录(词精确匹配 > 行上唯一候选),
 * 兜底全局同名类/函数(候选过多视为歧义,返回前 8 个由用户选)。
 */
export function resolveJump(
  jumpIdx: JumpIndex,
  nameIdx: Map<string, string[]>,
  line: number,
  word: string,
): string[] {
  const atLine = jumpIdx.get(line) ?? [];
  const exact = atLine.filter((c) => c.word === word);
  if (exact.length > 0) return [...new Set(exact.map((c) => c.targetId))];
  if (atLine.length === 1) return [atLine[0].targetId];
  const global = nameIdx.get(word) ?? [];
  return global.slice(0, 8);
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
  focusSelected: false,
  hideHeuristic: false,
  skeletonOnly: false,
  showFramework: true,
  showExternal: true,
  callDepth: 2,
  chainDirection: "out",
};

// 过滤器 <-> URL hash 的紧凑编码:10 位开关 + 深度 + 方向,如 "1101100111-2-out"
// (兼容旧 6-9 位格式:缺省位取默认值;showExternal 追加在末位)
const FILTER_BOOL_KEYS = [
  "hideNoise",
  "showCall",
  "showImport",
  "showInherit",
  "egoOnly",
  "hideHeuristic",
  "skeletonOnly",
  "showFramework",
  "focusSelected",
  "showExternal",
] as const;

/** 与默认值一致时返回 null(URL 里省略该参数) */
export function encodeFilters(f: GraphFilters): string | null {
  const enc = (x: GraphFilters) =>
    `${FILTER_BOOL_KEYS.map((k) => (x[k] ? "1" : "0")).join("")}-${x.callDepth}-${x.chainDirection}`;
  const s = enc(f);
  return s === enc(DEFAULT_FILTERS) ? null : s;
}

export function decodeFilters(s: string): GraphFilters | null {
  const m = /^([01]{6,10})-(\d)-(out|in|both)$/.exec(s);
  if (!m) return null;
  const f = { ...DEFAULT_FILTERS };
  FILTER_BOOL_KEYS.forEach((k, i) => {
    if (i < m[1].length) f[k] = m[1][i] === "1";
  });
  f.callDepth = Math.min(6, Math.max(1, Number(m[2])));
  f.chainDirection = m[3] as GraphFilters["chainDirection"];
  return f;
}

export interface ViewResult {
  nodes: TreeNode[];
  edges: AggEdge[];
  /** 原图展开:节点 id -> 其可见子节点(仅结构视图) */
  expandedChildren: Map<string, TreeNode[]>;
  /** 「仅相关边」当前隐藏的聚合边数(提示条用) */
  egoHidden?: number;
  /** 「聚焦选中」当前隐藏的无关节点数(提示条用) */
  focusHidden?: number;
  /** LOD 聚合:单层节点超阈值时被折叠的节点数(提示条用) */
  lodHidden?: number;
  /** 边 LOD:超阈值时被省略的低权重聚合边数(提示条用) */
  lodEdgeHidden?: number;
  /** 文件/类下钻时追加的外部边界文件节点 id(灰色样式区分) */
  externalIds?: Set<string>;
  /** 超出每方向上限未显示的外部文件数(提示条用) */
  externalHidden?: number;
}

/** 单层最多渲染的节点数(超出按核心度截断,其余走结构树) */
export const LOD_MAX_NODES = 80;
/** 单层最多渲染的聚合边数(超出按权重截断) */
export const LOD_MAX_EDGES = 400;

/** 边 LOD:超阈值时保留权重 top-K(与选中节点相连的边始终保留)。 */
export function applyEdgeLod(
  edges: AggEdge[],
  selectedId: string | null,
): { edges: AggEdge[]; hidden: number } {
  if (edges.length <= LOD_MAX_EDGES) return { edges, hidden: 0 };
  const ranked = [...edges].sort((a, b) => b.weight - a.weight);
  const kept = ranked.slice(0, LOD_MAX_EDGES);
  if (selectedId) {
    for (const e of ranked.slice(LOD_MAX_EDGES)) {
      if (e.source === selectedId || e.target === selectedId) kept.push(e);
    }
  }
  return { edges: kept, hidden: edges.length - kept.length };
}

/**
 * 图 LOD:单层节点超过阈值时只保留核心度 top-N(无核心度按子节点数),
 * 选中节点始终保留。返回保留节点与被折叠数。
 */
export function applyLod(
  nodes: TreeNode[],
  scores: Record<string, number> | null,
  selectedId: string | null,
): { nodes: TreeNode[]; hidden: number } {
  if (nodes.length <= LOD_MAX_NODES) return { nodes, hidden: 0 };
  const rank = (n: TreeNode) => scores?.[n.id] ?? n.children.length / 1e6;
  const ranked = [...nodes].sort((a, b) => rank(b) - rank(a));
  const kept = new Set(ranked.slice(0, LOD_MAX_NODES).map((n) => n.id));
  if (selectedId) kept.add(selectedId);
  const visible = nodes.filter((n) => kept.has(n.id));
  return { nodes: visible, hidden: nodes.length - visible.length };
}

/** 只看骨架:保留当前层核心度 top 20% 的节点(至少 5 个,选中节点始终保留) */
export function applySkeleton(
  nodes: TreeNode[],
  scores: Record<string, number>,
  selectedId: string | null,
): TreeNode[] {
  if (nodes.length <= 5) return nodes;
  const keep = Math.max(5, Math.ceil(nodes.length * 0.2));
  const ranked = [...nodes].sort((a, b) => (scores[b.id] ?? 0) - (scores[a.id] ?? 0));
  const kept = new Set(ranked.slice(0, keep).map((n) => n.id));
  if (selectedId) kept.add(selectedId);
  return nodes.filter((n) => kept.has(n.id));
}

// ---------- 文件/类下钻的外部边界节点 ----------

/** 每方向(调用方/被调方)最多显示的外部文件数 */
export const BOUNDARY_MAX_PER_DIR = 10;

export interface BoundaryResult {
  /** 外部文件节点(真实树节点,单击看代码/双击下钻天然可用) */
  nodes: TreeNode[];
  edges: AggEdge[];
  externalIds: Set<string>;
  /** 超出每方向上限未显示的外部文件数 */
  externalHidden: number;
}

/** 焦点是否为文件/类级(下钻后跨文件边有边界叙事价值的层) */
export function isFileLevelFocus(focus: TreeNode): boolean {
  return (
    (focus.kind === "module" || focus.kind === "class" || focus.kind === "function") &&
    !!focus.path
  );
}

/**
 * 计算焦点子树的外部边界:恰有一端在子树内的边,外部端聚合到其文件级祖先,
 * 内部端落到当前层锚点;每方向按权重取前 BOUNDARY_MAX_PER_DIR 个外部文件。
 */
export function computeBoundary(
  analysis: Analysis,
  idx: TreeIndex,
  focusId: string,
  filters: GraphFilters,
  internalVisible: Set<string>,
): BoundaryResult {
  const memo = new Map<string, boolean>();
  const inSubtree = (id: string): boolean => {
    const c = memo.get(id);
    if (c !== undefined) return c;
    let cur: string | undefined = id;
    let r = false;
    while (cur !== undefined) {
      if (cur === focusId) {
        r = true;
        break;
      }
      cur = idx.parentMap.get(cur);
    }
    memo.set(id, r);
    return r;
  };

  interface Agg {
    edge: AggEdge;
    ext: string;
    dir: "in" | "out";
  }
  const aggs = new Map<string, Agg>();
  const extWeight: Record<"in" | "out", Map<string, number>> = {
    in: new Map(),
    out: new Map(),
  };
  for (const e of filterEdgeTypes(analysis.edges, filters)) {
    const sIn = inSubtree(e.source);
    const tIn = inSubtree(e.target);
    if (sIn === tIn) continue;
    const extEnd = sIn ? e.target : e.source;
    const intEnd = sIn ? e.source : e.target;
    const extFile = extEnd.includes("::") ? extEnd.slice(0, extEnd.indexOf("::")) : extEnd;
    const extNode = idx.nodeMap.get(extFile);
    if (!extNode) continue;
    if (filters.hideNoise && isNoiseNode(extNode)) continue;
    // 内部端落到当前层锚点;端点就是焦点自身(如整模块导入)时无锚点,跳过
    const anchor = intEnd === focusId ? null : ancestorUnderFocus(intEnd, focusId, idx);
    if (!anchor || !internalVisible.has(anchor)) continue;
    const dir: "in" | "out" = sIn ? "out" : "in";
    const source = dir === "in" ? extFile : anchor;
    const target = dir === "in" ? anchor : extFile;
    const key = `${source}\u0000${target}\u0000${e.type}`;
    let a = aggs.get(key);
    if (!a) {
      a = {
        edge: {
          source,
          target,
          type: e.type,
          weight: 0,
          confidence: e.confidence,
          leaves: [],
          via: e.via ?? undefined,
        },
        ext: extFile,
        dir,
      };
      aggs.set(key, a);
    }
    a.edge.weight += e.weight;
    a.edge.leaves.push(e);
    if (e.confidence !== "heuristic") a.edge.confidence = e.confidence;
    if (a.edge.via !== (e.via ?? undefined)) a.edge.via = undefined;
    extWeight[dir].set(extFile, (extWeight[dir].get(extFile) ?? 0) + e.weight);
  }

  const topN = (m: Map<string, number>) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, BOUNDARY_MAX_PER_DIR)
      .map(([f]) => f);
  const keptExt = new Set([...topN(extWeight.in), ...topN(extWeight.out)]);
  const allExt = new Set([...extWeight.in.keys(), ...extWeight.out.keys()]);
  const edges = [...aggs.values()].filter((a) => keptExt.has(a.ext)).map((a) => a.edge);
  const nodes = [...keptExt].map((f) => idx.nodeMap.get(f)!).filter(Boolean);
  return {
    nodes,
    edges,
    externalIds: keptExt,
    externalHidden: allExt.size - keptExt.size,
  };
}

export function computeView(
  analysis: Analysis,
  idx: TreeIndex,
  focusId: string,
  selectedId: string | null,
  mode: ViewMode,
  filters: GraphFilters,
  expandedIds: string[] = [],
  corenessScores: Record<string, number> | null = null,
): ViewResult {
  const none = new Map<string, TreeNode[]>();
  // path 模式由 App 层直接用 findPath 的结果渲染,不走 computeView
  if (mode === "path") return { nodes: [], edges: [], expandedChildren: none };
  if (mode === "data") {
    if (!selectedId || idx.nodeMap.get(selectedId)?.role !== "data")
      return { nodes: [], edges: [], expandedChildren: none };
    return { ...buildDataStar(analysis, idx, selectedId), expandedChildren: none };
  }
  if (mode === "callchain") {
    if (!selectedId) return { nodes: [], edges: [], expandedChildren: none };
    return {
      ...buildCallChain(analysis, idx, selectedId, filters.callDepth, filters),
      expandedChildren: none,
    };
  }
  const focus = idx.nodeMap.get(focusId) ?? analysis.tree;
  let nodes = visibleChildren(focus, filters);
  // 聚焦选中:隐藏与选中节点无任何边相连的节点。为不误伤邻居,
  // 骨架/节点 LOD 延后到聚焦过滤之后(懒模式下边在服务端,节点过滤由 App 层做)
  const focusMode = filters.focusSelected && !!selectedId;
  if (!focusMode && filters.skeletonOnly && corenessScores) {
    nodes = applySkeleton(nodes, corenessScores, selectedId);
  }
  // LOD:单层节点超阈值时按核心度截断,其余从结构树进入(大目录不再卡渲染)
  let lodHidden = 0;
  if (!focusMode) {
    const lod = applyLod(nodes, corenessScores, selectedId);
    nodes = lod.nodes;
    lodHidden = lod.hidden;
  }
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
  const stats = { egoHidden: 0 };
  const effFilters = focusMode ? { ...filters, egoOnly: true } : filters;
  let edges = aggregateEdges(
    analysis.edges,
    focusId,
    idx,
    effFilters,
    selectedId,
    expandedSet,
    stats,
  );
  let focusHidden = 0;
  if (focusMode && selectedId && !analysis.lazy) {
    const keep = focusKeepSet(edges, selectedId, focusId, idx, expandedSet);
    const before = nodes.length;
    nodes = nodes.filter(
      (n) => keep.has(n.id) || (expandedChildren.get(n.id)?.some((k) => keep.has(k.id)) ?? false),
    );
    focusHidden = before - nodes.length;
    // 聚焦后节点通常很少,LOD 兜底防极端稠密层
    const lod = applyLod(nodes, corenessScores, selectedId);
    nodes = lod.nodes;
    lodHidden = lod.hidden;
  }
  if ((filters.skeletonOnly && corenessScores) || lodHidden > 0 || focusHidden > 0) {
    const visible = new Set(nodes.map((n) => n.id));
    for (const [gid, kids] of expandedChildren) {
      if (visible.has(gid)) kids.forEach((k) => visible.add(k.id));
    }
    edges = edges.filter((e) => visible.has(e.source) && visible.has(e.target));
  }
  const edgeLod = applyEdgeLod(edges, selectedId);
  edges = edgeLod.edges;
  // 文件/类下钻:追加外部调用方/被调方边界节点(边 LOD 之后,不被低频截断挤掉)
  let externalIds: Set<string> | undefined;
  let externalHidden = 0;
  if (!analysis.lazy && filters.showExternal && isFileLevelFocus(focus)) {
    const visible = new Set(nodes.map((n) => n.id));
    const b = computeBoundary(analysis, idx, focusId, filters, visible);
    if (b.nodes.length > 0) {
      nodes = [...nodes, ...b.nodes];
      edges = [...edges, ...b.edges];
    }
    externalIds = b.externalIds;
    externalHidden = b.externalHidden;
  }
  return {
    nodes,
    edges,
    expandedChildren,
    egoHidden: stats.egoHidden,
    focusHidden,
    lodHidden,
    lodEdgeHidden: edgeLod.hidden,
    externalIds,
    externalHidden,
  };
}

/**
 * 聚焦选中:根据"仅相关边"过滤后的聚合边,收集应保留的节点 id
 * (选中节点在当前层的锚点 + 所有相关边端点)。
 */
export function focusKeepSet(
  edges: AggEdge[],
  selectedId: string,
  focusId: string,
  idx: TreeIndex,
  expandedSet: Set<string> = new Set(),
): Set<string> {
  const selAnc = ancestorUnderFocus(selectedId, focusId, idx) ?? selectedId;
  const keep = new Set<string>([selAnc]);
  // 原图展开时选中节点的锚点可能落在展开组的子节点上,两级都保留
  if (expandedSet.has(selAnc) && selectedId !== selAnc) {
    const deeper = ancestorUnderFocus(selectedId, selAnc, idx);
    if (deeper) keep.add(deeper);
  }
  for (const e of edges) {
    keep.add(e.source);
    keep.add(e.target);
  }
  return keep;
}

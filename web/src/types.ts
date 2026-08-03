export type NodeKind = "project" | "package" | "module" | "class" | "function";

export interface NodeField {
  name: string;
  type?: string;
}

export interface TreeNode {
  id: string;
  kind: NodeKind;
  name: string;
  path?: string;
  start_line?: number;
  end_line?: number;
  signature?: string;
  docstring?: string;
  /** v4:"data" 表示核心数据对象(dataclass/Entity/interface 等) */
  role?: "data" | null;
  /** v4:数据对象的字段清单 */
  fields?: NodeField[] | null;
  children: TreeNode[];
}

export type EdgeType = "call" | "import" | "inherit";
export type EdgeConfidence = "certain" | "heuristic";

export interface RawEdge {
  source: string;
  target: string;
  type: EdgeType;
  weight: number;
  confidence?: EdgeConfidence;
  /** 调用点/导入语句行号(source 所在文件内,schema v3 起) */
  lines?: number[] | null;
  /** v4:框架隐形边标注 di|task|event|mq(普通边为空) */
  via?: string | null;
  /** v5:import 边具体导入的符号名清单 */
  symbols?: string[] | null;
  /** import 边:导入符号在 source 模块内的使用点行号(不含 import 语句行) */
  ref_lines?: number[] | null;
}

export interface PositionEntry {
  start: number;
  end: number;
  node: string;
}

export interface AiEntry {
  feature: string;
  node: string;
  reason: string;
}

export interface AiState {
  overview_md: string | null;
  entries: AiEntry[];
  annotations: Record<string, string>;
}

/** 模块业务概念标注:AI 批量生成或用户双击改写 */
export interface ModuleNote {
  text: string;
  source: "ai" | "user";
}

/** 大项目懒加载模式:服务端返回的聚合边(叶明细点边时另拉) */
export interface LazyAggEdge {
  source: string;
  target: string;
  type: RawEdge["type"];
  weight: number;
  /** 构成该聚合边的叶边条数 */
  count: number;
  via?: string | null;
  confidence?: RawEdge["confidence"] | null;
}

// ---------- 用户理解层(understanding.json) ----------

/** 故事线单步:锚定节点(可选到代码行)+ 用户讲解 */
export interface StoryStep {
  node: string;
  line?: number | null;
  text: string;
}

/** 用户手工编排的走读故事线 */
export interface Story {
  id: string;
  title: string;
  steps: StoryStep[];
}

/** 命名视图:当前图状态快照(焦点/展开/手动布局) */
export interface SavedView {
  id: string;
  name: string;
  nodes: string[];
  positions: Record<string, [number, number]>;
  labels: string[];
}

/** 项目级用户理解层数据 */
export interface Understanding {
  notes: Record<string, string>;
  stories: Story[];
  views: SavedView[];
  /** 引用了但当前分析树中已不存在的节点 id(重分析后失效锚点) */
  dead_nodes: string[];
}

/** 静态识别的框架入口 */
export interface Entrypoint {
  kind: "http" | "main" | "rpc" | "udf";
  method: string;
  path: string;
  node: string;
}

export interface HealthDeadFn {
  node: string;
  name: string;
  path: string;
  start_line?: number;
  lines: number;
}

export interface HealthOversized {
  node: string;
  name: string;
  kind: string;
  path: string;
  start_line?: number;
  lines: number;
}

export interface HealthReport {
  dead_functions: HealthDeadFn[];
  dead_count: number;
  cycles: { modules: string[]; size: number }[];
  cycle_count: number;
  oversized: HealthOversized[];
}

export interface Hotspot {
  path: string;
  commits: number;
  lines: number;
  score: number;
}

/** 核心度报告:节点 0-1 分数 + 构成明细 + Git 热点文件榜 */
export interface CorenessReport {
  scores: Record<string, number>;
  /** node id -> [PageRank, fan-in, 入口可达, Git 热点](各自 0-1) */
  components: Record<string, number[]>;
  hotspots: Hotspot[];
  git: boolean;
}

export interface Analysis {
  schema_version: number;
  project: {
    id?: string;
    name: string;
    root: string;
    language: string;
    analyzed_at: string;
    stats: { files: number; nodes: number; edges: number };
    classpath_jars?: number;
  };
  tree: TreeNode;
  edges: RawEdge[];
  position_index: Record<string, PositionEntry[]>;
  file_hashes?: Record<string, string>;
  entrypoints?: Entrypoint[];
  ai?: AiState;
  /** 大项目懒加载模式:edges 为空,边数据改走 /api/graph/* 按需查询 */
  lazy?: boolean;
  /** 懒加载模式下服务端持有的全量边数 */
  lazy_edge_count?: number;
}

export interface FileContent {
  path: string;
  abs_path: string;
  content: string;
}

export interface ProjectMeta {
  id: string;
  name: string;
  root: string;
  language: string;
  analyzed_at?: string;
  stats?: { files: number; nodes: number; edges: number };
}

export interface Staleness {
  stale: boolean;
  reason?: string;
  changed: string[];
  removed: string[];
  added: string[];
  changed_count?: number;
  removed_count?: number;
  added_count?: number;
}

export type ViewMode = "structure" | "callchain" | "path" | "data";

/** 调用链方向:out=它调用谁(下游), in=谁调用它(上游), both=双向 */
export type ChainDirection = "out" | "in" | "both";

export interface GraphFilters {
  hideNoise: boolean; // 隐藏 test/docs/example
  showCall: boolean;
  showImport: boolean;
  showInherit: boolean;
  egoOnly: boolean; // 只显示与选中节点相关的边
  focusSelected: boolean; // 聚焦选中:隐藏与选中节点无任何边相连的节点
  hideHeuristic: boolean; // 隐藏启发式边
  skeletonOnly: boolean; // 只看骨架:仅保留当前层核心度靠前的节点
  showFramework: boolean; // 显示框架隐形边(DI/异步任务/事件/MQ)
  showExternal: boolean; // 文件/类下钻时显示外部调用方/被调方边界节点
  callDepth: number; // 调用链深度
  chainDirection: ChainDirection; // 调用链方向
}

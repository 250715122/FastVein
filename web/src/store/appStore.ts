import { create } from "zustand";
import {
  activateProject,
  aiExplain,
  aiOverview,
  fetchAnalysis,
  fetchCoreness,
  fetchEdgeLeaves,
  fetchFile,
  fetchModuleNotes,
  fetchViewEdges,
  generateModuleNotes,
  saveModuleNote,
  fetchHealthReport,
  fetchProjects,
  fetchStaleness,
  requestAnalyze,
} from "../api";
import {
  DEFAULT_FILTERS,
  decodeFilters,
  fileOfNode,
  findNodeAtLine,
  indexTree,
  lazyToAggEdges,
  type AggEdge,
  type TreeIndex,
} from "../model";
import type {
  Analysis,
  CorenessReport,
  FileContent,
  GraphFilters,
  HealthReport,
  ModuleNote,
  ProjectMeta,
  Staleness,
  TreeNode,
  ViewMode,
} from "../types";

export interface AiDrawerState {
  open: boolean;
  title: string;
  loading: boolean;
  markdown: string;
  entries: import("../types").AiEntry[];
  error: string | null;
  onRegenerate?: () => void;
}

const CLOSED_DRAWER: AiDrawerState = {
  open: false,
  title: "",
  loading: false,
  markdown: "",
  entries: [],
  error: null,
};

/** 浏览历史快照:记录一次视图状态,支持后退/前进 */
interface ViewSnapshot {
  mode: ViewMode;
  focusId: string;
  selectedId: string | null;
}

/** 图上节点右键菜单的锚点 */
export interface CtxMenuState {
  nodeId: string;
  x: number;
  y: number;
}

const MAX_RECENT_FILES = 8;
const MAX_RECENT_NODES = 20;

// ---- 布局偏好持久化(localStorage,读失败一律回退默认) ----

function loadSavedFilters(): GraphFilters {
  try {
    const raw = localStorage.getItem("codemap.filters");
    if (!raw) return DEFAULT_FILTERS;
    return { ...DEFAULT_FILTERS, ...(JSON.parse(raw) as Partial<GraphFilters>) };
  } catch {
    return DEFAULT_FILTERS;
  }
}

function loadSavedSidebar(): boolean {
  try {
    return localStorage.getItem("codemap.sidebarOpen") === "1";
  } catch {
    return false;
  }
}

interface AppState {
  analysis: Analysis | null;
  idx: TreeIndex | null;
  loading: boolean;
  error: string | null;

  focusId: string;
  selectedId: string | null;
  file: FileContent | null;
  highlight: { start: number; end: number } | null;

  mode: ViewMode;
  filters: GraphFilters;
  query: string;
  /** 结构视图下"原图展开"的节点 id 列表(随焦点层级切换清空) */
  expandedIds: string[];

  past: ViewSnapshot[];
  future: ViewSnapshot[];

  staleness: Staleness | null;
  projects: ProjectMeta[];
  refreshing: boolean;

  aiDrawer: AiDrawerState;

  entryOpen: boolean;
  healthOpen: boolean;
  healthReport: HealthReport | null;
  healthLoading: boolean;
  healthError: string | null;

  /** 核心度报告(分析加载后异步获取,失败不阻塞) */
  coreness: CorenessReport | null;

  /** 模块业务概念标注(AI 批量生成 + 用户改写,零成本默认只读缓存) */
  moduleNotes: Record<string, ModuleNote>;
  annotating: boolean;

  /** 新项目导读向导当前步骤(-1=关闭,0..3) */
  tourStep: number;

  /** 右侧代码区是否收起(持久化;双击带代码的节点会自动展开) */
  codeCollapsed: boolean;

  /** 结构树侧栏是否展开 */
  sidebarOpen: boolean;
  /** 图上节点右键菜单(null=关闭) */
  ctxMenu: CtxMenuState | null;
  /** 点击聚合边后展示的明细(null=关闭) */
  edgeDetail: AggEdge | null;
  /** 用法清单(被谁调用/导入)的目标节点 id(null=关闭) */
  usagesNodeId: string | null;
  /** 最近打开的文件路径(新的在前) */
  recentFiles: string[];
  /** 最近访问过的节点 id(搜索加权用,新的在前) */
  recentNodeIds: string[];
  /** 路径查询的起点/终点节点 id */
  pathFrom: string | null;
  pathTo: string | null;
  /** 跳转落点脉冲:目标节点 id + 触发序号(动画重放用) */
  pulse: { id: string; seq: number } | null;

  /** 场景走读:入口节点 id(null=面板关闭)与当前步骤下标(-1=未开始) */
  walkEntryId: string | null;
  walkStepIdx: number;

  /** 懒加载模式:当前焦点层的服务端聚合边(null=尚未加载) */
  lazyEdges: AggEdge[] | null;
  /** 懒加载模式:视图边请求进行中 */
  lazyLoading: boolean;

  // --- actions ---
  init: () => Promise<void>;
  setAnalysis: (a: Analysis | null) => void;
  setQuery: (q: string) => void;
  setMode: (m: ViewMode) => void;
  setFilters: (f: GraphFilters) => void;
  setFocusId: (id: string) => void;
  toggleExpand: (node: TreeNode) => void;

  openNodeCode: (node: TreeNode) => Promise<void>;
  selectNode: (node: TreeNode) => void;
  /** 点击画布空白处取消选中(不清代码区,只清选中态;egoOnly 下恢复全量边) */
  clearSelection: () => void;
  drillNode: (node: TreeNode) => void;
  lineClick: (path: string, line: number) => void;
  gotoNode: (node: TreeNode) => void;

  reloadProjects: () => Promise<void>;
  refreshStaleness: () => Promise<void>;
  refreshIncremental: (force?: boolean) => Promise<void>;
  switchProject: (id: string) => Promise<void>;
  startNewProject: () => void;

  goBack: () => void;
  goForward: () => void;

  toggleEntryPanel: () => void;
  toggleHealthPanel: () => void;
  gotoNodeId: (id: string) => void;
  chainFromNodeId: (id: string) => void;

  toggleSidebar: () => void;
  openCtxMenu: (nodeId: string, x: number, y: number) => void;
  closeCtxMenu: () => void;
  openEdgeDetail: (edge: AggEdge) => void;
  closeEdgeDetail: () => void;
  /** 懒加载模式:按当前焦点/展开状态拉取服务端聚合边 */
  refreshLazyEdges: () => Promise<void>;
  openUsages: (nodeId: string) => void;
  closeUsages: () => void;
  /** 打开文件并把某一行滚动到高亮位置(边明细跳转调用点用) */
  openFileAtLine: (path: string, line: number) => Promise<void>;
  /** 打开文件(最近文件 tab 用),不改动图选中态 */
  openFilePath: (path: string) => Promise<void>;
  /** 关闭一个文件标签;若关的是当前文件则切到下一个,没有了就清空代码区 */
  closeRecentFile: (path: string) => void;
  setPathFrom: (id: string) => void;
  runPathTo: (id: string) => void;
  /** 一步到位查路径(Shift+点击) */
  pathBetween: (fromId: string, toId: string) => void;
  swapPath: () => void;
  exitPath: () => void;
  /** 从 URL hash 恢复视图状态(首次加载用) */
  applyHashState: () => void;

  startWalkthrough: (entryId: string) => void;
  closeWalkthrough: () => void;
  setWalkStep: (i: number) => void;
  /** 走读步骤联动:图选中 callee 并脉冲,代码跳到 caller 的调用行 */
  walkJump: (calleeId: string, callerPath: string | null, line: number | null) => void;

  setCodeCollapsed: (v: boolean) => void;

  /** 打开导读向导(顶栏按钮或首次打开项目自动触发) */
  startTour: () => void;
  /** 进入导读某一步并执行该步的视图副作用 */
  setTourStep: (step: number) => void;
  /** 结束导读:还原向导改过的视图状态;markSeen 时记住本项目已看过 */
  endTour: (opts?: { never?: boolean }) => void;

  /** 一次 LLM 调用批量标注模块业务概念(结果缓存,重复点击直接返回) */
  annotateModules: (force?: boolean) => Promise<void>;
  /** 人工改写单条标注(空文本=删除) */
  editModuleNote: (nodeId: string, text: string) => Promise<void>;

  openOverview: (force: boolean) => void;
  openExplain: (
    payload: { path?: string; start_line?: number; end_line?: number; node_id?: string },
    title: string,
  ) => void;
  closeAiDrawer: () => void;
}

export const useAppStore = create<AppState>((set, get) => {
  /** 导航动作发生前调用:当前视图入历史栈,并清空前进栈 */
  const pushHistory = () => {
    const s = get();
    set({
      past: [...s.past, { mode: s.mode, focusId: s.focusId, selectedId: s.selectedId }].slice(-100),
      future: [],
    });
  };

  const restore = (snap: ViewSnapshot) => {
    set({ mode: snap.mode, focusId: snap.focusId, selectedId: snap.selectedId, expandedIds: [] });
    if (snap.selectedId) {
      const node = get().idx?.nodeMap.get(snap.selectedId);
      if (node) void get().openNodeCode(node);
    }
  };

  const touchRecentNode = (id: string) => {
    set((s) => ({
      recentNodeIds: [id, ...s.recentNodeIds.filter((x) => x !== id)].slice(0, MAX_RECENT_NODES),
    }));
  };

  const touchRecentFile = (path: string) => {
    set((s) => ({
      recentFiles: [path, ...s.recentFiles.filter((p) => p !== path)].slice(0, MAX_RECENT_FILES),
    }));
  };

  /** 跳转落点脉冲一次,动画播完自动清理 */
  let pulseCounter = 0;
  const firePulse = (id: string) => {
    const seq = ++pulseCounter;
    set({ pulse: { id, seq } });
    setTimeout(() => {
      if (get().pulse?.seq === seq) set({ pulse: null });
    }, 1800);
  };

  return {
    analysis: null,
    idx: null,
    loading: true,
    error: null,

    focusId: "root",
    selectedId: null,
    file: null,
    highlight: null,

    mode: "structure",
    filters: loadSavedFilters(),
    query: "",
    expandedIds: [],

    past: [],
    future: [],

    staleness: null,
    projects: [],
    refreshing: false,

    aiDrawer: CLOSED_DRAWER,

    entryOpen: false,
    healthOpen: false,
    healthReport: null,
    healthLoading: false,
    healthError: null,
    coreness: null,
    moduleNotes: {},
    annotating: false,
    tourStep: -1,
    codeCollapsed: (() => {
      try {
        return localStorage.getItem("codemap.codeCollapsed") === "1";
      } catch {
        return false;
      }
    })(),

    setCodeCollapsed: (v) => {
      set({ codeCollapsed: v });
      try {
        localStorage.setItem("codemap.codeCollapsed", v ? "1" : "0");
      } catch {
        /* 忽略写入失败 */
      }
    },

    sidebarOpen: loadSavedSidebar(),
    ctxMenu: null,
    edgeDetail: null,
    usagesNodeId: null,
    recentFiles: [],
    recentNodeIds: [],
    pathFrom: null,
    pathTo: null,
    pulse: null,
    walkEntryId: null,
    walkStepIdx: -1,
    lazyEdges: null,
    lazyLoading: false,

    init: async () => {
      try {
        const [a, p] = await Promise.all([fetchAnalysis(), fetchProjects()]);
        get().setAnalysis(a);
        set({ projects: p.projects });
        get().applyHashState();
      } catch (e) {
        set({ error: String(e) });
      } finally {
        set({ loading: false });
      }
      void get().refreshStaleness();
    },

    applyHashState: () => {
      const { idx } = get();
      if (!idx || !window.location.hash) return;
      const params = new URLSearchParams(window.location.hash.slice(1));
      const m = params.get("m");
      const f = params.get("f");
      const s = params.get("s");
      const flt = params.get("flt");
      const pf = params.get("pf");
      const pt = params.get("pt");
      const patch: Partial<AppState> = {};
      if (m === "structure" || m === "callchain" || m === "data") patch.mode = m;
      if (f && idx.nodeMap.has(f)) patch.focusId = f;
      if (s && idx.nodeMap.has(s)) patch.selectedId = s;
      if (flt) {
        // URL 里的过滤器只影响本次会话,不覆盖 localStorage 偏好
        const decoded = decodeFilters(flt);
        if (decoded) patch.filters = decoded;
      }
      if (pf && pt && pf !== pt && idx.nodeMap.has(pf) && idx.nodeMap.has(pt)) {
        patch.pathFrom = pf;
        patch.pathTo = pt;
        patch.mode = "path";
      }
      if (Object.keys(patch).length === 0) return;
      set(patch);
      if (patch.selectedId) {
        const node = idx.nodeMap.get(patch.selectedId);
        if (node) void get().openNodeCode(node);
      }
    },

    setAnalysis: (a) => {
      set({
        analysis: a,
        idx: a ? indexTree(a.tree) : null,
        coreness: null,
        moduleNotes: {},
        lazyEdges: null,
      });
      void get().refreshStaleness();
      if (a) {
        fetchCoreness()
          .then((c) => set({ coreness: c }))
          .catch(() => set({ coreness: null }));
        fetchModuleNotes()
          .then((n) => set({ moduleNotes: n }))
          .catch(() => set({ moduleNotes: {} }));
        // 首次打开某项目自动弹导读向导(可"不再显示"全局关闭)
        try {
          const pid = a.project.id ?? a.project.name;
          if (
            !localStorage.getItem("codemap.tourNever") &&
            !localStorage.getItem(`codemap.tourSeen.${pid}`)
          ) {
            set({ tourStep: 0 });
          }
        } catch {
          /* 忽略读取失败 */
        }
      }
    },

    setQuery: (query) => set({ query }),
    setMode: (mode) => {
      if (mode === get().mode) return;
      pushHistory();
      set({ mode });
    },
    setFilters: (filters) => {
      set({ filters });
      try {
        localStorage.setItem("codemap.filters", JSON.stringify(filters));
      } catch {
        /* 隐私模式等场景写入失败,忽略 */
      }
    },
    setFocusId: (focusId) => {
      if (focusId === get().focusId) return;
      pushHistory();
      set({ focusId, expandedIds: [] });
    },

    toggleExpand: (node) => {
      set((s) => ({
        expandedIds: s.expandedIds.includes(node.id)
          ? s.expandedIds.filter((id) => id !== node.id)
          : [...s.expandedIds, node.id],
      }));
    },

    openNodeCode: async (node) => {
      const path = fileOfNode(node);
      if (!path) return;
      try {
        const f = await fetchFile(path);
        const highlight =
          node.kind !== "module" && node.start_line != null && node.end_line != null
            ? { start: node.start_line, end: node.end_line }
            : null;
        set({ file: f, highlight });
        touchRecentFile(path);
      } catch (e) {
        console.error(e);
      }
    },

    selectNode: (node) => {
      set({ selectedId: node.id });
      touchRecentNode(node.id);
      void get().openNodeCode(node);
      // 单击即展开节点详情(概要/核心度/被调用/出向依赖),换选中原地刷新
      get().openUsages(node.id);
    },

    clearSelection: () => {
      if (get().selectedId) set({ selectedId: null });
      get().closeUsages();
    },

    drillNode: (node) => {
      const { mode, selectNode, setCodeCollapsed } = get();
      // 双击带代码的节点 = 明确想看代码,收起的代码区自动弹出
      const hasCode = Boolean(fileOfNode(node));
      if (mode === "callchain") {
        selectNode(node);
        if (hasCode) setCodeCollapsed(false);
        return;
      }
      if (node.children.length > 0) {
        pushHistory();
        set({ focusId: node.id, selectedId: null, expandedIds: [] });
        // 下钻进文件/类时,右侧同步展示该容器的源码
        if (hasCode) {
          setCodeCollapsed(false);
          void get().openNodeCode(node);
        }
      } else {
        selectNode(node);
        if (hasCode) setCodeCollapsed(false);
      }
    },

    lineClick: (path, line) => {
      const { analysis, idx, selectedId, mode } = get();
      if (!analysis || !idx) return;
      const nodeId = findNodeAtLine(analysis.position_index[path], line);
      if (!nodeId || nodeId === selectedId) return;
      const node = idx.nodeMap.get(nodeId);
      if (!node) return;
      pushHistory();
      if (mode === "structure") {
        const parent = idx.parentMap.get(nodeId);
        if (parent) set({ focusId: parent });
      }
      set({ selectedId: nodeId });
      firePulse(nodeId);
      if (node.start_line != null && node.end_line != null) {
        set({ highlight: { start: node.start_line, end: node.end_line } });
      }
    },

    gotoNode: (node) => {
      const { idx, openNodeCode } = get();
      if (!idx) return;
      pushHistory();
      const parent = idx.parentMap.get(node.id);
      set({
        mode: "structure",
        focusId: node.children.length > 0 && node.kind === "package" ? node.id : (parent ?? "root"),
        selectedId: node.id,
        query: "",
        expandedIds: [],
      });
      touchRecentNode(node.id);
      firePulse(node.id);
      void openNodeCode(node);
    },

    reloadProjects: async () => {
      try {
        const r = await fetchProjects();
        set({ projects: r.projects });
      } catch {
        /* 忽略列表加载失败 */
      }
    },

    refreshStaleness: async () => {
      if (!get().analysis) {
        set({ staleness: null });
        return;
      }
      try {
        set({ staleness: await fetchStaleness() });
      } catch {
        set({ staleness: null });
      }
    },

    refreshIncremental: async (force = false) => {
      const { analysis, reloadProjects, setAnalysis } = get();
      if (!analysis) return;
      set({ refreshing: true });
      try {
        await requestAnalyze({ path: analysis.project.root, incremental: !force, force });
        setAnalysis(await fetchAnalysis());
        await reloadProjects();
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        set({ refreshing: false });
      }
    },

    switchProject: async (id) => {
      await activateProject(id);
      const a = await fetchAnalysis();
      set({
        focusId: "root",
        selectedId: null,
        file: null,
        highlight: null,
        mode: "structure",
        past: [],
        future: [],
        expandedIds: [],
        healthReport: null,
        healthOpen: false,
        entryOpen: false,
        ctxMenu: null,
        edgeDetail: null,
        usagesNodeId: null,
        recentFiles: [],
        recentNodeIds: [],
        pathFrom: null,
        pathTo: null,
        walkEntryId: null,
        walkStepIdx: -1,
      });
      get().setAnalysis(a);
      await get().reloadProjects();
    },

    startNewProject: () => {
      set({
        analysis: null,
        idx: null,
        file: null,
        selectedId: null,
        highlight: null,
        past: [],
        future: [],
        expandedIds: [],
        healthReport: null,
        healthOpen: false,
        entryOpen: false,
        ctxMenu: null,
        edgeDetail: null,
        usagesNodeId: null,
        recentFiles: [],
        recentNodeIds: [],
        pathFrom: null,
        pathTo: null,
        walkEntryId: null,
        walkStepIdx: -1,
      });
    },

    goBack: () => {
      const s = get();
      const snap = s.past[s.past.length - 1];
      if (!snap) return;
      set({
        past: s.past.slice(0, -1),
        future: [...s.future, { mode: s.mode, focusId: s.focusId, selectedId: s.selectedId }],
      });
      restore(snap);
    },

    goForward: () => {
      const s = get();
      const snap = s.future[s.future.length - 1];
      if (!snap) return;
      set({
        future: s.future.slice(0, -1),
        past: [...s.past, { mode: s.mode, focusId: s.focusId, selectedId: s.selectedId }],
      });
      restore(snap);
    },

    toggleSidebar: () => {
      const next = !get().sidebarOpen;
      set({ sidebarOpen: next });
      try {
        localStorage.setItem("codemap.sidebarOpen", next ? "1" : "0");
      } catch {
        /* 忽略写入失败 */
      }
    },

    openCtxMenu: (nodeId, x, y) => set({ ctxMenu: { nodeId, x, y } }),
    closeCtxMenu: () => set({ ctxMenu: null }),

    openEdgeDetail: (edge) => {
      set({ edgeDetail: edge, usagesNodeId: null, entryOpen: false, healthOpen: false });
      // 懒加载模式的聚合边不带叶明细,点开时按需拉取
      if (get().analysis?.lazy && edge.leaves.length === 0) {
        fetchEdgeLeaves(edge.source, edge.target, edge.type)
          .then((leaves) => {
            const cur = get().edgeDetail;
            if (cur && cur.source === edge.source && cur.target === edge.target) {
              set({ edgeDetail: { ...cur, leaves } });
            }
          })
          .catch(() => {});
      }
    },
    closeEdgeDetail: () => set({ edgeDetail: null }),

    refreshLazyEdges: async () => {
      const { analysis, focusId, expandedIds } = get();
      if (!analysis?.lazy) return;
      set({ lazyLoading: true });
      try {
        const list = await fetchViewEdges(focusId, expandedIds);
        // 请求返回时视图可能已切走,只在焦点/展开未变时落地
        const s = get();
        if (s.focusId === focusId && s.expandedIds === expandedIds) {
          set({ lazyEdges: lazyToAggEdges(list), lazyLoading: false });
        } else {
          set({ lazyLoading: false });
        }
      } catch {
        set({ lazyEdges: [], lazyLoading: false });
      }
    },

    openUsages: (nodeId) =>
      set({ usagesNodeId: nodeId, edgeDetail: null, entryOpen: false, healthOpen: false }),
    closeUsages: () => set({ usagesNodeId: null }),

    openFileAtLine: async (path, line) => {
      try {
        const f = await fetchFile(path);
        set({ file: f, highlight: { start: line, end: line } });
        touchRecentFile(path);
        // 点行号是明确的"看代码"意图:收起的面板自动展开,否则文件"看不见地打开"
        if (get().codeCollapsed) get().setCodeCollapsed(false);
      } catch (e) {
        console.error(e);
      }
    },

    openFilePath: async (path) => {
      if (get().file?.path === path) return;
      try {
        const f = await fetchFile(path);
        set({ file: f, highlight: null });
        touchRecentFile(path);
      } catch (e) {
        console.error(e);
      }
    },

    closeRecentFile: (path) => {
      const s = get();
      const rest = s.recentFiles.filter((p) => p !== path);
      if (s.file?.path === path) {
        set({ recentFiles: rest, file: null, highlight: null });
        if (rest[0]) {
          void get().openFilePath(rest[0]);
        } else {
          // 最后一个文件关掉:代码面板一并收起,图谱占满
          get().setCodeCollapsed(true);
        }
      } else {
        set({ recentFiles: rest });
      }
    },

    setPathFrom: (id) => set({ pathFrom: id, pathTo: null }),

    runPathTo: (id) => {
      const { pathFrom } = get();
      if (!pathFrom || pathFrom === id) return;
      pushHistory();
      set({ pathTo: id, mode: "path" });
    },

    pathBetween: (fromId, toId) => {
      if (fromId === toId) return;
      pushHistory();
      set({ pathFrom: fromId, pathTo: toId, mode: "path" });
    },

    startWalkthrough: (entryId) => {
      pushHistory();
      set({
        walkEntryId: entryId,
        walkStepIdx: -1,
        mode: "structure",
        entryOpen: false,
        edgeDetail: null,
      });
    },

    closeWalkthrough: () => set({ walkEntryId: null, walkStepIdx: -1 }),

    setWalkStep: (i) => set({ walkStepIdx: i }),

    walkJump: (calleeId, callerPath, line) => {
      const { idx } = get();
      const callee = idx?.nodeMap.get(calleeId);
      if (!callee || !idx) return;
      const parent = idx.parentMap.get(calleeId);
      set({
        mode: "structure",
        focusId: parent ?? "root",
        selectedId: calleeId,
        expandedIds: [],
      });
      touchRecentNode(calleeId);
      firePulse(calleeId);
      if (callerPath && line != null) {
        void get().openFileAtLine(callerPath, line);
      } else {
        void get().openNodeCode(callee);
      }
    },

    swapPath: () => set((s) => ({ pathFrom: s.pathTo, pathTo: s.pathFrom })),

    exitPath: () => {
      pushHistory();
      set({ mode: "structure", pathFrom: null, pathTo: null });
    },

    toggleEntryPanel: () => set((s) => ({ entryOpen: !s.entryOpen, healthOpen: false })),

    toggleHealthPanel: () => {
      const s = get();
      if (s.healthOpen) {
        set({ healthOpen: false });
        return;
      }
      set({ healthOpen: true, entryOpen: false, healthLoading: true, healthError: null });
      fetchHealthReport()
        .then((r) => set({ healthReport: r, healthLoading: false }))
        .catch((e) =>
          set({
            healthLoading: false,
            healthError: e instanceof Error ? e.message : String(e),
          }),
        );
    },

    gotoNodeId: (id) => {
      const n = get().idx?.nodeMap.get(id);
      if (n) get().gotoNode(n);
    },

    chainFromNodeId: (id) => {
      const { idx, openNodeCode } = get();
      const n = idx?.nodeMap.get(id);
      if (!n) return;
      pushHistory();
      set({ selectedId: id, mode: "callchain" });
      void openNodeCode(n);
    },

    startTour: () => get().setTourStep(0),

    setTourStep: (step) => {
      const s = get();
      // 视图副作用不走 setFilters,避免把向导临时状态写进偏好
      if (step === 1) set({ filters: { ...s.filters, skeletonOnly: true }, entryOpen: false });
      else if (step === 2) set({ entryOpen: true });
      else if (step === 3) set({ filters: { ...s.filters, skeletonOnly: false }, entryOpen: true });
      set({ tourStep: step });
    },

    endTour: (opts) => {
      const s = get();
      set({
        tourStep: -1,
        entryOpen: false,
        filters: { ...s.filters, skeletonOnly: false },
      });
      try {
        const pid = s.analysis?.project.id ?? s.analysis?.project.name;
        if (pid) localStorage.setItem(`codemap.tourSeen.${pid}`, "1");
        if (opts?.never) localStorage.setItem("codemap.tourNever", "1");
      } catch {
        /* 忽略写入失败 */
      }
    },

    annotateModules: async (force = false) => {
      set({ annotating: true });
      try {
        const notes = await generateModuleNotes(force);
        set({ moduleNotes: notes });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
      } finally {
        set({ annotating: false });
      }
    },

    editModuleNote: async (nodeId, text) => {
      try {
        const notes = await saveModuleNote(nodeId, text);
        set({ moduleNotes: notes });
      } catch (e) {
        set({ error: e instanceof Error ? e.message : String(e) });
      }
    },

    openOverview: (force) => {
      set({
        aiDrawer: {
          open: true,
          title: "项目总览与功能入口",
          loading: true,
          markdown: "",
          entries: [],
          error: null,
        },
      });
      aiOverview(force)
        .then((r) =>
          set((s) => ({
            aiDrawer: {
              ...s.aiDrawer,
              loading: false,
              markdown: r.overview_md,
              entries: r.entries,
              onRegenerate: () => get().openOverview(true),
            },
          })),
        )
        .catch((e) =>
          set((s) => ({
            aiDrawer: {
              ...s.aiDrawer,
              loading: false,
              error: e instanceof Error ? e.message : String(e),
            },
          })),
        );
    },

    openExplain: (payload, title) => {
      const run = (force: boolean) => {
        set({
          aiDrawer: { open: true, title, loading: true, markdown: "", entries: [], error: null },
        });
        aiExplain({ ...payload, force })
          .then((r) =>
            set((s) => ({
              aiDrawer: {
                ...s.aiDrawer,
                loading: false,
                markdown: r.markdown,
                onRegenerate: () => run(true),
              },
            })),
          )
          .catch((e) =>
            set((s) => ({
              aiDrawer: {
                ...s.aiDrawer,
                loading: false,
                error: e instanceof Error ? e.message : String(e),
              },
            })),
          );
      };
      run(false);
    },

    closeAiDrawer: () => set({ aiDrawer: CLOSED_DRAWER }),
  };
});

import { create } from "zustand";
import {
  activateProject,
  aiExplain,
  aiOverview,
  fetchAnalysis,
  fetchFile,
  fetchHealthReport,
  fetchProjects,
  fetchStaleness,
  requestAnalyze,
} from "../api";
import { DEFAULT_FILTERS, fileOfNode, findNodeAtLine, indexTree, type TreeIndex } from "../model";
import type {
  Analysis,
  FileContent,
  GraphFilters,
  HealthReport,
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
    filters: DEFAULT_FILTERS,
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

    init: async () => {
      try {
        const [a, p] = await Promise.all([fetchAnalysis(), fetchProjects()]);
        get().setAnalysis(a);
        set({ projects: p.projects });
      } catch (e) {
        set({ error: String(e) });
      } finally {
        set({ loading: false });
      }
      void get().refreshStaleness();
    },

    setAnalysis: (a) => {
      set({ analysis: a, idx: a ? indexTree(a.tree) : null });
      void get().refreshStaleness();
    },

    setQuery: (query) => set({ query }),
    setMode: (mode) => {
      if (mode === get().mode) return;
      pushHistory();
      set({ mode });
    },
    setFilters: (filters) => set({ filters }),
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
      } catch (e) {
        console.error(e);
      }
    },

    selectNode: (node) => {
      set({ selectedId: node.id });
      void get().openNodeCode(node);
    },

    drillNode: (node) => {
      const { mode, selectNode } = get();
      if (mode === "callchain") {
        selectNode(node);
        return;
      }
      if (node.children.length > 0) {
        pushHistory();
        set({ focusId: node.id, selectedId: null, expandedIds: [] });
      } else {
        selectNode(node);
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

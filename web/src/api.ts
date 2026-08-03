import type { OutgoingResult, UsagesResult } from "./model";
import type {
  Analysis,
  CorenessReport,
  FileContent,
  HealthReport,
  LazyAggEdge,
  ProjectMeta,
  RawEdge,
  Staleness,
} from "./types";

export async function fetchAnalysis(): Promise<Analysis | null> {
  const res = await fetch("/api/analysis");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`加载分析结果失败: ${res.status}`);
  return res.json();
}

export interface AnalyzeInput {
  path?: string;
  git_url?: string;
  incremental?: boolean;
  force?: boolean;
  classpath?: string;
  deep?: boolean;
}

function analyzeBody(input: AnalyzeInput): string {
  return JSON.stringify({
    path: input.path ?? "",
    git_url: input.git_url ?? "",
    incremental: input.incremental ?? true,
    force: input.force ?? false,
    classpath: input.classpath ?? "",
    deep: input.deep ?? false,
  });
}

export async function requestAnalyze(input: AnalyzeInput) {
  const res = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: analyzeBody(input),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.detail ?? `分析失败: ${res.status}`);
  }
  return res.json();
}

export interface AnalyzeTaskState {
  id: string;
  status: "pending" | "running" | "done" | "error";
  progress: string;
  percent: number | null;
  result: Record<string, unknown> | null;
  error: string | null;
}

/** 提交异步分析任务并经 SSE 订阅进度;完成时 resolve,失败时 reject。 */
export async function requestAnalyzeAsync(
  input: AnalyzeInput,
  onProgress: (t: AnalyzeTaskState) => void,
): Promise<AnalyzeTaskState> {
  const res = await fetch("/api/analyze-async", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: analyzeBody(input),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.detail ?? `提交分析任务失败: ${res.status}`);
  }
  const { task_id } = (await res.json()) as { task_id: string };

  return new Promise((resolve, reject) => {
    const es = new EventSource(`/api/analyze-events/${task_id}`);
    es.onmessage = (ev) => {
      const t = JSON.parse(ev.data) as AnalyzeTaskState;
      onProgress(t);
      if (t.status === "done") {
        es.close();
        resolve(t);
      } else if (t.status === "error") {
        es.close();
        reject(new Error(t.error ?? "分析失败"));
      }
    };
    es.onerror = () => {
      es.close();
      // SSE 断开时降级为轮询状态接口收尾
      const poll = setInterval(async () => {
        try {
          const r = await fetch(`/api/analyze-status/${task_id}`);
          if (!r.ok) throw new Error(`任务状态获取失败: ${r.status}`);
          const t = (await r.json()) as AnalyzeTaskState;
          onProgress(t);
          if (t.status === "done") {
            clearInterval(poll);
            resolve(t);
          } else if (t.status === "error") {
            clearInterval(poll);
            reject(new Error(t.error ?? "分析失败"));
          }
        } catch (e) {
          clearInterval(poll);
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      }, 800);
    };
  });
}

export async function fetchProjects(): Promise<{
  current: string | null;
  projects: ProjectMeta[];
}> {
  const res = await fetch("/api/projects");
  if (!res.ok) throw new Error("加载项目列表失败");
  return res.json();
}

export async function activateProject(id: string) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}/activate`, { method: "POST" });
  if (!res.ok) throw new Error("切换项目失败");
  return res.json();
}

export async function deleteProject(id: string) {
  const res = await fetch(`/api/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
  if (!res.ok) throw new Error("删除项目失败");
  return res.json();
}

export async function fetchStaleness(): Promise<Staleness> {
  const res = await fetch("/api/staleness");
  if (!res.ok) throw new Error("检查过期状态失败");
  return res.json();
}

export async function fetchHealthReport(): Promise<HealthReport> {
  const res = await fetch("/api/health-report");
  if (!res.ok) throw new Error("获取体检报告失败");
  return res.json();
}

export async function fetchCoreness(): Promise<CorenessReport> {
  const res = await fetch("/api/coreness");
  if (!res.ok) throw new Error("获取核心度失败");
  return res.json();
}

export async function fetchFile(path: string): Promise<FileContent> {
  const res = await fetch(`/api/file?path=${encodeURIComponent(path)}`);
  if (!res.ok) throw new Error(`读取文件失败: ${path}`);
  return res.json();
}

export async function aiOverview(force = false): Promise<{
  overview_md: string;
  entries: import("./types").AiEntry[];
  cached: boolean;
}> {
  const res = await fetch(`/api/ai/overview?force=${force}`, { method: "POST" });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.detail ?? `AI 总览失败: ${res.status}`);
  }
  return res.json();
}

export async function fetchModuleNotes(): Promise<Record<string, import("./types").ModuleNote>> {
  const res = await fetch("/api/ai/annotations");
  if (!res.ok) return {};
  const body = (await res.json()) as { annotations: Record<string, import("./types").ModuleNote> };
  return body.annotations ?? {};
}

export async function generateModuleNotes(
  force = false,
): Promise<Record<string, import("./types").ModuleNote>> {
  const res = await fetch(`/api/ai/annotations?force=${force}`, { method: "POST" });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.detail ?? `标注失败: ${res.status}`);
  }
  const body = (await res.json()) as { annotations: Record<string, import("./types").ModuleNote> };
  return body.annotations ?? {};
}

export async function saveModuleNote(
  nodeId: string,
  text: string,
): Promise<Record<string, import("./types").ModuleNote>> {
  const res = await fetch("/api/ai/annotations", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ node_id: nodeId, text }),
  });
  if (!res.ok) throw new Error("保存标注失败");
  const body = (await res.json()) as { annotations: Record<string, import("./types").ModuleNote> };
  return body.annotations ?? {};
}

export async function aiExplain(payload: {
  path?: string;
  start_line?: number;
  end_line?: number;
  node_id?: string;
  force?: boolean;
}): Promise<{ markdown: string; cached: boolean; key: string }> {
  const res = await fetch("/api/ai/explain", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.detail ?? `AI 解读失败: ${res.status}`);
  }
  return res.json();
}

// ---------- 大项目懒加载模式:服务端子图查询 ----------

export async function fetchViewEdges(focus: string, expanded: string[]): Promise<LazyAggEdge[]> {
  const params = new URLSearchParams({ focus });
  if (expanded.length) params.set("expanded", expanded.join(","));
  const res = await fetch(`/api/graph/view-edges?${params}`);
  if (!res.ok) throw new Error(`加载视图边失败: ${res.status}`);
  const body = (await res.json()) as { edges: LazyAggEdge[] };
  return body.edges;
}

export interface BoundaryResponse {
  edges: LazyAggEdge[];
  /** 外部文件节点 id(每方向按权重取前 10) */
  external: string[];
  /** 超出上限未返回的外部文件数 */
  hidden: number;
}

export async function fetchBoundary(focus: string): Promise<BoundaryResponse> {
  const params = new URLSearchParams({ focus });
  const res = await fetch(`/api/graph/boundary?${params}`);
  if (!res.ok) throw new Error(`加载外部边界失败: ${res.status}`);
  return (await res.json()) as BoundaryResponse;
}

export async function fetchFileEdges(path: string): Promise<RawEdge[]> {
  const params = new URLSearchParams({ path });
  const res = await fetch(`/api/graph/file-edges?${params}`);
  if (!res.ok) throw new Error(`加载文件出向边失败: ${res.status}`);
  const body = (await res.json()) as { edges: RawEdge[] };
  return body.edges;
}

export async function fetchEdgeLeaves(
  source: string,
  target: string,
  type: string,
): Promise<RawEdge[]> {
  const params = new URLSearchParams({ source, target, type });
  const res = await fetch(`/api/graph/edge-leaves?${params}`);
  if (!res.ok) throw new Error(`加载边明细失败: ${res.status}`);
  const body = (await res.json()) as { leaves: RawEdge[] };
  return body.leaves;
}

export async function fetchNodeUsages(
  node: string,
): Promise<{ usages: UsagesResult; outgoing: OutgoingResult }> {
  const res = await fetch(`/api/graph/usages?node=${encodeURIComponent(node)}`);
  if (!res.ok) throw new Error(`加载用法失败: ${res.status}`);
  return res.json();
}

export async function fetchEgo(
  node: string,
  depth: number,
  direction: "out" | "in" | "both",
): Promise<{ nodes: string[]; edges: RawEdge[]; truncated: boolean }> {
  const params = new URLSearchParams({ node, depth: String(depth), direction });
  const res = await fetch(`/api/graph/ego?${params}`);
  if (!res.ok) throw new Error(`加载调用链失败: ${res.status}`);
  return res.json();
}

export async function fetchGraphPath(
  from: string,
  to: string,
): Promise<{ edges: RawEdge[] | null; direction: "forward" | "reverse" }> {
  const params = new URLSearchParams({ from, to });
  const res = await fetch(`/api/graph/path?${params}`);
  if (!res.ok) throw new Error(`路径查询失败: ${res.status}`);
  return res.json();
}

// ---------- 用户理解层:笔记 / 故事线 / 自定义视图 ----------

export async function fetchUnderstanding(): Promise<import("./types").Understanding | null> {
  const res = await fetch("/api/understanding");
  if (!res.ok) return null;
  return res.json();
}

export async function putUserNote(node: string, text: string): Promise<Record<string, string>> {
  const res = await fetch("/api/understanding/notes", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ node, text }),
  });
  if (!res.ok) throw new Error("保存笔记失败");
  const body = (await res.json()) as { notes: Record<string, string> };
  return body.notes;
}

export async function createStory(
  title: string,
  steps: import("./types").StoryStep[],
): Promise<import("./types").Story> {
  const res = await fetch("/api/understanding/stories", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title, steps }),
  });
  if (!res.ok) throw new Error("创建故事线失败");
  return res.json();
}

export async function updateStory(story: import("./types").Story): Promise<void> {
  const res = await fetch(`/api/understanding/stories/${encodeURIComponent(story.id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: story.title, steps: story.steps }),
  });
  if (!res.ok) throw new Error("保存故事线失败");
}

export async function deleteStory(id: string): Promise<void> {
  const res = await fetch(`/api/understanding/stories/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error("删除故事线失败");
}

export async function createView(view: {
  name: string;
  nodes: string[];
  positions: Record<string, [number, number]>;
  labels: string[];
}): Promise<import("./types").SavedView> {
  const res = await fetch("/api/understanding/views", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(view),
  });
  if (!res.ok) throw new Error("保存视图失败");
  return res.json();
}

export async function deleteView(id: string): Promise<void> {
  const res = await fetch(`/api/understanding/views/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error("删除视图失败");
}

/** 预留:IDEA 63342 跳转 */
export function openInIdea(absPath: string, line: number) {
  const url = `http://localhost:63342/api/file/${encodeURI(absPath.replace(/\\/g, "/"))}:${line}`;
  fetch(url, { mode: "no-cors" }).catch(() => {});
}

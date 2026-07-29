import type { Analysis, FileContent, HealthReport, ProjectMeta, Staleness } from "./types";

export async function fetchAnalysis(): Promise<Analysis | null> {
  const res = await fetch("/api/analysis");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`加载分析结果失败: ${res.status}`);
  return res.json();
}

export async function requestAnalyze(input: {
  path?: string;
  git_url?: string;
  incremental?: boolean;
  force?: boolean;
  classpath?: string;
}) {
  const res = await fetch("/api/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      path: input.path ?? "",
      git_url: input.git_url ?? "",
      incremental: input.incremental ?? true,
      force: input.force ?? false,
      classpath: input.classpath ?? "",
    }),
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.detail ?? `分析失败: ${res.status}`);
  }
  return res.json();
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

/** 预留:IDEA 63342 跳转 */
export function openInIdea(absPath: string, line: number) {
  const url = `http://localhost:63342/api/file/${encodeURI(absPath.replace(/\\/g, "/"))}:${line}`;
  fetch(url, { mode: "no-cors" }).catch(() => {});
}

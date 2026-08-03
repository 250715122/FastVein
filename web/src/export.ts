/** 当前视图导出:Mermaid flowchart 文本与 Markdown 节点清单。 */

import type { AggEdge, WalkStep } from "./model";
import { kindLabel } from "./model";
import type { TreeNode } from "./types";

function mermaidId(id: string): string {
  return `n_${id.replace(/[^a-zA-Z0-9]/g, "_")}`;
}

function escapeLabel(s: string): string {
  return s.replace(/"/g, "#quot;");
}

const ARROW: Record<AggEdge["type"], string> = {
  call: "-->",
  import: "-.->",
  inherit: "==>",
};

export function buildMermaid(nodes: TreeNode[], edges: AggEdge[]): string {
  const lines = ["flowchart TD"];
  for (const n of nodes) {
    lines.push(`    ${mermaidId(n.id)}["${escapeLabel(n.name)}"]`);
  }
  for (const e of edges) {
    const label = e.type === "call" && e.weight > 1 ? `|${e.type} x${e.weight}|` : `|${e.type}|`;
    lines.push(`    ${mermaidId(e.source)} ${ARROW[e.type]}${label} ${mermaidId(e.target)}`);
  }
  return lines.join("\n");
}

export function buildMarkdown(title: string, nodes: TreeNode[], edges: AggEdge[]): string {
  const lines = [`# ${title}`, "", "## 节点清单", ""];
  for (const n of nodes) {
    const loc = n.path ? (n.start_line != null ? `${n.path}:${n.start_line}` : n.path) : n.id;
    lines.push(`- **${n.name}**(${kindLabel(n.kind)})— \`${loc}\``);
    if (n.signature) lines.push(`  - 签名: \`${n.signature}\``);
  }
  lines.push("", "## 关系图", "", "```mermaid", buildMermaid(nodes, edges), "```", "");
  return lines.join("\n");
}

/** 走读路线导出为 Mermaid sequenceDiagram(参与者用别名,规避特殊字符) */
export function buildWalkSequence(steps: WalkStep[], nameOf: (id: string) => string): string {
  const alias = new Map<string, string>();
  const ensure = (id: string): string => {
    let a = alias.get(id);
    if (!a) {
      a = `p${alias.size}`;
      alias.set(id, a);
    }
    return a;
  };
  const body: string[] = [];
  for (const s of steps) {
    if (!s.callee) continue;
    const from = ensure(s.caller);
    const to = ensure(s.callee);
    const label = s.line != null ? `L${s.line}` : "call";
    body.push(`    ${from}->>${to}: ${label}`);
  }
  const head = ["sequenceDiagram"];
  for (const [id, a] of alias) {
    head.push(`    participant ${a} as ${escapeLabel(nameOf(id))}`);
  }
  return [...head, ...body].join("\n");
}

/** 故事线导出为 Markdown 导读文档:每步讲解 + 代码锚点 + Mermaid 流程图 */
export function buildStoryMarkdown(
  story: import("./types").Story,
  nameOf: (id: string) => string,
  fileOf: (id: string) => string | null,
): string {
  const lines: string[] = [`# ${story.title}`, ""];
  story.steps.forEach((s, i) => {
    const file = fileOf(s.node);
    const anchor = file ? `\`${file}${s.line != null ? `:${s.line}` : ""}\`` : `\`${s.node}\``;
    lines.push(`## ${i + 1}. ${nameOf(s.node)}`, "", `位置:${anchor}`, "");
    if (s.text.trim()) lines.push(s.text.trim(), "");
  });
  if (story.steps.length > 1) {
    const flow = story.steps.map((s, i) => `  s${i}["${escapeLabel(nameOf(s.node))}"]`);
    const links = story.steps.slice(1).map((_, i) => `  s${i} --> s${i + 1}`);
    lines.push("## 流程", "", "```mermaid", "flowchart TD", ...flow, ...links, "```", "");
  }
  return lines.join("\n");
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function downloadMarkdown(filename: string, content: string): void {
  const blob = new Blob([content], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

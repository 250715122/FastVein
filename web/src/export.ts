/** 当前视图导出:Mermaid flowchart 文本与 Markdown 节点清单。 */

import type { AggEdge } from "./model";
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

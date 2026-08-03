import { useState } from "react";
import { buildMarkdown, buildMermaid, copyText, downloadMarkdown } from "../export";
import type { AggEdge } from "../model";
import { useAppStore } from "../store/appStore";
import type { GraphFilters, TreeNode } from "../types";

interface FilterBarProps {
  viewNodes: TreeNode[];
  viewEdges: AggEdge[];
}

export default function FilterBar({ viewNodes, viewEdges }: FilterBarProps) {
  const mode = useAppStore((s) => s.mode);
  const filters = useAppStore((s) => s.filters);
  const hasSelection = useAppStore((s) => !!s.selectedId);
  const onMode = useAppStore((s) => s.setMode);
  const onChange = useAppStore((s) => s.setFilters);
  const analysis = useAppStore((s) => s.analysis);
  const selectedId = useAppStore((s) => s.selectedId);
  const hasCoreness = useAppStore((s) => !!s.coreness);
  // 焦点是否文件/类级(此时才有"外部关系"开关的意义)
  const fileFocus = useAppStore((s) => {
    const f = s.idx?.nodeMap.get(s.focusId);
    return !!f && (f.kind === "module" || f.kind === "class" || f.kind === "function");
  });

  const [copied, setCopied] = useState(false);

  const set = (patch: Partial<GraphFilters>) => onChange({ ...filters, ...patch });

  const exportTitle = () => {
    const proj = analysis?.project.name ?? "codemap";
    return mode === "callchain"
      ? `${proj} 调用链(${selectedId?.split("::").pop() ?? "?"})`
      : `${proj} 结构视图`;
  };

  const onCopyMermaid = async () => {
    const ok = await copyText(buildMermaid(viewNodes, viewEdges));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  const onDownloadMd = () => {
    const md = buildMarkdown(exportTitle(), viewNodes, viewEdges);
    downloadMarkdown(`${exportTitle().replace(/[\\/:*?"<>|\s]+/g, "-")}.md`, md);
  };

  return (
    <div className="filter-bar">
      <div className="mode-toggle">
        <button
          className={`btn${mode === "structure" ? " active" : ""}`}
          onClick={() => onMode("structure")}
        >
          结构视图
        </button>
        <button
          className={`btn${mode === "callchain" ? " active" : ""}`}
          onClick={() => onMode("callchain")}
          disabled={!hasSelection}
          title={hasSelection ? "从选中节点出发的调用链" : "请先选中一个节点"}
        >
          调用链
        </button>
        <button
          className={`btn${mode === "data" ? " active" : ""}`}
          onClick={() => onMode("data")}
          title="核心数据对象与其创建/读取关系"
        >
          数据视图
        </button>
      </div>

      {mode === "callchain" && (
        <>
          <div className="mode-toggle" title="调用链追踪方向">
            <button
              className={`btn${filters.chainDirection === "out" ? " active" : ""}`}
              onClick={() => set({ chainDirection: "out" })}
              title="它调用了谁(下游)"
            >
              下游 ↓
            </button>
            <button
              className={`btn${filters.chainDirection === "in" ? " active" : ""}`}
              onClick={() => set({ chainDirection: "in" })}
              title="谁调用了它(上游,影响面分析)"
            >
              上游 ↑
            </button>
            <button
              className={`btn${filters.chainDirection === "both" ? " active" : ""}`}
              onClick={() => set({ chainDirection: "both" })}
              title="上下游双向"
            >
              双向 ↕
            </button>
          </div>
          <label className="filter-item" title="BFS 跳数">
            深度
            <input
              type="number"
              min={1}
              max={6}
              value={filters.callDepth}
              onChange={(e) =>
                set({ callDepth: Math.max(1, Math.min(6, Number(e.target.value) || 1)) })
              }
            />
          </label>
        </>
      )}

      <label className="filter-item">
        <input
          type="checkbox"
          checked={filters.hideNoise}
          onChange={(e) => set({ hideNoise: e.target.checked })}
        />
        隐藏 test/docs
      </label>
      <label className="filter-item">
        <input
          type="checkbox"
          checked={filters.showCall}
          onChange={(e) => set({ showCall: e.target.checked })}
        />
        调用
      </label>
      <label className="filter-item">
        <input
          type="checkbox"
          checked={filters.showImport}
          onChange={(e) => set({ showImport: e.target.checked })}
        />
        导入
      </label>
      <label className="filter-item">
        <input
          type="checkbox"
          checked={filters.showInherit}
          onChange={(e) => set({ showInherit: e.target.checked })}
        />
        继承
      </label>
      {mode === "structure" && (
        <label className="filter-item" title="只显示与当前选中节点相关的边">
          <input
            type="checkbox"
            checked={filters.egoOnly}
            onChange={(e) => set({ egoOnly: e.target.checked })}
            disabled={!hasSelection}
          />
          仅相关边
        </label>
      )}
      {mode === "structure" && (
        <label
          className="filter-item"
          title="只显示与选中节点有调用/导入/继承/框架关系的节点,其余节点暂时隐藏(节点太密时用)"
        >
          <input
            type="checkbox"
            checked={filters.focusSelected}
            onChange={(e) => set({ focusSelected: e.target.checked })}
            disabled={!hasSelection}
          />
          聚焦选中
        </label>
      )}
      {mode === "structure" && (
        <label
          className="filter-item"
          title="只保留当前层核心度靠前的节点(依赖枢纽/入口主线/热点),先看主干再看细节"
        >
          <input
            type="checkbox"
            checked={filters.skeletonOnly}
            onChange={(e) => set({ skeletonOnly: e.target.checked })}
            disabled={!hasCoreness}
          />
          只看骨架
        </label>
      )}
      <label className="filter-item" title="隐藏类型注解等启发式解析出的调用边">
        <input
          type="checkbox"
          checked={filters.hideHeuristic}
          onChange={(e) => set({ hideHeuristic: e.target.checked })}
        />
        隐藏启发式边
      </label>
      {mode === "structure" && fileFocus && (
        <label
          className="filter-item"
          title="显示焦点文件/类之外的调用方与被调方文件(灰色边界节点),呈现 输入→内部流转→输出 完整链路"
        >
          <input
            type="checkbox"
            checked={filters.showExternal}
            onChange={(e) => set({ showExternal: e.target.checked })}
          />
          外部关系
        </label>
      )}
      <label
        className="filter-item"
        title="依赖注入/Celery任务/事件信号/消息队列等框架背后的隐形调用关系"
      >
        <input
          type="checkbox"
          checked={filters.showFramework}
          onChange={(e) => set({ showFramework: e.target.checked })}
        />
        框架边
      </label>

      <div className="export-actions">
        <button
          className="btn"
          disabled={viewNodes.length === 0}
          onClick={onCopyMermaid}
          title="把当前视图复制为 Mermaid flowchart 文本"
        >
          {copied ? "已复制 ✓" : "复制 Mermaid"}
        </button>
        <button
          className="btn"
          disabled={viewNodes.length === 0}
          onClick={onDownloadMd}
          title="下载当前视图为 Markdown(节点清单含 文件:行号 + Mermaid 图)"
        >
          导出 MD
        </button>
      </div>
    </div>
  );
}

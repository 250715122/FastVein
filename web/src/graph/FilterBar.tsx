import { useAppStore } from "../store/appStore";
import type { GraphFilters } from "../types";

export default function FilterBar() {
  const mode = useAppStore((s) => s.mode);
  const filters = useAppStore((s) => s.filters);
  const hasSelection = useAppStore((s) => !!s.selectedId);
  const onMode = useAppStore((s) => s.setMode);
  const onChange = useAppStore((s) => s.setFilters);

  const set = (patch: Partial<GraphFilters>) => onChange({ ...filters, ...patch });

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
      </div>

      {mode === "callchain" && (
        <label className="filter-item" title="BFS 向外跳数">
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
      <label className="filter-item" title="隐藏类型注解等启发式解析出的调用边">
        <input
          type="checkbox"
          checked={filters.hideHeuristic}
          onChange={(e) => set({ hideHeuristic: e.target.checked })}
        />
        隐藏启发式边
      </label>
    </div>
  );
}

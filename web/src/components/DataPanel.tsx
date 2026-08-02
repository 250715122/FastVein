import { useMemo } from "react";
import { listDataObjects } from "../model";
import { useAppStore } from "../store/appStore";

/**
 * 数据视图侧栏:列出项目内的核心数据对象(按使用度排序)。
 * 点选后画布切为星形图:中心是数据对象,周围是创建/读取它的函数。
 */
export default function DataPanel() {
  const mode = useAppStore((s) => s.mode);
  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const selectedId = useAppStore((s) => s.selectedId);
  const selectNode = useAppStore((s) => s.selectNode);
  const setMode = useAppStore((s) => s.setMode);

  const items = useMemo(() => {
    if (mode !== "data" || !analysis || !idx) return [];
    return listDataObjects(analysis, idx);
  }, [mode, analysis, idx]);

  if (mode !== "data") return null;

  return (
    <aside className="walk-panel data-panel">
      <div className="walk-head">
        <span className="walk-title">核心数据对象({items.length})</span>
        <button className="btn mini" onClick={() => setMode("structure")}>
          关闭
        </button>
      </div>
      {analysis?.lazy && (
        <p className="walk-empty">
          大项目模式:数据对象的使用度与星形关系图暂不可用,仅列出数据对象清单。
        </p>
      )}
      {items.length === 0 && (
        <p className="walk-empty">
          未识别到数据对象(dataclass / pydantic / @Entity / record / 导出 interface
          等)。旧缓存请强制全量刷新一次。
        </p>
      )}
      <ul className="data-list">
        {items.map(({ node, usage }) => (
          <li
            key={node.id}
            className={node.id === selectedId ? "active" : ""}
            onClick={() => selectNode(node)}
            title={node.id}
          >
            <span className="data-icon">◈</span>
            <span className="data-name">{node.name}</span>
            <span className="data-usage" title="被引用/调用的次数">
              {usage}
            </span>
            <span className="data-fields-hint">{node.fields?.length ?? 0} 字段</span>
          </li>
        ))}
      </ul>
      <p className="walk-empty data-hint">
        点选后:实线 = 创建(调用构造),虚线 = 读取(调用成员/引用)。
      </p>
    </aside>
  );
}

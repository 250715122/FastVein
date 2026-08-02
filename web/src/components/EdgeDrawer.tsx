import { VIA_DESC, VIA_LABELS } from "../model";
import { useAppStore } from "../store/appStore";
import { useDrawerWidth } from "./drawerWidth";

const TYPE_LABEL: Record<string, string> = { call: "调用", import: "导入", inherit: "继承" };
// 行号在不同边类型下的语义
const LINE_LABEL: Record<string, string> = { call: "调用点", import: "导入处", inherit: "声明处" };

/** 点击聚合边后的构成明细:列出叶子级边,可跳到调用发生的具体行。 */
export default function EdgeDrawer() {
  const edge = useAppStore((s) => s.edgeDetail);
  const idx = useAppStore((s) => s.idx);
  const close = useAppStore((s) => s.closeEdgeDetail);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const openFileAtLine = useAppStore((s) => s.openFileAtLine);
  const { width, onResizeStart } = useDrawerWidth();

  if (!edge || !idx) return null;
  const nameOf = (id: string) => idx.nodeMap.get(id)?.name ?? id.split("::").pop() ?? id;
  // 父路径:方法/类 = 文件路径 + 外层类限定;模块(文件)= 所在目录
  const parentOf = (id: string) => {
    const sep = id.indexOf("::");
    if (sep < 0) {
      const slash = id.lastIndexOf("/");
      return slash > 0 ? id.slice(0, slash) : "";
    }
    const file = id.slice(0, sep);
    const qual = id.slice(sep + 2).split(".");
    qual.pop();
    return qual.length ? `${file}::${qual.join(".")}` : file;
  };
  const fileOf = (id: string) => idx.nodeMap.get(id)?.path ?? null;
  // 跳转时抽屉自动让路,避免盖住目标代码/图
  const jumpNode = (id: string) => {
    close();
    gotoNodeId(id);
  };
  const jumpLine = (path: string, line: number) => {
    close();
    void openFileAtLine(path, line);
  };
  // 父路径:方法名 同行显示,父路径灰色、方法名高亮,随面板宽度换行
  const endpoint = (id: string) => (
    <button className="leaf-node inline" onClick={() => jumpNode(id)} title={id}>
      {parentOf(id) && <span className="leaf-parent-inline">{parentOf(id)}:</span>}
      <span className="leaf-name">{nameOf(id)}</span>
    </button>
  );

  return (
    <aside className="ai-drawer edge-drawer" style={{ width }}>
      <div className="drawer-resizer" onPointerDown={onResizeStart} title="拖动调整面板宽度" />
      <div className="ai-head">
        <span className="ai-title">
          边明细:{nameOf(edge.source)} → {nameOf(edge.target)}
        </span>
        <button className="btn" onClick={close}>
          关闭
        </button>
      </div>
      <div className="ai-body">
        <p className="edge-summary">
          {TYPE_LABEL[edge.type] ?? edge.type} × {edge.weight},由 {edge.leaves.length}{" "}
          对源码级关系构成
          {edge.confidence === "heuristic" && "(含启发式推断)"}
        </p>
        {edge.via && <p className="edge-via">框架边:{VIA_DESC[edge.via] ?? edge.via}</p>}
        <ul className="edge-leaf-list">
          {edge.leaves.map((l, i) => {
            const srcFile = fileOf(l.source);
            const hasBadge = l.weight > 1 || l.via || l.confidence === "heuristic";
            return (
              <li key={i}>
                <div className="leaf-pair">
                  {endpoint(l.source)}
                  <span className="leaf-arrow">→</span>
                  {endpoint(l.target)}
                </div>
                {hasBadge && (
                  <div className="leaf-badges">
                    {l.weight > 1 && <span className="leaf-weight">× {l.weight}</span>}
                    {l.via && (
                      <span className="leaf-via" title={VIA_DESC[l.via] ?? l.via}>
                        {VIA_LABELS[l.via] ?? l.via}
                      </span>
                    )}
                    {!l.via && l.confidence === "heuristic" && (
                      <span className="leaf-heur">启发式</span>
                    )}
                  </div>
                )}
                {!!l.symbols?.length && (
                  <div className="leaf-symbols">
                    <span className="leaf-meta-label">导入了</span>
                    {l.symbols.map((s) => (
                      <code key={s} className="leaf-symbol">
                        {s}
                      </code>
                    ))}
                  </div>
                )}
                {srcFile && !!l.lines?.length && (
                  <div className="leaf-lines">
                    <span className="leaf-meta-label">{LINE_LABEL[l.type] ?? "位置"}</span>
                    {l.lines.map((ln) => (
                      <button
                        key={ln}
                        className="btn mini"
                        onClick={() => jumpLine(srcFile, ln)}
                        title={`${srcFile}:${ln}`}
                      >
                        L{ln}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {edge.type === "call" && !edge.leaves.some((l) => l.lines?.length) && (
          <p className="drawer-empty">旧分析缓存无调用点行号,强制全量刷新一次即可。</p>
        )}
      </div>
    </aside>
  );
}

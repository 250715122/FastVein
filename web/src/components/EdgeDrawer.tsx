import { useAppStore } from "../store/appStore";

const TYPE_LABEL: Record<string, string> = { call: "调用", import: "导入", inherit: "继承" };

/** 点击聚合边后的构成明细:列出叶子级边,可跳到调用发生的具体行。 */
export default function EdgeDrawer() {
  const edge = useAppStore((s) => s.edgeDetail);
  const idx = useAppStore((s) => s.idx);
  const close = useAppStore((s) => s.closeEdgeDetail);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const openFileAtLine = useAppStore((s) => s.openFileAtLine);

  if (!edge || !idx) return null;
  const nameOf = (id: string) => idx.nodeMap.get(id)?.name ?? id.split("::").pop() ?? id;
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

  return (
    <aside className="ai-drawer edge-drawer">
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
        <ul className="edge-leaf-list">
          {edge.leaves.map((l, i) => {
            const srcFile = fileOf(l.source);
            return (
              <li key={i}>
                <div className="leaf-pair">
                  <button className="leaf-node" onClick={() => jumpNode(l.source)} title={l.source}>
                    {nameOf(l.source)}
                  </button>
                  <span className="leaf-arrow">→</span>
                  <button className="leaf-node" onClick={() => jumpNode(l.target)} title={l.target}>
                    {nameOf(l.target)}
                  </button>
                  {l.weight > 1 && <span className="leaf-weight">× {l.weight}</span>}
                  {l.confidence === "heuristic" && <span className="leaf-heur">启发式</span>}
                </div>
                {srcFile && !!l.lines?.length && (
                  <div className="leaf-lines">
                    调用点:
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

import { VIA_LABELS } from "../model";
import { useAppStore } from "../store/appStore";

const TYPE_LABEL: Record<string, string> = { call: "调用", import: "导入", inherit: "继承" };

const VIA_DESC: Record<string, string> = {
  di: "经依赖注入(运行时由框架装配,源码中无直接调用)",
  task: "经异步任务队列(如 Celery,调用点与执行点解耦)",
  event: "经事件/信号(发布-订阅,发送方不直接引用处理函数)",
  mq: "经消息队列 topic(跨服务/跨进程投递)",
};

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
  // 方法的父路径:文件路径 + 外层类限定(id 去掉最后一段名字)
  const parentOf = (id: string) => {
    const sep = id.indexOf("::");
    if (sep < 0) return "";
    const file = id.slice(0, sep);
    const qual = id.slice(sep + 2).split(".");
    qual.pop();
    return qual.length ? `${file}::${qual.join(".")}` : file;
  };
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
        {edge.via && <p className="edge-via">框架边:{VIA_DESC[edge.via] ?? edge.via}</p>}
        <ul className="edge-leaf-list">
          {edge.leaves.map((l, i) => {
            const srcFile = fileOf(l.source);
            return (
              <li key={i}>
                <div className="leaf-pair">
                  <button className="leaf-node" onClick={() => jumpNode(l.source)} title={l.source}>
                    <span className="leaf-name">{nameOf(l.source)}</span>
                    {parentOf(l.source) && (
                      <span className="leaf-parent">{parentOf(l.source)}</span>
                    )}
                  </button>
                  <span className="leaf-arrow">→</span>
                  <button className="leaf-node" onClick={() => jumpNode(l.target)} title={l.target}>
                    <span className="leaf-name">{nameOf(l.target)}</span>
                    {parentOf(l.target) && (
                      <span className="leaf-parent">{parentOf(l.target)}</span>
                    )}
                  </button>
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

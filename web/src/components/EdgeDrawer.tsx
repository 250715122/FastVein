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
  // 文件路径提到组头后,行内只剩文件内限定名:外层类灰色前缀 + 方法名加粗
  const endpoint = (id: string, cls: "leaf-src" | "leaf-tgt") => {
    const sep = id.indexOf("::");
    const qual = sep < 0 ? "" : id.slice(sep + 2);
    // Java 方法 id 带参数签名 foo(int, a.b.C),截到 "(" 前再找类限定
    const paren = qual.indexOf("(");
    const head = paren >= 0 ? qual.slice(0, paren) : qual;
    const dot = head.lastIndexOf(".");
    const prefix = dot >= 0 ? head.slice(0, dot + 1) : "";
    return (
      <button className={`leaf-ep ${cls}`} onClick={() => jumpNode(id)} title={id}>
        {cls === "leaf-tgt" && <span className="leaf-ep-arrow">→</span>}
        {prefix && <span className="leaf-qual">{prefix}</span>}
        <span className="leaf-ep-name">{nameOf(id)}</span>
        {sep < 0 && <span className="leaf-module-tag">模块级</span>}
      </button>
    );
  };
  // 按"源文件 → 目标文件"对分组,重复的路径只在组头出现一次
  const groups: { srcFile: string; tgtFile: string; leaves: typeof edge.leaves }[] = [];
  const byPair = new Map<string, (typeof groups)[number]>();
  for (const l of edge.leaves) {
    const srcFile = fileOf(l.source) ?? parentOf(l.source) ?? l.source;
    const tgtFile = fileOf(l.target) ?? parentOf(l.target) ?? l.target;
    const key = `${srcFile}\u0000${tgtFile}`;
    let g = byPair.get(key);
    if (!g) {
      byPair.set(key, (g = { srcFile, tgtFile, leaves: [] }));
      groups.push(g);
    }
    g.leaves.push(l);
  }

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
        {groups.map((g) => (
          <div className="leaf-group" key={`${g.srcFile}→${g.tgtFile}`}>
            <div className="leaf-group-head" title={`${g.srcFile} → ${g.tgtFile}`}>
              <span className="leaf-group-file">{g.srcFile}</span>
              <span className="leaf-arrow">→</span>
              <span className="leaf-group-file">{g.tgtFile}</span>
            </div>
            <ul className="edge-leaf-list">
              {g.leaves.map((l, i) => {
                const srcFile = fileOf(l.source);
                const hasMeta =
                  l.weight > 1 || !!l.via || l.confidence === "heuristic" || !!l.symbols?.length;
                return (
                  <li key={i}>
                    <div className="leaf-src-line">{endpoint(l.source, "leaf-src")}</div>
                    <div className="leaf-tgt-line">
                      {endpoint(l.target, "leaf-tgt")}
                      {srcFile && !!l.lines?.length && (
                        <span className="leaf-lines-inline">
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
                        </span>
                      )}
                    </div>
                    {hasMeta && (
                      <div className="leaf-meta">
                        {l.weight > 1 && <span className="leaf-weight">× {l.weight}</span>}
                        {l.via && (
                          <span className="leaf-via" title={VIA_DESC[l.via] ?? l.via}>
                            {VIA_LABELS[l.via] ?? l.via}
                          </span>
                        )}
                        {!l.via && l.confidence === "heuristic" && (
                          <span className="leaf-heur">启发式</span>
                        )}
                        {!!l.symbols?.length && (
                          <>
                            <span className="leaf-meta-label">导入了</span>
                            {l.symbols.map((s) => (
                              <code key={s} className="leaf-symbol">
                                {s}
                              </code>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
        {edge.type === "call" && !edge.leaves.some((l) => l.lines?.length) && (
          <p className="drawer-empty">旧分析缓存无调用点行号,强制全量刷新一次即可。</p>
        )}
      </div>
    </aside>
  );
}

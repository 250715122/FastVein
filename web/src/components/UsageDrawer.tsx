import { useMemo } from "react";
import { computeUsages, VIA_DESC, VIA_LABELS } from "../model";
import { useAppStore } from "../store/appStore";

/** IDE"查找用法"式反查抽屉:选中节点(及其子树)被谁调用/继承/导入,按被调方法分组。 */
export default function UsageDrawer() {
  const nodeId = useAppStore((s) => s.usagesNodeId);
  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const close = useAppStore((s) => s.closeUsages);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const openFileAtLine = useAppStore((s) => s.openFileAtLine);

  const usages = useMemo(
    () => (nodeId && analysis && idx ? computeUsages(analysis, idx, nodeId) : null),
    [nodeId, analysis, idx],
  );

  if (!nodeId || !idx || !usages) return null;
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
  const jumpNode = (id: string) => {
    close();
    gotoNodeId(id);
  };
  const jumpLine = (path: string, line: number) => {
    close();
    void openFileAtLine(path, line);
  };
  const endpoint = (id: string) => (
    <button className="leaf-node" onClick={() => jumpNode(id)} title={id}>
      <span className="leaf-name">{nameOf(id)}</span>
      {parentOf(id) && <span className="leaf-parent">{parentOf(id)}</span>}
    </button>
  );

  return (
    <aside className="ai-drawer edge-drawer usage-drawer">
      <div className="ai-head">
        <span className="ai-title">
          用法:{nameOf(nodeId)}({usages.callCount} 处调用
          {usages.importOnly.length > 0 && ` · ${usages.importOnly.length} 个仅导入`})
        </span>
        <button className="btn" onClick={close}>
          关闭
        </button>
      </div>
      <div className="ai-body">
        {usages.total === 0 && (
          <p className="drawer-empty">
            未发现项目内引用:可能是运行入口、仅被框架/反射触发,或被项目外代码使用。
          </p>
        )}
        {usages.groups.map((g) => (
          <section className="usage-group" key={g.target}>
            <div className="usage-target">
              {endpoint(g.target)}
              <span className="usage-count">
                {g.refs.length} 处 · 共 {g.count} 次
              </span>
            </div>
            <ul className="edge-leaf-list">
              {g.refs.map((r, i) => {
                const srcFile = fileOf(r.source);
                return (
                  <li key={i}>
                    <div className="usage-ref">
                      {endpoint(r.source)}
                      <span className="usage-ref-meta">
                        {r.via && (
                          <span className="leaf-via" title={VIA_DESC[r.via] ?? r.via}>
                            {VIA_LABELS[r.via] ?? r.via}
                          </span>
                        )}
                        {!r.via && r.confidence === "heuristic" && (
                          <span className="leaf-heur">启发式</span>
                        )}
                        {r.type === "inherit" && <span className="leaf-heur">继承</span>}
                        {srcFile &&
                          r.lines?.map((ln) => (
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
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {usages.importOnly.length > 0 && (
          <section className="usage-group">
            <div className="usage-target">
              <span
                className="usage-group-title"
                title="导入了该节点但未检出任何直接调用:可能作为工厂映射、类型注解、返回值等被间接使用,点「使用点」行号人工确认"
              >
                仅导入,未检出直接调用({usages.importOnly.length})
              </span>
            </div>
            <p className="usage-hint">
              可能作为工厂映射 / 类型注解 / 返回值等间接使用,点「使用点」行号确认
            </p>
            <ul className="edge-leaf-list">
              {usages.importOnly.map((r, i) => {
                const srcFile = fileOf(r.source);
                return (
                  <li key={i}>
                    <div className="usage-ref">{endpoint(r.source)}</div>
                    {!!r.symbols?.length && (
                      <div className="leaf-symbols">
                        <span className="leaf-meta-label">导入了</span>
                        {r.symbols.map((s) => (
                          <code key={s} className="leaf-symbol">
                            {s}
                          </code>
                        ))}
                      </div>
                    )}
                    {srcFile && (!!r.lines?.length || !!r.ref_lines?.length) && (
                      <div className="leaf-lines">
                        {!!r.lines?.length && (
                          <>
                            <span className="leaf-meta-label">导入处</span>
                            {r.lines.map((ln) => (
                              <button
                                key={ln}
                                className="btn mini"
                                onClick={() => jumpLine(srcFile, ln)}
                                title={`${srcFile}:${ln}`}
                              >
                                L{ln}
                              </button>
                            ))}
                          </>
                        )}
                        {!!r.ref_lines?.length && (
                          <>
                            <span className="leaf-meta-label">使用点</span>
                            {r.ref_lines.map((ln) => (
                              <button
                                key={ln}
                                className="btn mini"
                                onClick={() => jumpLine(srcFile, ln)}
                                title={`${srcFile}:${ln}`}
                              >
                                L{ln}
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </div>
    </aside>
  );
}

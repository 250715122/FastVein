import { useAppStore } from "../store/appStore";

/** 代码体检:疑似死代码 / 模块循环依赖 / 超大节点。 */
export default function HealthDrawer() {
  const open = useAppStore((s) => s.healthOpen);
  const report = useAppStore((s) => s.healthReport);
  const loading = useAppStore((s) => s.healthLoading);
  const error = useAppStore((s) => s.healthError);
  const toggle = useAppStore((s) => s.toggleHealthPanel);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const coreness = useAppStore((s) => s.coreness);
  const openFilePath = useAppStore((s) => s.openFilePath);

  if (!open) return null;
  const hotspots = coreness?.hotspots ?? [];

  return (
    <aside className="ai-drawer health-drawer">
      <div className="ai-head">
        <span className="ai-title">代码体检</span>
        <button className="btn" onClick={toggle}>
          关闭
        </button>
      </div>
      <div className="ai-body">
        {loading && <div className="ai-loading">计算中…</div>}
        {error && <p className="error">{error}</p>}
        {report && (
          <>
            <h3>疑似死代码({report.dead_count})</h3>
            <p className="drawer-hint">
              没有任何项目内调用方的函数;可能由反射/框架/外部调用触发,删除前请人工确认。
            </p>
            {report.dead_functions.length === 0 && <p className="drawer-empty">没有发现。</p>}
            <ul className="entry-list">
              {report.dead_functions.slice(0, 50).map((d, i) => (
                <li key={i} onClick={() => gotoNodeId(d.node)} title={d.node}>
                  <span className="entry-tag kind-dead">{d.lines} 行</span>
                  <span className="entry-path">{d.name}</span>
                  <span className="entry-node">
                    {d.path}
                    {d.start_line ? `:${d.start_line}` : ""}
                  </span>
                </li>
              ))}
            </ul>

            <h3>模块循环依赖({report.cycle_count})</h3>
            {report.cycles.length === 0 && <p className="drawer-empty">没有发现循环依赖,很好。</p>}
            <ul className="entry-list">
              {report.cycles.map((c, i) => (
                <li key={i} className="cycle-item">
                  <span className="entry-tag kind-cycle">{c.size} 模块</span>
                  <span className="cycle-modules">
                    {c.modules.map((m) => (
                      <button
                        key={m}
                        className="crumb"
                        onClick={() => gotoNodeId(m)}
                        title={`跳到 ${m}`}
                      >
                        {m.split("/").pop()}
                      </button>
                    ))}
                  </span>
                </li>
              ))}
            </ul>

            <h3>超大节点 TOP20</h3>
            <ul className="entry-list">
              {report.oversized.map((o, i) => (
                <li key={i} onClick={() => gotoNodeId(o.node)} title={o.node}>
                  <span className="entry-tag kind-size">{o.lines} 行</span>
                  <span className="entry-path">
                    {o.kind === "class" ? "类" : "函数"} {o.name}
                  </span>
                  <span className="entry-node">
                    {o.path}
                    {o.start_line ? `:${o.start_line}` : ""}
                  </span>
                </li>
              ))}
            </ul>

            {coreness?.git && (
              <>
                <h3>热点文件 TOP{hotspots.length}</h3>
                <p className="drawer-hint">
                  Git 提交次数 × 文件行数:改得勤又块头大的文件,最值得先读/先重构。
                </p>
                {hotspots.length === 0 && <p className="drawer-empty">没有发现。</p>}
                <ul className="entry-list">
                  {hotspots.map((h, i) => (
                    <li key={i} onClick={() => void openFilePath(h.path)} title={h.path}>
                      <span className="entry-tag kind-hot">{h.commits} 次提交</span>
                      <span className="entry-path">{h.path.split("/").pop()}</span>
                      <span className="entry-node">
                        {h.path} · {h.lines} 行
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

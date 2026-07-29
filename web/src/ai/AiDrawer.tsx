import { useMemo } from "react";
import { marked } from "marked";
import { useAppStore } from "../store/appStore";

export default function AiDrawer() {
  const state = useAppStore((s) => s.aiDrawer);
  const idx = useAppStore((s) => s.idx);
  const gotoNode = useAppStore((s) => s.gotoNode);
  const closeAiDrawer = useAppStore((s) => s.closeAiDrawer);

  const html = useMemo(
    () => (state.markdown ? (marked.parse(state.markdown) as string) : ""),
    [state.markdown],
  );

  if (!state.open) return null;

  const onGotoNode = (nodeId: string) => {
    const n = idx?.nodeMap.get(nodeId);
    if (n) gotoNode(n);
  };

  return (
    <aside className="ai-drawer">
      <div className="ai-head">
        <span className="ai-title">{state.title}</span>
        {state.onRegenerate && !state.loading && (
          <button className="btn" onClick={state.onRegenerate}>
            重新生成
          </button>
        )}
        <button className="btn" onClick={closeAiDrawer}>
          关闭
        </button>
      </div>
      <div className="ai-body">
        {state.loading && <div className="ai-loading">AI 生成中,请稍候…</div>}
        {state.error && <p className="error">{state.error}</p>}
        {!state.loading && state.entries.length > 0 && (
          <div className="ai-entries">
            <h3>功能入口</h3>
            <ul>
              {state.entries.map((e, i) => (
                <li key={i} onClick={() => onGotoNode(e.node)} title={e.node}>
                  <span className="entry-feature">{e.feature}</span>
                  <span className="entry-reason">{e.reason}</span>
                  <span className="entry-node">{e.node}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {!state.loading && html && (
          <div className="ai-markdown" dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </div>
    </aside>
  );
}

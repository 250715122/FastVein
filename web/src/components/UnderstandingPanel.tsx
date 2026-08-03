import { useMemo, useState } from "react";
import { copyText } from "../export";
import { useAppStore } from "../store/appStore";
import { useDrawerWidth } from "./drawerWidth";

/**
 * 「理解」面板:沉淀用户对代码的理解 —— 节点笔记、故事线、命名视图的统一入口。
 * 三种创作物都锚定真实代码节点,项目级持久化(understanding.json),重分析不丢。
 */
export default function UnderstandingPanel() {
  const open = useAppStore((s) => s.understandingOpen);
  const understanding = useAppStore((s) => s.understanding);
  const idx = useAppStore((s) => s.idx);
  const toggle = useAppStore((s) => s.toggleUnderstandingPanel);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const playStory = useAppStore((s) => s.playStory);
  const setEditingStory = useAppStore((s) => s.setEditingStory);
  const removeStory = useAppStore((s) => s.removeStory);
  const createStoryFrom = useAppStore((s) => s.createStoryFrom);
  const saveCurrentView = useAppStore((s) => s.saveCurrentView);
  const applyView = useAppStore((s) => s.applyView);
  const removeView = useAppStore((s) => s.removeView);
  const { width, onResizeStart } = useDrawerWidth();
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const deadNodes = useMemo(
    () => new Set(understanding?.dead_nodes ?? []),
    [understanding?.dead_nodes],
  );

  if (!open) return null;

  const nameOf = (id: string) => idx?.nodeMap.get(id)?.name ?? id.split("::").pop() ?? id;
  const noteEntries = Object.entries(understanding?.notes ?? {});
  const stories = understanding?.stories ?? [];
  const views = understanding?.views ?? [];

  const copyStoryLink = async (id: string) => {
    const url = `${window.location.origin}${window.location.pathname}#story=${id}`;
    if (await copyText(url)) {
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1500);
    }
  };

  const onSaveView = () => {
    const name = window.prompt("视图名称(保存当前层的节点布局):", "");
    if (name?.trim()) void saveCurrentView(name.trim());
  };

  return (
    <aside className="ai-drawer edge-drawer understanding-panel" style={{ width }}>
      <div className="drawer-resizer" onPointerDown={onResizeStart} title="拖动调整面板宽度" />
      <div className="ai-head">
        <span className="ai-title">我的理解</span>
        <button className="btn" onClick={toggle}>
          关闭
        </button>
      </div>
      <div className="ai-body">
        {deadNodes.size > 0 && (
          <p className="usage-hint">
            有 {deadNodes.size} 个锚点在重分析后失效(节点被重命名/删除),已在清单中标记。
          </p>
        )}

        {/* 故事线 */}
        <section className="detail-section-head">
          <span
            className="usage-group-title"
            title="手工编排的走读:每步锚定节点+讲解,可播放/分享/导出"
          >
            故事线({stories.length})
          </span>
          <button className="btn mini" onClick={() => void createStoryFrom("未命名故事线", [])}>
            新建
          </button>
        </section>
        {stories.length === 0 && (
          <p className="drawer-empty">
            还没有故事线:节点右键「添加到故事线」,或在自动走读面板点「另存为故事线」。
          </p>
        )}
        <ul className="und-list">
          {stories.map((st) => (
            <li key={st.id} className="und-item">
              <span className="und-name" title={st.id}>
                {st.title || "未命名"}
              </span>
              <span className="und-meta">{st.steps.length} 步</span>
              <span className="und-actions">
                <button
                  className="btn mini"
                  onClick={() => playStory(st.id)}
                  disabled={st.steps.length === 0}
                >
                  播放
                </button>
                <button className="btn mini" onClick={() => setEditingStory(st.id)}>
                  编辑
                </button>
                <button
                  className="btn mini"
                  onClick={() => void copyStoryLink(st.id)}
                  title="复制分享链接,打开即进入播放"
                >
                  {copiedId === st.id ? "已复制 ✓" : "链接"}
                </button>
                <button
                  className="btn mini"
                  onClick={() => {
                    if (window.confirm(`删除故事线「${st.title || "未命名"}」?`))
                      void removeStory(st.id);
                  }}
                >
                  删除
                </button>
              </span>
            </li>
          ))}
        </ul>

        {/* 命名视图 */}
        <section className="detail-section-head">
          <span
            className="usage-group-title"
            title="把当前层的节点布局(含手动拖拽位置)存成命名画面,一键回放"
          >
            命名视图({views.length})
          </span>
          <button className="btn mini" onClick={onSaveView}>
            保存当前视图
          </button>
        </section>
        {views.length === 0 && (
          <p className="drawer-empty">
            先在图上把节点拖成你想要的样子,再点「保存当前视图」命名保存。
          </p>
        )}
        <ul className="und-list">
          {views.map((v) => (
            <li key={v.id} className="und-item">
              <span className="und-name" title={v.nodes[0]}>
                {v.name}
              </span>
              <span className="und-meta">{Object.keys(v.positions).length} 节点</span>
              <span className="und-actions">
                <button className="btn mini" onClick={() => applyView(v.id)}>
                  应用
                </button>
                <button
                  className="btn mini"
                  onClick={() => {
                    if (window.confirm(`删除视图「${v.name}」?`)) void removeView(v.id);
                  }}
                >
                  删除
                </button>
              </span>
            </li>
          ))}
        </ul>

        {/* 节点笔记 */}
        <section className="detail-section-head">
          <span className="usage-group-title" title="在节点详情里写的 Markdown 理解笔记">
            节点笔记({noteEntries.length})
          </span>
        </section>
        {noteEntries.length === 0 && (
          <p className="drawer-empty">单击节点,在详情面板的「我的笔记」区写下你的理解。</p>
        )}
        <ul className="und-list">
          {noteEntries.map(([nodeId, text]) => (
            <li key={nodeId} className={`und-item${deadNodes.has(nodeId) ? " dead" : ""}`}>
              <button
                className="leaf-node inline"
                onClick={() => gotoNodeId(nodeId)}
                title={nodeId}
                disabled={deadNodes.has(nodeId)}
              >
                <span className="leaf-name">{nameOf(nodeId)}</span>
              </button>
              {deadNodes.has(nodeId) && (
                <span className="dead-mark" title="重分析后该节点已不存在">
                  已失效
                </span>
              )}
              <span className="und-note-preview">{text.split("\n")[0]}</span>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

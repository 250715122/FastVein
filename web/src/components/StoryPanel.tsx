import { useEffect, useMemo } from "react";
import { marked } from "marked";
import { buildStoryMarkdown, downloadMarkdown } from "../export";
import { fileOfNode, kindIcon } from "../model";
import { useAppStore } from "../store/appStore";
import type { Story, StoryStep } from "../types";

/**
 * 故事线面板:用户手工编排的走读。
 * 播放态复用走读交互(上一步/下一步、图脉冲、代码跳行),顶部展示讲解文字;
 * 编辑态支持步骤增删改、上下移动、绑定代码行、Markdown 讲解。
 */
export default function StoryPanel() {
  const playingId = useAppStore((s) => s.playingStoryId);
  const editingId = useAppStore((s) => s.editingStoryId);
  const stepIdx = useAppStore((s) => s.storyStepIdx);
  const understanding = useAppStore((s) => s.understanding);
  const idx = useAppStore((s) => s.idx);
  const stopStory = useAppStore((s) => s.stopStory);
  const setStoryStep = useAppStore((s) => s.setStoryStep);
  const setEditingStory = useAppStore((s) => s.setEditingStory);
  const playStory = useAppStore((s) => s.playStory);
  const persistStory = useAppStore((s) => s.persistStory);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const deadNodes = useMemo(
    () => new Set(understanding?.dead_nodes ?? []),
    [understanding?.dead_nodes],
  );

  const story = understanding?.stories.find((s) => s.id === (playingId ?? editingId)) ?? null;

  const nameOf = (id: string) => idx?.nodeMap.get(id)?.name ?? id.split("::").pop() ?? id;
  const fileOf = (id: string) => {
    const n = idx?.nodeMap.get(id);
    return n ? (fileOfNode(n) ?? null) : null;
  };

  // 播放态键盘导航:↑↓ / j k(输入框内不劫持)
  useEffect(() => {
    if (!playingId || !story) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        if (stepIdx < story.steps.length - 1) setStoryStep(stepIdx + 1);
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        if (stepIdx > 0) setStoryStep(stepIdx - 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [playingId, story, stepIdx, setStoryStep]);

  if (!story) return null;

  const exportMd = () => {
    downloadMarkdown(`${story.title || "故事线"}.md`, buildStoryMarkdown(story, nameOf, fileOf));
  };

  // ---------- 播放态 ----------
  if (playingId) {
    const cur = story.steps[stepIdx];
    const html = cur?.text ? (marked.parse(cur.text) as string) : "";
    return (
      <aside className="walk-panel story-panel">
        <div className="walk-head">
          <span className="walk-title" title={story.title}>
            故事线:{story.title}
          </span>
          <button className="btn mini" onClick={exportMd} title="导出 Markdown 导读文档">
            导出
          </button>
          <button
            className="btn mini"
            onClick={() => {
              stopStory();
              setEditingStory(story.id);
            }}
          >
            编辑
          </button>
          <button className="btn mini" onClick={stopStory}>
            关闭
          </button>
        </div>
        {cur?.text && (
          <div className="ai-markdown story-narration" dangerouslySetInnerHTML={{ __html: html }} />
        )}
        <ol className="walk-steps">
          {story.steps.map((s, i) => (
            <li
              key={i}
              className={`walk-step${i === stepIdx ? " active" : ""}${deadNodes.has(s.node) ? " dead" : ""}`}
              onClick={() => setStoryStep(i)}
              title={deadNodes.has(s.node) ? `${s.node}(锚点已失效)` : s.node}
            >
              <span className={`node-icon kind-${idx?.nodeMap.get(s.node)?.kind ?? "function"}`}>
                {kindIcon(idx?.nodeMap.get(s.node)?.kind ?? "function")}
              </span>
              <span className="walk-callee">{nameOf(s.node)}</span>
              {s.line != null && <span className="walk-line">L{s.line}</span>}
              {deadNodes.has(s.node) && (
                <span className="dead-mark" title="重分析后该节点已不存在">
                  已失效
                </span>
              )}
            </li>
          ))}
        </ol>
        <div className="walk-foot">
          <button className="btn" onClick={() => setStoryStep(stepIdx - 1)} disabled={stepIdx <= 0}>
            ← 上一步
          </button>
          <span className="walk-progress">
            {stepIdx + 1} / {story.steps.length}
          </span>
          <button
            className="btn"
            onClick={() => setStoryStep(stepIdx + 1)}
            disabled={stepIdx >= story.steps.length - 1}
          >
            下一步 →
          </button>
        </div>
      </aside>
    );
  }

  // ---------- 编辑态 ----------
  return (
    <StoryEditor
      story={story}
      deadNodes={deadNodes}
      nameOf={nameOf}
      onJump={gotoNodeId}
      onSave={(next) => void persistStory(next)}
      onPlay={() => playStory(story.id)}
      onExport={exportMd}
      onClose={() => setEditingStory(null)}
    />
  );
}

function StoryEditor({
  story,
  deadNodes,
  nameOf,
  onJump,
  onSave,
  onPlay,
  onExport,
  onClose,
}: {
  story: Story;
  deadNodes: Set<string>;
  nameOf: (id: string) => string;
  onJump: (id: string) => void;
  onSave: (s: Story) => void;
  onPlay: () => void;
  onExport: () => void;
  onClose: () => void;
}) {
  // 编辑副本:每次操作立即保存(防抖交给动作粒度,步骤操作天然低频)
  const patch = (p: Partial<Story>) => onSave({ ...story, ...p });
  const patchStep = (i: number, p: Partial<StoryStep>) => {
    const steps = story.steps.map((s, j) => (j === i ? { ...s, ...p } : s));
    patch({ steps });
  };
  const move = (i: number, dir: -1 | 1) => {
    const j = i + dir;
    if (j < 0 || j >= story.steps.length) return;
    const steps = [...story.steps];
    [steps[i], steps[j]] = [steps[j], steps[i]];
    patch({ steps });
  };
  const remove = (i: number) => patch({ steps: story.steps.filter((_, j) => j !== i) });

  return (
    <aside className="walk-panel story-panel editing">
      <div className="walk-head">
        <span className="walk-title">编辑故事线</span>
        <button className="btn mini" onClick={onExport} title="导出 Markdown 导读文档">
          导出
        </button>
        <button className="btn mini" onClick={onPlay} disabled={story.steps.length === 0}>
          播放
        </button>
        <button className="btn mini" onClick={onClose}>
          完成
        </button>
      </div>
      <input
        className="story-title-input"
        value={story.title}
        placeholder="故事线标题,如:一次查询的完整旅程"
        onChange={(e) => patch({ title: e.target.value })}
      />
      {story.steps.length === 0 && (
        <p className="walk-empty">
          还没有步骤:在图上节点右键「添加到故事线」,或在节点详情里点「添加到故事线」。
        </p>
      )}
      <ol className="walk-steps story-edit-steps">
        {story.steps.map((s, i) => (
          <li key={i} className={`story-edit-step${deadNodes.has(s.node) ? " dead" : ""}`}>
            <div className="story-step-row">
              <span className="story-step-no">{i + 1}</span>
              <button
                className="leaf-node inline"
                onClick={() => onJump(s.node)}
                title={s.node}
                disabled={deadNodes.has(s.node)}
              >
                <span className="leaf-name">{nameOf(s.node)}</span>
              </button>
              {deadNodes.has(s.node) && (
                <span className="dead-mark" title="重分析后该节点已不存在">
                  已失效
                </span>
              )}
              <span className="story-step-tools">
                <input
                  className="story-line-input"
                  type="number"
                  min={1}
                  placeholder="行号"
                  title="可选:播放此步时代码跳到这一行"
                  value={s.line ?? ""}
                  onChange={(e) =>
                    patchStep(i, { line: e.target.value ? Number(e.target.value) : null })
                  }
                />
                <button className="btn mini" onClick={() => move(i, -1)} disabled={i === 0}>
                  ↑
                </button>
                <button
                  className="btn mini"
                  onClick={() => move(i, 1)}
                  disabled={i === story.steps.length - 1}
                >
                  ↓
                </button>
                <button className="btn mini" onClick={() => remove(i)} title="删除此步">
                  ✕
                </button>
              </span>
            </div>
            <textarea
              className="story-step-text"
              value={s.text}
              placeholder="这一步的讲解(支持 Markdown)…"
              onChange={(e) => patchStep(i, { text: e.target.value })}
            />
          </li>
        ))}
      </ol>
    </aside>
  );
}

import { useEffect, useMemo, useState } from "react";
import { buildWalkSequence, copyText } from "../export";
import { buildWalkthrough, kindIcon } from "../model";
import { useAppStore } from "../store/appStore";

/**
 * 场景走读面板:从入口沿调用边生成"有顺序的阅读路线"。
 * 步骤按调用点行号排序(近似执行顺序),点击/键盘逐步走,
 * 图上脉冲高亮当前 callee,右侧代码跳到调用发生的那一行。
 */
export default function WalkPanel() {
  const entryId = useAppStore((s) => s.walkEntryId);
  const stepIdx = useAppStore((s) => s.walkStepIdx);
  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const coreness = useAppStore((s) => s.coreness);

  const close = useAppStore((s) => s.closeWalkthrough);
  const setWalkStep = useAppStore((s) => s.setWalkStep);
  const walkJump = useAppStore((s) => s.walkJump);
  const openExplain = useAppStore((s) => s.openExplain);
  const createStoryFrom = useAppStore((s) => s.createStoryFrom);

  const [copied, setCopied] = useState(false);

  const walk = useMemo(() => {
    if (!entryId || !analysis || !idx) return null;
    return buildWalkthrough(analysis, idx, entryId, coreness?.scores ?? null);
  }, [entryId, analysis, idx, coreness]);

  // 可跳转步骤的下标序列(跳过折叠占位)
  const jumpable = useMemo(
    () => (walk ? walk.steps.map((s, i) => (s.callee ? i : -1)).filter((i) => i >= 0) : []),
    [walk],
  );

  const nameOf = (id: string) => idx?.nodeMap.get(id)?.name ?? id.split("::").pop() ?? id;

  const go = (i: number) => {
    if (!walk || !idx) return;
    const st = walk.steps[i];
    if (!st || !st.callee) return;
    setWalkStep(i);
    const callerPath = idx.nodeMap.get(st.caller)?.path ?? null;
    walkJump(st.callee, callerPath, st.line);
  };

  const goNext = () => {
    const pos = jumpable.findIndex((i) => i > stepIdx);
    if (pos >= 0) go(jumpable[pos]);
  };
  const goPrev = () => {
    const before = jumpable.filter((i) => i < stepIdx);
    if (before.length > 0) go(before[before.length - 1]);
  };

  // 键盘导航:↑↓ 或 j/k 上一步/下一步(输入框内不劫持)
  useEffect(() => {
    if (!entryId) return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA") return;
      if (e.key === "ArrowDown" || e.key === "j") {
        e.preventDefault();
        goNext();
      } else if (e.key === "ArrowUp" || e.key === "k") {
        e.preventDefault();
        goPrev();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!entryId || !walk || !idx) return null;

  const entry = idx.nodeMap.get(entryId);
  const stepNo = jumpable.indexOf(stepIdx) + 1;

  const onCopySeq = async () => {
    const ok = await copyText(buildWalkSequence(walk.steps, nameOf));
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <aside className="walk-panel">
      <div className="walk-head">
        <span className="walk-title" title={entryId}>
          走读:{entry?.name ?? entryId}
        </span>
        <button className="btn mini" onClick={onCopySeq} title="复制为 Mermaid sequenceDiagram">
          {copied ? "已复制 ✓" : "时序图"}
        </button>
        <button
          className="btn mini"
          title="把机器生成的走读步骤变成可编辑的故事线底稿,加上你自己的讲解"
          onClick={() => {
            const steps = walk.steps
              .filter((s) => s.callee)
              .map((s) => ({
                node: s.callee!,
                line: null,
                text: s.line != null ? `由 ${nameOf(s.caller)} 在 L${s.line} 调用。` : "",
              }));
            close();
            void createStoryFrom(`走读:${entry?.name ?? entryId}`, steps);
          }}
        >
          另存为故事线
        </button>
        <button className="btn mini" onClick={close}>
          关闭
        </button>
      </div>
      {analysis?.lazy && (
        <p className="walk-empty">大项目模式:场景走读暂不可用,请用「调用链」视图逐层追踪。</p>
      )}
      {!analysis?.lazy && walk.steps.length === 0 && (
        <p className="walk-empty">该入口没有向下的调用边(可能是纯数据/配置节点)。</p>
      )}
      <ol className="walk-steps">
        {walk.steps.map((s, i) =>
          s.callee ? (
            <li
              key={i}
              className={`walk-step${i === stepIdx ? " active" : ""}${s.revisit ? " revisit" : ""}`}
              style={{ paddingLeft: 10 + s.depth * 16 }}
              onClick={() => go(i)}
              title={`${s.caller} → ${s.callee}`}
            >
              <span className={`node-icon kind-${idx.nodeMap.get(s.callee)?.kind ?? "function"}`}>
                {kindIcon(idx.nodeMap.get(s.callee)?.kind ?? "function")}
              </span>
              <span className="walk-callee">{nameOf(s.callee)}</span>
              {s.line != null && <span className="walk-line">L{s.line}</span>}
              {s.revisit && (
                <span className="walk-revisit" title="前面已展开过,此处不再深入">
                  ↺
                </span>
              )}
              <button
                className="btn mini walk-ai"
                onClick={(e) => {
                  e.stopPropagation();
                  openExplain({ node_id: s.callee }, `AI 解读:${nameOf(s.callee)}`);
                }}
                title="AI 解读此步"
              >
                AI
              </button>
              <span className="walk-caller">{nameOf(s.caller)} 调用</span>
            </li>
          ) : (
            <li key={i} className="walk-step folded" style={{ paddingLeft: 10 + s.depth * 16 }}>
              … 等 {s.foldedCount} 个次要调用(按核心度折叠)
            </li>
          ),
        )}
      </ol>
      {walk.truncated && <p className="walk-empty">路线过长,已截断到 120 步。</p>}
      <div className="walk-foot">
        <button className="btn" onClick={goPrev} disabled={stepNo <= 1}>
          ← 上一步
        </button>
        <span className="walk-progress">
          {stepNo > 0 ? `${stepNo} / ${jumpable.length}` : `${jumpable.length} 步`}
        </span>
        <button className="btn" onClick={goNext} disabled={stepNo >= jumpable.length}>
          下一步 →
        </button>
      </div>
    </aside>
  );
}

import { useAppStore } from "../store/appStore";

const STEPS = ["项目概况", "核心模块", "关键入口", "场景走读"];

/** 新项目导读向导:四步渐进带用户从总览走到第一次场景走读。 */
export default function TourGuide() {
  const step = useAppStore((s) => s.tourStep);
  const analysis = useAppStore((s) => s.analysis);
  const coreness = useAppStore((s) => s.coreness);
  const setTourStep = useAppStore((s) => s.setTourStep);
  const endTour = useAppStore((s) => s.endTour);
  const openOverview = useAppStore((s) => s.openOverview);
  const startWalkthrough = useAppStore((s) => s.startWalkthrough);

  if (step < 0 || !analysis) return null;

  const overviewCached = Boolean(analysis.ai?.overview_md);
  // 走读候选入口:静态入口优先,按核心度排序
  const entries = [...(analysis.entrypoints ?? [])].sort(
    (a, b) => (coreness?.scores[b.node] ?? 0) - (coreness?.scores[a.node] ?? 0),
  );
  const topEntry = entries[0] ?? null;

  const body = [
    <>
      <p>
        这是 <b>{analysis.project.name}</b>({analysis.project.language},
        {analysis.project.stats.files} 个文件)。导读将分 4 步带你从整体到细节看懂这个项目。
      </p>
      {overviewCached ? (
        <p>
          AI 架构总览已生成,
          <button className="tour-link" onClick={() => openOverview(false)}>
            点此查看
          </button>
          。
        </p>
      ) : (
        <p>
          建议先点
          <button className="tour-link" onClick={() => openOverview(false)}>
            AI 总览
          </button>
          生成一份架构讲解(一次调用,结果缓存)。
        </p>
      )}
    </>,
    <p>
      已为你打开<b>「只看骨架」</b>:图上只保留核心度最高的模块(亮边框 =
      前20%)。悬停节点可看核心度构成;点「标注概念」还能为模块生成一句话业务说明。
    </p>,
    <p>
      右侧是<b>入口清单</b>:静态识别的 HTTP 路由 / main 函数,是功能的起点。
      点条目可跳到对应节点,点「调用链」看它往下调了谁。
    </p>,
    <>
      <p>
        最后,选一个入口做<b>场景走读</b>:按真实执行顺序一步步过代码,每步图上高亮 +
        代码跳转到调用行。
      </p>
      {topEntry ? (
        <button
          className="btn primary"
          onClick={() => {
            endTour();
            startWalkthrough(topEntry.node);
          }}
        >
          从 {topEntry.path || topEntry.node.split("::").pop()} 开始走读
        </button>
      ) : (
        <p className="tour-dim">此项目未识别到静态入口,可在图上右键任意函数选「场景走读」。</p>
      )}
    </>,
  ][step];

  return (
    <div className="tour-card">
      <div className="tour-head">
        <span className="tour-title">
          导读 {step + 1}/4 · {STEPS[step]}
        </span>
        <span className="tour-dots">
          {STEPS.map((_, i) => (
            <i key={i} className={i === step ? "on" : undefined} />
          ))}
        </span>
      </div>
      <div className="tour-body">{body}</div>
      <div className="tour-foot">
        <button className="btn mini" onClick={() => endTour({ never: true })}>
          不再显示
        </button>
        <span className="tour-spacer" />
        <button className="btn mini" onClick={() => endTour()}>
          跳过
        </button>
        {step > 0 && (
          <button className="btn mini" onClick={() => setTourStep(step - 1)}>
            上一步
          </button>
        )}
        {step < 3 && (
          <button className="btn mini primary" onClick={() => setTourStep(step + 1)}>
            下一步
          </button>
        )}
        {step === 3 && (
          <button className="btn mini primary" onClick={() => endTour()}>
            完成
          </button>
        )}
      </div>
    </div>
  );
}

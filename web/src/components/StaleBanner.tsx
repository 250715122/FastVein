import { useAppStore } from "../store/appStore";

export default function StaleBanner() {
  const staleness = useAppStore((s) => s.staleness);
  const refreshing = useAppStore((s) => s.refreshing);
  const refreshIncremental = useAppStore((s) => s.refreshIncremental);

  if (!staleness?.stale) return null;

  return (
    <div className="stale-banner">
      源码已变更
      {staleness.changed_count ? ` (修改 ${staleness.changed_count}` : ""}
      {staleness.added_count ? ` / 新增 ${staleness.added_count}` : ""}
      {staleness.removed_count ? ` / 删除 ${staleness.removed_count}` : ""}
      {staleness.changed_count || staleness.added_count || staleness.removed_count ? ")" : ""} —
      分析结果可能过期。
      <button className="btn" disabled={refreshing} onClick={() => refreshIncremental(false)}>
        {refreshing ? "刷新中…" : "增量刷新"}
      </button>
      <button className="btn" disabled={refreshing} onClick={() => refreshIncremental(true)}>
        强制全量
      </button>
    </div>
  );
}

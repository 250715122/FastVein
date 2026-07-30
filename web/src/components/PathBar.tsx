import type { PathResult } from "../model";
import { useAppStore } from "../store/appStore";

/** 路径查询状态条:显示起点/终点与查询结果,支持交换方向与退出。 */
export default function PathBar({ result }: { result: PathResult | null }) {
  const idx = useAppStore((s) => s.idx);
  const mode = useAppStore((s) => s.mode);
  const pathFrom = useAppStore((s) => s.pathFrom);
  const pathTo = useAppStore((s) => s.pathTo);
  const swapPath = useAppStore((s) => s.swapPath);
  const exitPath = useAppStore((s) => s.exitPath);

  if (!idx || (!pathFrom && mode !== "path")) return null;
  const nameOf = (id: string | null) =>
    id ? (idx.nodeMap.get(id)?.name ?? id.split("::").pop()) : "?";

  return (
    <div className="path-bar">
      <span className="path-tag">路径查询</span>
      <code>{nameOf(pathFrom)}</code>
      <span className="path-arrow">→</span>
      <code>{pathTo ? nameOf(pathTo) : "右键另一节点选「→ 此节点」"}</code>
      {mode === "path" && (
        <span className="path-status">
          {result
            ? result.direction === "forward"
              ? `找到路径,共 ${result.edges.length} 步`
              : `正向不可达,显示反向路径(${nameOf(pathTo)} → ${nameOf(pathFrom)},共 ${result.edges.length} 步)`
            : "两点之间无调用路径"}
        </span>
      )}
      {mode === "path" && (
        <button className="btn mini" onClick={swapPath} title="交换起点与终点">
          ⇄ 交换
        </button>
      )}
      <button className="btn mini" onClick={exitPath}>
        {mode === "path" ? "退出" : "取消"}
      </button>
    </div>
  );
}

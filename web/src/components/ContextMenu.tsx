import { useEffect } from "react";
import { useAppStore } from "../store/appStore";

/** 图上节点的右键菜单:就地下钻/展开/调用链/路径查询/AI 解读/复制。 */
export default function ContextMenu() {
  const menu = useAppStore((s) => s.ctxMenu);
  const idx = useAppStore((s) => s.idx);
  const mode = useAppStore((s) => s.mode);
  const pathFrom = useAppStore((s) => s.pathFrom);
  const expandedIds = useAppStore((s) => s.expandedIds);

  const close = useAppStore((s) => s.closeCtxMenu);
  const selectNode = useAppStore((s) => s.selectNode);
  const drillNode = useAppStore((s) => s.drillNode);
  const toggleExpand = useAppStore((s) => s.toggleExpand);
  const chainFromNodeId = useAppStore((s) => s.chainFromNodeId);
  const openUsages = useAppStore((s) => s.openUsages);
  const setPathFrom = useAppStore((s) => s.setPathFrom);
  const runPathTo = useAppStore((s) => s.runPathTo);
  const openExplain = useAppStore((s) => s.openExplain);
  const startWalkthrough = useAppStore((s) => s.startWalkthrough);
  const filters = useAppStore((s) => s.filters);
  const setFilters = useAppStore((s) => s.setFilters);
  const addStepToStory = useAppStore((s) => s.addStepToStory);
  const editingStoryId = useAppStore((s) => s.editingStoryId);
  const editingStory = useAppStore((s) =>
    s.editingStoryId ? s.understanding?.stories.find((st) => st.id === s.editingStoryId) : null,
  );

  useEffect(() => {
    if (!menu) return;
    const onAny = () => close();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("click", onAny);
    window.addEventListener("contextmenu", onAny);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", onAny);
      window.removeEventListener("contextmenu", onAny);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu, close]);

  if (!menu || !idx) return null;
  const node = idx.nodeMap.get(menu.nodeId);
  if (!node) return null;

  const item = (label: string, fn: () => void, disabled = false) => (
    <button
      className="ctx-item"
      disabled={disabled}
      onClick={() => {
        close();
        fn();
      }}
    >
      {label}
    </button>
  );

  // 贴边时向左/向上翻转,避免菜单溢出窗口
  const style: React.CSSProperties = {
    left: Math.min(menu.x, window.innerWidth - 220),
    top: Math.min(menu.y, window.innerHeight - 300),
  };

  return (
    <div className="ctx-menu" style={style} onClick={(e) => e.stopPropagation()}>
      <div className="ctx-title" title={node.id}>
        {node.name}
      </div>
      {item("查看代码", () => selectNode(node))}
      {node.children.length > 0 && mode === "structure" && item("下钻进入", () => drillNode(node))}
      {node.children.length > 0 &&
        mode === "structure" &&
        item(expandedIds.includes(node.id) ? "收起(原图)" : "原图展开", () => toggleExpand(node))}
      {mode === "structure" &&
        item(filters.focusSelected ? "取消聚焦(显示全部节点)" : "聚焦此节点(隐藏无关)", () => {
          if (filters.focusSelected) {
            setFilters({ ...filters, focusSelected: false });
          } else {
            selectNode(node);
            setFilters({ ...filters, focusSelected: true });
          }
        })}
      {item("看调用链", () => chainFromNodeId(node.id))}
      {item("查看用法(被调用)", () => openUsages(node.id))}
      {item("场景走读(从此节点)", () => startWalkthrough(node.id))}
      {item(
        editingStoryId && editingStory
          ? `添加到故事线「${editingStory.title || "未命名"}」`
          : "添加到故事线(新建)",
        () => void addStepToStory(node.id),
      )}
      <div className="ctx-sep" />
      {item("路径查询:设为起点", () => setPathFrom(node.id))}
      {pathFrom &&
        pathFrom !== node.id &&
        item(`路径查询:${idx.nodeMap.get(pathFrom)?.name ?? "起点"} → 此节点`, () =>
          runPathTo(node.id),
        )}
      <div className="ctx-sep" />
      {item("AI 解读节点", () => openExplain({ node_id: node.id }, `AI 解读:${node.name}`))}
      {item("复制节点 ID", () => void navigator.clipboard.writeText(node.id))}
      {node.path &&
        item(node.id.includes("::") ? "复制方法路径" : "复制文件路径", () => {
          // 方法/类节点带上限定名(Java 签名去掉参数括号):src/Foo.java::Foo.bar
          const qual = node.id.includes("::")
            ? "::" + node.id.slice(node.id.indexOf("::") + 2).replace(/\(.*\)$/, "")
            : "";
          void navigator.clipboard.writeText(node.path! + qual);
        })}
    </div>
  );
}

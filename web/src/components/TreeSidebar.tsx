import { useEffect, useMemo, useRef, useState } from "react";
import { isNoiseNode, kindIcon, pathFromRoot } from "../model";
import { useAppStore } from "../store/appStore";
import type { TreeNode } from "../types";

interface RowProps {
  node: TreeNode;
  depth: number;
  expanded: Set<string>;
  toggle: (id: string) => void;
}

function Row({ node, depth, expanded, toggle }: RowProps) {
  const selectedId = useAppStore((s) => s.selectedId);
  const focusId = useAppStore((s) => s.focusId);
  const gotoNode = useAppStore((s) => s.gotoNode);
  const hideNoise = useAppStore((s) => s.filters.hideNoise);
  const note = useAppStore((s) => s.moduleNotes[node.id]);
  const userNote = useAppStore((s) => s.understanding?.notes[node.id]);

  const kids = hideNoise ? node.children.filter((c) => !isNoiseNode(c)) : node.children;
  const open = expanded.has(node.id);
  const cls = [
    "tree-row",
    node.id === selectedId ? "selected" : "",
    node.id === focusId ? "focused" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      <div
        className={cls}
        style={{ paddingLeft: depth * 14 + 6 }}
        title={note ? `${node.id}\n${note.text}` : node.id}
      >
        {kids.length > 0 ? (
          <button className="tree-caret" onClick={() => toggle(node.id)}>
            {open ? "▾" : "▸"}
          </button>
        ) : (
          <span className="tree-caret leaf" />
        )}
        <button className="tree-label" onClick={() => gotoNode(node)}>
          <span className={`node-icon kind-${node.kind}`}>{kindIcon(node.kind)}</span>
          <span className="tree-name">{node.name}</span>
          {userNote && (
            <span className="tree-note-mark" title={`我的笔记:${userNote.split("\n")[0]}`}>
              🔖
            </span>
          )}
          {kids.length > 0 && <span className="tree-count">{kids.length}</span>}
        </button>
      </div>
      {open &&
        kids.map((c) => (
          <Row key={c.id} node={c} depth={depth + 1} expanded={expanded} toggle={toggle} />
        ))}
    </>
  );
}

/** IDE 式项目结构树:与图联动(高亮当前焦点/选中),点击直达深层节点。 */
export default function TreeSidebar() {
  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const focusId = useAppStore((s) => s.focusId);
  const selectedId = useAppStore((s) => s.selectedId);
  const [expanded, setExpanded] = useState<Set<string>>(new Set(["root"]));
  const asideRef = useRef<HTMLElement>(null);

  // 选中变化时把选中行滚进可视区(祖先链已在同一次提交里展开,DOM 就绪);
  // 侧栏后开也能定位:挂载时该 effect 会跑一次
  useEffect(() => {
    if (!selectedId) return;
    asideRef.current?.querySelector(".tree-row.selected")?.scrollIntoView({ block: "nearest" });
  }, [selectedId]);

  // 焦点/选中变化时,自动展开其祖先链,保证在树里可见
  const ancestorIds = useMemo(() => {
    if (!idx) return [];
    const ids = new Set<string>();
    for (const target of [focusId, selectedId]) {
      if (!target) continue;
      for (const n of pathFromRoot(target, idx)) ids.add(n.id);
    }
    return [...ids];
  }, [idx, focusId, selectedId]);

  // "props 变化时调整 state"的官方模式:渲染期间检测变化并合并,避免 effect 级联渲染
  const ancestorKey = ancestorIds.join("|");
  const [prevKey, setPrevKey] = useState("");
  if (ancestorKey !== prevKey) {
    setPrevKey(ancestorKey);
    setExpanded((prev) => {
      const next = new Set(prev);
      ancestorIds.forEach((id) => next.add(id));
      return next;
    });
  }

  if (!analysis) return null;
  const toggle = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <aside className="tree-sidebar" ref={asideRef}>
      <Row node={analysis.tree} depth={0} expanded={expanded} toggle={toggle} />
    </aside>
  );
}

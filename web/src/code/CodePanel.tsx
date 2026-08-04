import { useEffect, useMemo, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { fetchFileEdges, openInIdea } from "../api";
import {
  buildJumpIndex,
  buildNameIndex,
  findNodeAtLine,
  kindIcon,
  resolveJump,
} from "../model";
import { useAppStore } from "../store/appStore";
import type { FileContent, RawEdge } from "../types";

interface CodePanelProps {
  file: FileContent | null;
  /** 需要高亮的行范围(图 -> 码 联动) */
  highlight: { start: number; end: number } | null;
  /** 用户在代码里点击了某行(码 -> 图 联动) */
  onLineClick: (path: string, line: number) => void;
  /** 用户圈选一段代码后点"AI 解读" */
  onExplainRange: (path: string, startLine: number, endLine: number) => void;
}

function langOf(path: string): string {
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".java")) return "java";
  if (path.endsWith(".ts") || path.endsWith(".tsx")) return "typescript";
  if (/\.(js|jsx|mjs|cjs)$/.test(path)) return "javascript";
  if (path.endsWith(".md")) return "markdown";
  return "plaintext";
}

export default function CodePanel({
  file,
  highlight,
  onLineClick,
  onExplainRange,
}: CodePanelProps) {
  const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);
  const decorRef = useRef<editor.IEditorDecorationsCollection | null>(null);
  const fileRef = useRef<FileContent | null>(null);
  // Monaco 由 CDN 异步加载,挂载可能晚于高亮变更;用 ref 保证挂载时能拿到最新值
  const highlightRef = useRef(highlight);
  // 记录选区所属文件,切换文件后自动失效,无需在 effect 里清空
  const [selection, setSelection] = useState<{ path: string; start: number; end: number } | null>(
    null,
  );
  const [outlineOpen, setOutlineOpen] = useState(false);

  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const recentFiles = useAppStore((s) => s.recentFiles);
  const openFilePath = useAppStore((s) => s.openFilePath);
  const closeRecentFile = useAppStore((s) => s.closeRecentFile);
  const closeAllFiles = useAppStore((s) => s.closeAllFiles);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const openUsages = useAppStore((s) => s.openUsages);

  // ---------- 代码内跳转定义(Ctrl+Click / F12 / Shift+F12) ----------
  // 多候选选择浮层(同名符号歧义时让用户挑)
  const [chooser, setChooser] = useState<{
    x: number;
    y: number;
    items: { id: string; label: string; file: string }[];
  } | null>(null);
  // 懒加载模式:当前文件的出向边由服务端提供(全量模式直接用 analysis.edges)
  const [lazyFileEdges, setLazyFileEdges] = useState<{ path: string; edges: RawEdge[] } | null>(
    null,
  );
  const lazyCacheRef = useRef(new Map<string, RawEdge[]>());
  const filePath = file?.path ?? null;
  useEffect(() => {
    if (!analysis?.lazy || !filePath) return;
    const cached = lazyCacheRef.current.get(filePath);
    if (cached) {
      setLazyFileEdges({ path: filePath, edges: cached });
      return;
    }
    let alive = true;
    fetchFileEdges(filePath)
      .then((edges) => {
        lazyCacheRef.current.set(filePath, edges);
        if (alive) setLazyFileEdges({ path: filePath, edges });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [analysis?.lazy, filePath]);

  const nameIdx = useMemo(() => (idx ? buildNameIndex(idx) : new Map<string, string[]>()), [idx]);
  const jumpIdx = useMemo(() => {
    if (!filePath || !idx) return new Map<number, { word: string; targetId: string }[]>();
    const edges = analysis?.lazy
      ? lazyFileEdges?.path === filePath
        ? lazyFileEdges.edges
        : []
      : (analysis?.edges ?? []);
    return buildJumpIndex(edges, filePath, idx);
  }, [filePath, idx, analysis, lazyFileEdges]);

  // Monaco 回调在挂载时创建一次,用 ref 让闭包始终拿到最新索引/动作
  const jumpCtxRef = useRef<{
    tryJump: (line: number, word: string, x: number, y: number) => boolean;
    findRefs: (line: number, word: string | null) => void;
  }>({ tryJump: () => false, findRefs: () => {} });
  useEffect(() => {
    jumpCtxRef.current = {
      tryJump: (line, word, x, y) => {
        if (!idx) return false;
        const targets = resolveJump(jumpIdx, nameIdx, line, word);
        if (targets.length === 0) return false;
        if (targets.length === 1) {
          gotoNodeId(targets[0]);
          return true;
        }
        setChooser({
          x,
          y,
          items: targets.map((id) => {
            const n = idx.nodeMap.get(id);
            return {
              id,
              label: n?.name ?? id,
              file: n?.path ?? id.split("::")[0],
            };
          }),
        });
        return true;
      },
      findRefs: (line, word) => {
        const f = fileRef.current;
        if (!f) return;
        // 词能唯一解析到目标 → 查该目标的引用;否则查光标所在定义节点
        const targets = word ? resolveJump(jumpIdx, nameIdx, line, word) : [];
        const nodeId =
          targets.length === 1
            ? targets[0]
            : findNodeAtLine(analysis?.position_index[f.path], line);
        if (nodeId) openUsages(nodeId);
      },
    };
  });

  // 当前文件的大纲:position_index 里的节点条目,按嵌套关系缩进
  const outline = useMemo(() => {
    if (!file || !analysis || !idx) return [];
    const entries = analysis.position_index[file.path] ?? [];
    const stack: number[] = []; // 各层的 end 行
    return entries.map((e) => {
      while (stack.length && e.start > stack[stack.length - 1]) stack.pop();
      const depth = stack.length;
      stack.push(e.end);
      const n = idx.nodeMap.get(e.node);
      return { ...e, depth, name: n?.name ?? e.node, kind: n?.kind ?? "function" };
    });
  }, [file, analysis, idx]);

  const applyHighlight = () => {
    const ed = editorRef.current;
    if (!ed) return;
    decorRef.current?.clear();
    const hl = highlightRef.current;
    if (!hl) return;
    decorRef.current = ed.createDecorationsCollection([
      {
        range: {
          startLineNumber: hl.start,
          startColumn: 1,
          endLineNumber: hl.end,
          endColumn: 1,
        },
        options: {
          isWholeLine: true,
          className: "hl-range",
          linesDecorationsClassName: "hl-gutter",
        },
      },
    ]);
    // 单行跳转(点行号)居中显示,上下文都看得到;多行范围(选中函数/类)
    // 仍靠上,函数头对齐顶部、函数体尽量落在视口内
    if (hl.end > hl.start) ed.revealLineNearTop(hl.start);
    else ed.revealLineInCenter(hl.start);
  };

  const onMount: OnMount = (ed, monaco) => {
    editorRef.current = ed;
    ed.onMouseDown((e) => {
      setChooser(null);
      const pos = e.target.position;
      const f = fileRef.current;
      if (!pos || !f) return;
      if (e.event.ctrlKey || e.event.metaKey) {
        const word = ed.getModel()?.getWordAtPosition(pos)?.word;
        if (word && jumpCtxRef.current.tryJump(pos.lineNumber, word, e.event.posx, e.event.posy)) {
          return;
        }
      }
      onLineClick(f.path, pos.lineNumber);
    });
    // 光标处的屏幕坐标(多候选浮层定位用)
    const screenPos = (pos: { lineNumber: number; column: number }) => {
      const dom = ed.getDomNode();
      const sp = ed.getScrolledVisiblePosition(pos);
      if (!dom || !sp) return { x: 200, y: 200 };
      const rect = dom.getBoundingClientRect();
      return { x: rect.left + sp.left, y: rect.top + sp.top + sp.height };
    };
    ed.addAction({
      id: "codemap.gotoDefinition",
      label: "跳转到定义",
      keybindings: [monaco.KeyCode.F12],
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1.5,
      run: (editor) => {
        const pos = editor.getPosition();
        if (!pos) return;
        const word = editor.getModel()?.getWordAtPosition(pos)?.word;
        if (!word) return;
        const { x, y } = screenPos(pos);
        jumpCtxRef.current.tryJump(pos.lineNumber, word, x, y);
      },
    });
    ed.addAction({
      id: "codemap.findReferences",
      label: "查看引用",
      keybindings: [monaco.KeyMod.Shift | monaco.KeyCode.F12],
      contextMenuGroupId: "navigation",
      contextMenuOrder: 1.6,
      run: (editor) => {
        const pos = editor.getPosition();
        if (!pos) return;
        const word = editor.getModel()?.getWordAtPosition(pos)?.word ?? null;
        jumpCtxRef.current.findRefs(pos.lineNumber, word);
      },
    });
    ed.onDidChangeCursorSelection((e) => {
      const s = e.selection;
      const f = fileRef.current;
      if (f && (s.startLineNumber !== s.endLineNumber || s.startColumn !== s.endColumn)) {
        setSelection({ path: f.path, start: s.startLineNumber, end: s.endLineNumber });
      } else {
        setSelection(null);
      }
    });
    applyHighlight();
  };

  useEffect(() => {
    fileRef.current = file;
  }, [file]);

  useEffect(() => {
    highlightRef.current = highlight;
    applyHighlight();
  });

  if (!file) {
    return (
      <div className="code-empty">
        <p>点击左侧图谱中的节点查看源码</p>
      </div>
    );
  }

  return (
    <div className="code-panel">
      {recentFiles.length > 0 && (
        <div className="file-tabs">
          {recentFiles.map((p) => (
            <span
              key={p}
              className={`file-tab${p === file.path ? " active" : ""}`}
              onClick={() => void openFilePath(p)}
              title={p}
            >
              {p.split("/").pop()}
              <button
                className="tab-close"
                title="关闭此文件"
                onClick={(e) => {
                  e.stopPropagation();
                  closeRecentFile(p);
                }}
              >
                ×
              </button>
            </span>
          ))}
          <button
            className="tabs-close-all"
            title="关闭所有文件并收起代码区"
            onClick={() => closeAllFiles()}
          >
            全部关闭
          </button>
        </div>
      )}
      <div className="code-toolbar">
        <span className="code-path" title={file.abs_path}>
          {file.path}
        </span>
        {outline.length > 0 && (
          <div className="outline-box">
            <button className="btn" onClick={() => setOutlineOpen((v) => !v)} title="文件大纲">
              大纲 {outlineOpen ? "▴" : "▾"}
            </button>
            {outlineOpen && (
              <ul className="outline-list">
                {outline.map((o, i) => (
                  <li key={i}>
                    <button
                      style={{ paddingLeft: o.depth * 14 + 8 }}
                      onClick={() => {
                        setOutlineOpen(false);
                        onLineClick(file.path, o.start);
                      }}
                      title={`${o.node} · L${o.start}-${o.end}`}
                    >
                      <span className={`node-icon kind-${o.kind}`}>{kindIcon(o.kind)}</span>
                      {o.name}
                      <span className="outline-line">L{o.start}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        {selection && selection.path === file.path && (
          <button
            className="btn ai"
            onClick={() => onExplainRange(file.path, selection.start, selection.end)}
            title="只把选中的这段代码交给大模型解读"
          >
            AI 解读选中 L{selection.start}-{selection.end}
          </button>
        )}
        <button
          className="btn"
          onClick={() => openInIdea(file.abs_path, highlight?.start ?? 1)}
          title="预留功能:通过 IDEA 内置服务(端口 63342)定位;需 IDEA 已打开"
        >
          在 IDEA 中打开
        </button>
      </div>
      {chooser && (
        <div
          className="ctx-menu jump-chooser"
          style={{ left: chooser.x, top: chooser.y }}
          onMouseLeave={() => setChooser(null)}
        >
          <div className="ctx-title">跳转到…</div>
          {chooser.items.map((it) => (
            <button
              key={it.id}
              className="ctx-item"
              title={it.id}
              onClick={() => {
                setChooser(null);
                gotoNodeId(it.id);
              }}
            >
              {it.label}
              <span className="jump-file">{it.file}</span>
            </button>
          ))}
        </div>
      )}
      <Editor
        height="100%"
        path={file.path}
        language={langOf(file.path)}
        value={file.content}
        theme="vs-dark"
        onMount={onMount}
        options={{
          readOnly: true,
          minimap: { enabled: true },
          fontSize: 13,
          scrollBeyondLastLine: false,
          folding: true,
          renderLineHighlight: "all",
        }}
      />
    </div>
  );
}

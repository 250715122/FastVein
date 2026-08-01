import { useEffect, useMemo, useRef, useState } from "react";
import Editor, { type OnMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { openInIdea } from "../api";
import { kindIcon } from "../model";
import { useAppStore } from "../store/appStore";
import type { FileContent } from "../types";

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

  const onMount: OnMount = (ed) => {
    editorRef.current = ed;
    ed.onMouseDown((e) => {
      const line = e.target.position?.lineNumber;
      const f = fileRef.current;
      if (line && f) onLineClick(f.path, line);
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

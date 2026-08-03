import { useEffect, useMemo, useRef, useState } from "react";
import { marked } from "marked";
import { fetchNodeUsages } from "../api";
import {
  computeOutgoing,
  computeUsages,
  kindIcon,
  kindLabel,
  VIA_DESC,
  VIA_LABELS,
  type OutgoingResult,
  type UsagesResult,
} from "../model";
import { useAppStore } from "../store/appStore";
import { useDrawerWidth } from "./drawerWidth";

const CORE_COMP_LABELS = ["依赖枢纽", "被引用", "入口可达", "变更热点"];

/** 我的笔记:Markdown 编辑/预览,防抖保存(与 AI 标注互补,是完整的人写理解) */
function UserNoteSection({ nodeId }: { nodeId: string }) {
  const saved = useAppStore((s) => s.understanding?.notes[nodeId] ?? "");
  const saveUserNote = useAppStore((s) => s.saveUserNote);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(saved);
  const [lastNodeId, setLastNodeId] = useState(nodeId);
  const timer = useRef<number | null>(null);

  // 换选节点时退出编辑态并同步内容(渲染期间调整 state,官方推荐模式)
  if (lastNodeId !== nodeId) {
    setLastNodeId(nodeId);
    setEditing(false);
    setDraft(saved);
  }

  const scheduleSave = (text: string) => {
    setDraft(text);
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void saveUserNote(nodeId, text), 800);
  };
  const flush = () => {
    if (timer.current != null) {
      window.clearTimeout(timer.current);
      timer.current = null;
    }
    if (draft !== saved) void saveUserNote(nodeId, draft);
  };
  const html = useMemo(() => (saved ? (marked.parse(saved) as string) : ""), [saved]);

  return (
    <section className="usage-group user-note">
      <div className="usage-target">
        <span className="usage-group-title" title="用 Markdown 记录你对这个节点的理解,项目级保存">
          我的笔记
        </span>
        <button
          className="btn mini"
          onClick={() => {
            if (editing) flush();
            else setDraft(saved);
            setEditing(!editing);
          }}
        >
          {editing ? "完成" : saved ? "编辑" : "写笔记"}
        </button>
      </div>
      {editing ? (
        <textarea
          className="note-editor"
          value={draft}
          placeholder="支持 Markdown。写下这段代码在做什么、为什么这样设计、坑在哪…"
          autoFocus
          onChange={(e) => scheduleSave(e.target.value)}
          onBlur={flush}
        />
      ) : saved ? (
        <div className="ai-markdown note-preview" dangerouslySetInnerHTML={{ __html: html }} />
      ) : null}
    </section>
  );
}

/** 节点详情抽屉:单击节点自动展开。概要卡 + 核心度 + 被调用(Find Usages)+ 出向依赖 + 数据字段 + 快捷操作。 */
export default function UsageDrawer() {
  const nodeId = useAppStore((s) => s.usagesNodeId);
  const analysis = useAppStore((s) => s.analysis);
  const idx = useAppStore((s) => s.idx);
  const coreness = useAppStore((s) => s.coreness);
  const moduleNote = useAppStore((s) =>
    s.usagesNodeId ? s.moduleNotes[s.usagesNodeId] : undefined,
  );
  const close = useAppStore((s) => s.closeUsages);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const openFileAtLine = useAppStore((s) => s.openFileAtLine);
  const chainFromNodeId = useAppStore((s) => s.chainFromNodeId);
  const startWalkthrough = useAppStore((s) => s.startWalkthrough);
  const openExplain = useAppStore((s) => s.openExplain);
  const setPathFrom = useAppStore((s) => s.setPathFrom);
  const addStepToStory = useAppStore((s) => s.addStepToStory);
  const { width, onResizeStart } = useDrawerWidth();

  // 懒加载模式:用法/出向依赖由服务端在 SQLite 上反查(全量边不在浏览器)
  const lazy = analysis?.lazy === true;
  // 结果带节点 key 缓存,渲染时按 key 匹配,避免在 effect 里同步清 state
  const [remoteState, setRemoteState] = useState<{
    key: string;
    data: { usages: UsagesResult; outgoing: OutgoingResult } | null;
  } | null>(null);
  useEffect(() => {
    if (!lazy || !nodeId) return;
    let alive = true;
    fetchNodeUsages(nodeId)
      .then((r) => alive && setRemoteState({ key: nodeId, data: r }))
      .catch(() => alive && setRemoteState({ key: nodeId, data: null }));
    return () => {
      alive = false;
    };
  }, [lazy, nodeId]);
  const remote = lazy && nodeId && remoteState?.key === nodeId ? remoteState.data : null;

  const localUsages = useMemo(
    () => (!lazy && nodeId && analysis && idx ? computeUsages(analysis, idx, nodeId) : null),
    [lazy, nodeId, analysis, idx],
  );
  const localOutgoing = useMemo(
    () => (!lazy && nodeId && analysis && idx ? computeOutgoing(analysis, idx, nodeId) : null),
    [lazy, nodeId, analysis, idx],
  );
  const usages = lazy ? (remote?.usages ?? null) : localUsages;
  const outgoing = lazy ? (remote?.outgoing ?? null) : localOutgoing;
  // 子树内的所有静态入口:文件/目录节点也能识别"这是入口文件",不再误报死代码
  const subtreeEntries = useMemo(() => {
    if (!nodeId || !analysis || !idx) return [];
    const root = idx.nodeMap.get(nodeId);
    const inside = new Set<string>([nodeId]);
    if (root) {
      const walk = (n: NonNullable<typeof root>) => {
        inside.add(n.id);
        n.children.forEach(walk);
      };
      walk(root);
    }
    return (analysis.entrypoints ?? []).filter((e) => inside.has(e.node));
  }, [nodeId, analysis, idx]);

  if (!nodeId || !idx || !analysis) return null;
  if (lazy && (!usages || !outgoing)) {
    return (
      <aside className="ai-drawer edge-drawer usage-drawer" style={{ width }}>
        <div className="drawer-resizer" onPointerDown={onResizeStart} />
        <div className="ai-head">
          <span className="ai-title">节点详情</span>
          <button className="btn" onClick={close}>
            关闭
          </button>
        </div>
        <div className="ai-body">
          <p className="drawer-empty">正在查询用法…</p>
        </div>
      </aside>
    );
  }
  if (!usages || !outgoing) return null;
  const node = idx.nodeMap.get(nodeId);
  const nameOf = (id: string) => idx.nodeMap.get(id)?.name ?? id.split("::").pop() ?? id;
  // 父路径:方法/类 = 文件路径 + 外层类限定;模块(文件)= 所在目录
  const parentOf = (id: string) => {
    const sep = id.indexOf("::");
    if (sep < 0) {
      const slash = id.lastIndexOf("/");
      return slash > 0 ? id.slice(0, slash) : "";
    }
    const file = id.slice(0, sep);
    const qual = id.slice(sep + 2).split(".");
    qual.pop();
    return qual.length ? `${file}::${qual.join(".")}` : file;
  };
  const fileOf = (id: string) => idx.nodeMap.get(id)?.path ?? null;
  const jumpNode = (id: string) => {
    close();
    gotoNodeId(id);
  };
  const jumpLine = (path: string, line: number) => {
    void openFileAtLine(path, line);
  };
  // 父路径:方法名 同行显示,父路径灰色、方法名高亮,随面板宽度换行
  const endpoint = (id: string) => (
    <button className="leaf-node inline" onClick={() => jumpNode(id)} title={id}>
      {parentOf(id) && <span className="leaf-parent-inline">{parentOf(id)}:</span>}
      <span className="leaf-name">{nameOf(id)}</span>
    </button>
  );

  const entry = analysis.entrypoints?.find((e) => e.node === nodeId);
  // 入口的简短标签:HTTP 显示方法+路由,main 显示触发说明
  const entryLabel = (e: (typeof subtreeEntries)[number]) =>
    e.kind === "http"
      ? `${e.method || "HTTP"} ${e.path}`
      : e.kind === "rpc"
        ? `RPC ${e.path}`
        : e.kind === "udf"
          ? `UDF ${e.path}`
          : e.path || "main";
  const score = coreness?.scores[nodeId];
  const comp = coreness?.components[nodeId];
  const docLines = node?.docstring ? node.docstring.split("\n").slice(0, 3).join("\n") : "";
  const lineCount =
    node?.start_line != null && node?.end_line != null ? node.end_line - node.start_line + 1 : null;
  const nodeFile = node ? (fileOf(nodeId) ?? node.path ?? null) : null;

  return (
    <aside className="ai-drawer edge-drawer usage-drawer" style={{ width }}>
      <div className="drawer-resizer" onPointerDown={onResizeStart} title="拖动调整面板宽度" />
      <div className="ai-head">
        <span className="ai-title">节点详情:{nameOf(nodeId)}</span>
        <button className="btn" onClick={close}>
          关闭
        </button>
      </div>
      <div className="ai-body">
        {/* 概要卡:这是什么 */}
        {node && (
          <section className="detail-card">
            <div className="detail-head">
              <span className={`node-icon kind-${node.kind}`}>{kindIcon(node.kind)}</span>
              <span className="detail-name">{node.name}</span>
              <span className="detail-kind">{kindLabel(node.kind)}</span>
              {entry ? (
                <span className="entry-badge" title={`静态入口:${entry.path}`}>
                  {entry.kind === "http"
                    ? `${entry.method || "HTTP"} 入口`
                    : entry.kind === "rpc"
                      ? "RPC 入口"
                      : entry.kind === "udf"
                        ? "UDF 入口"
                        : "main 入口"}
                </span>
              ) : (
                subtreeEntries.length > 0 && (
                  <span
                    className="entry-badge"
                    title={subtreeEntries.map((e) => entryLabel(e)).join("\n")}
                  >
                    含 {subtreeEntries.length} 个入口
                  </span>
                )
              )}
            </div>
            {moduleNote && <div className="detail-note">{moduleNote.text}</div>}
            {node.signature && <code className="detail-sig">{node.signature}</code>}
            {docLines && <pre className="detail-doc">{docLines}</pre>}
            {nodeFile && (
              <button
                className="detail-file"
                title="打开源码"
                onClick={() => jumpLine(nodeFile, node.start_line ?? 1)}
              >
                {nodeFile}
                {node.start_line != null && `:${node.start_line}`}
                {lineCount != null && ` · ${lineCount} 行`}
              </button>
            )}
            <div className="quick-actions">
              <button className="btn mini" onClick={() => chainFromNodeId(nodeId)}>
                看调用链
              </button>
              <button className="btn mini" onClick={() => startWalkthrough(nodeId)}>
                场景走读
              </button>
              <button
                className="btn mini"
                onClick={() => {
                  close();
                  openExplain({ node_id: nodeId }, `AI 解读:${node.name}`);
                }}
              >
                AI 解读
              </button>
              <button
                className="btn mini"
                title="以此节点为起点,再右键另一节点查两点路径"
                onClick={() => setPathFrom(nodeId)}
              >
                设为路径起点
              </button>
              <button
                className="btn mini"
                title="把该节点追加为故事线的一步(没有编辑中的故事线时自动新建)"
                onClick={() => void addStepToStory(nodeId)}
              >
                添加到故事线
              </button>
            </div>
          </section>
        )}

        {/* 我的笔记:人写的完整理解(与一句话概念标注互补) */}
        <UserNoteSection nodeId={nodeId} />

        {/* 核心度:它有多重要 */}
        {score != null && (
          <section className="usage-group">
            <div className="usage-target">
              <span
                className="usage-group-title"
                title="综合 PageRank / 被引用数 / 入口可达 / Git 变更热度的重要性评分"
              >
                核心度 {Math.round(score * 100)}%
              </span>
            </div>
            {comp && (
              <div className="core-bars">
                {comp.map((v, i) => (
                  <div className="core-bar-row" key={i}>
                    <span className="core-bar-label">{CORE_COMP_LABELS[i]}</span>
                    <span className="core-bar">
                      <span
                        className="core-bar-fill"
                        style={{ width: `${Math.round(v * 100)}%` }}
                      />
                    </span>
                    <span className="core-bar-val">{Math.round(v * 100)}%</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* 数据对象字段 */}
        {node?.role === "data" && !!node.fields?.length && (
          <section className="usage-group">
            <div className="usage-target">
              <span className="usage-group-title">数据字段({node.fields.length})</span>
            </div>
            <ul className="fields-list">
              {node.fields.map((f) => (
                <li key={f.name}>
                  <code>{f.name}</code>
                  {f.type && <span className="field-type">{f.type}</span>}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* 被调用(Find Usages) */}
        <section className="detail-section-head">
          <span className="usage-group-title">
            被调用({usages.callCount} 处
            {usages.importOnly.length > 0 && ` · ${usages.importOnly.length} 个仅导入`})
          </span>
        </section>
        {usages.total === 0 &&
          (subtreeEntries.length > 0 ? (
            <>
              <p className="drawer-empty">
                这里是{subtreeEntries.some((e) => e.kind === "http") ? " HTTP " : "运行"}
                入口,由外部请求或框架触发,代码内没有调用方是正常的。
              </p>
              <ul className="entry-inline-list">
                {subtreeEntries.map((e, i) => (
                  <li key={i}>
                    <span className={`entry-tag kind-${e.kind}`}>
                      {e.kind === "http"
                        ? e.method || "HTTP"
                        : e.kind === "rpc"
                          ? "RPC"
                          : e.kind === "udf"
                            ? "UDF"
                            : "MAIN"}
                    </span>
                    <span className="entry-path">{e.kind === "http" ? e.path : entryLabel(e)}</span>
                    {e.node !== nodeId && (
                      <button
                        className="leaf-node inline"
                        title={e.node}
                        onClick={() => jumpNode(e.node)}
                      >
                        <span className="leaf-name">{nameOf(e.node)}</span>
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="drawer-empty">
              未发现项目内引用:可能是死代码,或仅被框架/反射/项目外代码调用。
            </p>
          ))}
        {usages.total > 0 && !entry && subtreeEntries.length > 0 && (
          <p className="usage-hint">
            另含 {subtreeEntries.length} 个入口(
            {subtreeEntries
              .slice(0, 3)
              .map((e) => entryLabel(e))
              .join("、")}
            {subtreeEntries.length > 3 && " 等"}),由外部请求/框架触发
          </p>
        )}
        {usages.groups.map((g) => (
          <section className="usage-group" key={g.target}>
            <div className="usage-target">
              {endpoint(g.target)}
              <span className="usage-count">
                {g.refs.length} 处 · 共 {g.count} 次
              </span>
            </div>
            <ul className="edge-leaf-list">
              {g.refs.map((r, i) => {
                const srcFile = fileOf(r.source);
                return (
                  <li key={i}>
                    <div className="usage-ref">
                      {endpoint(r.source)}
                      <span className="usage-ref-meta">
                        {r.via && (
                          <span className="leaf-via" title={VIA_DESC[r.via] ?? r.via}>
                            {VIA_LABELS[r.via] ?? r.via}
                          </span>
                        )}
                        {!r.via && r.confidence === "heuristic" && (
                          <span className="leaf-heur">启发式</span>
                        )}
                        {r.type === "inherit" && <span className="leaf-heur">继承</span>}
                        {srcFile &&
                          r.lines?.map((ln) => (
                            <button
                              key={ln}
                              className="btn mini"
                              onClick={() => jumpLine(srcFile, ln)}
                              title={`${srcFile}:${ln}`}
                            >
                              L{ln}
                            </button>
                          ))}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {usages.importOnly.length > 0 && (
          <section className="usage-group">
            <div className="usage-target">
              <span
                className="usage-group-title"
                title="导入了该节点但未检出任何直接调用:可能作为工厂映射、类型注解、返回值等被间接使用,点「使用点」行号人工确认"
              >
                仅导入,未检出直接调用({usages.importOnly.length})
              </span>
            </div>
            <p className="usage-hint">
              可能作为工厂映射 / 类型注解 / 返回值等间接使用,点「使用点」行号确认
            </p>
            <ul className="edge-leaf-list">
              {usages.importOnly.map((r, i) => {
                const srcFile = fileOf(r.source);
                return (
                  <li key={i}>
                    <div className="usage-ref">{endpoint(r.source)}</div>
                    {!!r.symbols?.length && (
                      <div className="leaf-symbols">
                        <span className="leaf-meta-label">导入了</span>
                        {r.symbols.map((s) => (
                          <code key={s} className="leaf-symbol">
                            {s}
                          </code>
                        ))}
                      </div>
                    )}
                    {srcFile && (!!r.lines?.length || !!r.ref_lines?.length) && (
                      <div className="leaf-lines">
                        {!!r.lines?.length && (
                          <>
                            <span className="leaf-meta-label">导入处</span>
                            {r.lines.map((ln) => (
                              <button
                                key={ln}
                                className="btn mini"
                                onClick={() => jumpLine(srcFile, ln)}
                                title={`${srcFile}:${ln}`}
                              >
                                L{ln}
                              </button>
                            ))}
                          </>
                        )}
                        {!!r.ref_lines?.length && (
                          <>
                            <span className="leaf-meta-label">使用点</span>
                            {r.ref_lines.map((ln) => (
                              <button
                                key={ln}
                                className="btn mini"
                                onClick={() => jumpLine(srcFile, ln)}
                                title={`${srcFile}:${ln}`}
                              >
                                L{ln}
                              </button>
                            ))}
                          </>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {/* 出向依赖:它调用了谁 */}
        <section className="detail-section-head">
          <span
            className="usage-group-title"
            title="选中节点(含内部方法)向外发出的调用/继承/框架边,按目标文件聚合"
          >
            它调用了谁({outgoing.callCount} 处 · {outgoing.fileCount} 个文件)
          </span>
        </section>
        {outgoing.callCount === 0 && (
          <p className="drawer-empty">没有出向调用:不依赖项目内其他代码。</p>
        )}
        {outgoing.groups.map((g) => (
          <section className="usage-group" key={g.file}>
            <div className="usage-target">
              {endpoint(g.file)}
              <span className="usage-count">
                {g.refs.length} 处 · 共 {g.count} 次
              </span>
            </div>
            <ul className="edge-leaf-list">
              {g.refs.map((r, i) => {
                const srcFile = fileOf(r.source);
                return (
                  <li key={i}>
                    <div className="usage-ref">
                      {endpoint(r.target)}
                      <span className="usage-ref-meta">
                        {r.via && (
                          <span className="leaf-via" title={VIA_DESC[r.via] ?? r.via}>
                            {VIA_LABELS[r.via] ?? r.via}
                          </span>
                        )}
                        {!r.via && r.confidence === "heuristic" && (
                          <span className="leaf-heur">启发式</span>
                        )}
                        {r.type === "inherit" && <span className="leaf-heur">继承</span>}
                        {srcFile &&
                          r.lines?.map((ln) => (
                            <button
                              key={ln}
                              className="btn mini"
                              onClick={() => jumpLine(srcFile, ln)}
                              title={`调用点 ${srcFile}:${ln}`}
                            >
                              L{ln}
                            </button>
                          ))}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {outgoing.fileCount > outgoing.groups.length && (
          <p className="usage-hint">仅展示次数最多的前 {outgoing.groups.length} 个目标文件</p>
        )}
      </div>
    </aside>
  );
}

import { useState } from "react";
import { useAppStore } from "../store/appStore";

/** 运维/工具类目录:此类 main 脚本折叠展示,避免淹没业务主入口 */
const SCRIPT_DIRS = new Set(["scripts", "tools", "bin", "tests", "test"]);

function isScriptEntry(node: string): boolean {
  const top = node.split("/")[0];
  return SCRIPT_DIRS.has(top);
}

/** 入口清单:静态识别的框架入口(确定)与 AI 推断入口并列。 */
export default function EntryDrawer() {
  const open = useAppStore((s) => s.entryOpen);
  const analysis = useAppStore((s) => s.analysis);
  const toggle = useAppStore((s) => s.toggleEntryPanel);
  const gotoNodeId = useAppStore((s) => s.gotoNodeId);
  const chainFromNodeId = useAppStore((s) => s.chainFromNodeId);
  const startWalkthrough = useAppStore((s) => s.startWalkthrough);
  const [scriptsOpen, setScriptsOpen] = useState(false);
  // 大项目入口可达数千条(如 thrift RPC),分页渲染避免卡顿
  const [limit, setLimit] = useState(150);

  if (!open || !analysis) return null;
  const statics = analysis.entrypoints ?? [];
  const aiEntries = analysis.ai?.entries ?? [];
  const mainEntries = statics.filter((e) => e.kind === "main" && isScriptEntry(e.node));
  const primary = statics.filter((e) => e.kind !== "main" || !isScriptEntry(e.node));
  const tagText = (e: (typeof statics)[number]) =>
    e.kind === "http"
      ? e.method || "HTTP"
      : e.kind === "rpc"
        ? "RPC"
        : e.kind === "udf"
          ? "UDF"
          : "MAIN";

  return (
    <aside className="ai-drawer entry-drawer">
      <div className="ai-head">
        <span className="ai-title">入口清单</span>
        <button className="btn" onClick={toggle}>
          关闭
        </button>
      </div>
      <div className="ai-body">
        <h3>静态识别(确定)</h3>
        {statics.length === 0 && (
          <p className="drawer-empty">
            未识别到框架入口(HTTP 路由 / main)。旧缓存请强制全量刷新一次。
          </p>
        )}
        <ul className="entry-list">
          {primary.slice(0, limit).map((e, i) => (
            <li key={i} onClick={() => gotoNodeId(e.node)} title={e.node}>
              <span className={`entry-tag kind-${e.kind}`}>{tagText(e)}</span>
              <span className="entry-path">{e.path}</span>
              <span className="entry-node">{e.node}</span>
              <button
                className="btn mini"
                onClick={(ev) => {
                  ev.stopPropagation();
                  chainFromNodeId(e.node);
                }}
                title="从该入口看调用链"
              >
                调用链
              </button>
              <button
                className="btn mini"
                onClick={(ev) => {
                  ev.stopPropagation();
                  startWalkthrough(e.node);
                }}
                title="从该入口开始场景走读(按执行顺序逐步看)"
              >
                走读
              </button>
            </li>
          ))}
        </ul>
        {primary.length > limit && (
          <button className="entry-group-toggle" onClick={() => setLimit((l) => l + 300)}>
            显示更多(还有 {primary.length - limit} 条)
          </button>
        )}
        {mainEntries.length > 0 && (
          <>
            <button
              className="entry-group-toggle"
              onClick={() => setScriptsOpen((v) => !v)}
              title="scripts/tools/tests 等目录下的运维脚本;手动运行的独立进程,无代码上游属正常"
            >
              {scriptsOpen ? "▾" : "▸"} 脚本入口({mainEntries.length})
            </button>
            {scriptsOpen && (
              <ul className="entry-list">
                {mainEntries.map((e, i) => (
                  <li key={i} onClick={() => gotoNodeId(e.node)} title={e.node}>
                    <span className="entry-tag kind-main">脚本</span>
                    <span className="entry-path">{e.path}</span>
                    <span className="entry-node">{e.node}</span>
                    <button
                      className="btn mini"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        chainFromNodeId(e.node);
                      }}
                      title="从该入口看调用链"
                    >
                      调用链
                    </button>
                    <button
                      className="btn mini"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        startWalkthrough(e.node);
                      }}
                      title="从该入口开始场景走读(按执行顺序逐步看)"
                    >
                      走读
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}

        <h3>AI 推断</h3>
        {aiEntries.length === 0 && (
          <p className="drawer-empty">暂无。点击「AI 总览」生成后会在此并列展示。</p>
        )}
        <ul className="entry-list">
          {aiEntries.map((e, i) => (
            <li key={i} onClick={() => gotoNodeId(e.node)} title={e.reason}>
              <span className="entry-tag kind-ai">AI</span>
              <span className="entry-path">{e.feature}</span>
              <span className="entry-node">{e.node}</span>
              <button
                className="btn mini"
                onClick={(ev) => {
                  ev.stopPropagation();
                  chainFromNodeId(e.node);
                }}
                title="从该入口看调用链"
              >
                调用链
              </button>
              <button
                className="btn mini"
                onClick={(ev) => {
                  ev.stopPropagation();
                  startWalkthrough(e.node);
                }}
                title="从该入口开始场景走读(按执行顺序逐步看)"
              >
                走读
              </button>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

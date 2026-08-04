import { useState } from "react";
import { deleteProject, fetchAnalysis, requestAnalyzeAsync } from "../api";
import { useAppStore } from "../store/appStore";

export default function Landing() {
  const projects = useAppStore((s) => s.projects);
  const setAnalysis = useAppStore((s) => s.setAnalysis);
  const setFocusId = useAppStore((s) => s.setFocusId);
  const reloadProjects = useAppStore((s) => s.reloadProjects);
  const switchProject = useAppStore((s) => s.switchProject);

  const [path, setPath] = useState("");
  const [gitUrl, setGitUrl] = useState("");
  const [classpath, setClasspath] = useState("");
  const [deep, setDeep] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ msg: string; pct: number | null } | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    setProgress({ msg: "提交任务…", pct: null });
    try {
      await requestAnalyzeAsync({ path, git_url: gitUrl, classpath, deep, force: true }, (t) =>
        setProgress({ msg: t.progress, pct: t.percent }),
      );
      const a = await fetchAnalysis();
      if (a) {
        setAnalysis(a);
        setFocusId("root");
        void reloadProjects();
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };

  return (
    <div className="center-page">
      <div className="landing">
        <h1>FastVein</h1>
        <p className="sub">迅脉 · 静态分析驱动,快速理清代码脉络</p>

        {projects.length > 0 && (
          <div className="recent-projects">
            <label>已缓存的项目</label>
            <ul>
              {projects.map((p) => (
                <li key={p.id}>
                  <button className="btn" disabled={busy} onClick={() => void switchProject(p.id)}>
                    打开 {p.name}
                  </button>
                  <span className="recent-meta">
                    {p.language} · {p.stats?.files ?? "?"} 文件
                  </span>
                  <button
                    className="btn danger"
                    disabled={busy}
                    onClick={async () => {
                      await deleteProject(p.id);
                      location.reload();
                    }}
                  >
                    删除
                  </button>
                </li>
              ))}
            </ul>
            <div className="or">或分析新项目</div>
          </div>
        )}

        <label>本地仓库路径</label>
        <input
          value={path}
          onChange={(e) => setPath(e.target.value)}
          placeholder="D:\repos\my-project"
          disabled={busy}
        />
        <div className="or">或</div>
        <label>Git 仓库地址</label>
        <input
          value={gitUrl}
          onChange={(e) => setGitUrl(e.target.value)}
          placeholder="https://github.com/user/repo.git"
          disabled={busy}
        />
        <label>Java classpath(可选,额外 jar;Maven 项目会自动尝试收集)</label>
        <input
          value={classpath}
          onChange={(e) => setClasspath(e.target.value)}
          placeholder="C:\libs\foo.jar;C:\libs\bar.jar"
          disabled={busy}
        />
        <label className="deep-toggle">
          <input
            type="checkbox"
            checked={deep}
            onChange={(e) => setDeep(e.target.checked)}
            disabled={busy}
          />
          Python 深度解析(jedi 类型推断,调用边更全但明显更慢)
        </label>
        <button className="btn primary" onClick={run} disabled={busy || (!path && !gitUrl)}>
          {busy ? "分析中…" : "开始分析"}
        </button>
        {busy && progress && (
          <div className="progress-box">
            <div className="progress-bar">
              <div
                className={`progress-fill${progress.pct == null ? " indeterminate" : ""}`}
                style={progress.pct != null ? { width: `${progress.pct}%` } : undefined}
              />
            </div>
            <p className="progress-msg">{progress.msg}</p>
          </div>
        )}
        {err && <p className="error">{err}</p>}
      </div>
    </div>
  );
}

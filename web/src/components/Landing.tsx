import { useState } from "react";
import { deleteProject, fetchAnalysis, requestAnalyze } from "../api";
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
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      await requestAnalyze({ path, git_url: gitUrl, classpath, force: true });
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
    }
  };

  return (
    <div className="center-page">
      <div className="landing">
        <h1>CodeMap</h1>
        <p className="sub">静态分析驱动的源码可视化解读工具</p>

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
        <button className="btn primary" onClick={run} disabled={busy || (!path && !gitUrl)}>
          {busy ? "分析中…(视项目大小需数秒到数分钟)" : "开始分析"}
        </button>
        {err && <p className="error">{err}</p>}
      </div>
    </div>
  );
}

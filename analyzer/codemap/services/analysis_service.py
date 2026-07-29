"""分析编排:语言检测、Java classpath 收集、增量决策、AI 缓存合并。"""

from __future__ import annotations

import glob
import json
import os
import subprocess
import tempfile
from pathlib import Path

from .. import store
from ..python_analyzer import analyze_python_project
from .state import DATA_DIR, JAVA_JAR, save_current


class AnalysisError(Exception):
    """分析失败(路由层转换为 HTTP 错误)。"""

    def __init__(self, message: str, status: int = 500):
        super().__init__(message)
        self.status = status


def clone_repo(git_url: str) -> Path:
    """浅克隆远程仓库到临时目录(已存在则复用)。"""
    dest = (
        Path(tempfile.gettempdir())
        / "codemap-repos"
        / git_url.rstrip("/").split("/")[-1].removesuffix(".git")
    )
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        r = subprocess.run(
            ["git", "clone", "--depth", "1", git_url, str(dest)],
            capture_output=True,
            text=True,
        )
        if r.returncode != 0:
            raise AnalysisError(f"git clone 失败: {r.stderr[-500:]}", 400)
    return dest


def find_java() -> str:
    if os.environ.get("CODEMAP_JAVA"):
        return os.environ["CODEMAP_JAVA"]
    for pattern in (
        r"C:\Program Files\Eclipse Adoptium\jdk-21*\bin\java.exe",
        r"C:\Program Files\Microsoft\jdk-21*\bin\java.exe",
    ):
        hits = glob.glob(pattern)
        if hits:
            return hits[0]
    return "java"


def detect_language(root: Path) -> str:
    py = java = 0
    skip = {".git", "venv", ".venv", "node_modules", "__pycache__", "target", "build", "dist"}
    for p in root.rglob("*"):
        if any(part in skip for part in p.parts):
            continue
        if p.suffix == ".py":
            py += 1
        elif p.suffix == ".java":
            java += 1
    return "java" if java > py else "python"


def build_java_classpath(root: Path, extra: str = "") -> str:
    """收集 lib/*.jar、libs/*.jar,以及可选的 Maven dependency classpath。"""
    jars: list[str] = []
    for pattern in ("lib/**/*.jar", "libs/**/*.jar", "**/build/libs/*.jar"):
        jars.extend(str(p) for p in root.glob(pattern) if p.is_file())

    if (root / "pom.xml").exists():
        out = DATA_DIR / "mvn-cp.txt"
        try:
            r = subprocess.run(
                [
                    "mvn",
                    "-q",
                    "-f",
                    str(root / "pom.xml"),
                    "dependency:build-classpath",
                    f"-Dmdep.outputFile={out}",
                ],
                capture_output=True,
                text=True,
                timeout=180,
                cwd=str(root),
            )
            if r.returncode == 0 and out.exists():
                cp = out.read_text(encoding="utf-8", errors="replace").strip()
                if cp:
                    jars.extend(p for p in cp.split(os.pathsep) if p)
        except Exception:  # noqa: BLE001 - Maven 不可用时静默降级
            pass

    if extra:
        jars.extend(p for p in extra.replace(";", os.pathsep).split(os.pathsep) if p)
    env_cp = os.environ.get("CODEMAP_JAVA_CLASSPATH", "")
    if env_cp:
        jars.extend(p for p in env_cp.replace(";", os.pathsep).split(os.pathsep) if p)

    seen: set[str] = set()
    uniq: list[str] = []
    for j in jars:
        if j not in seen and Path(j).exists():
            seen.add(j)
            uniq.append(j)
    return os.pathsep.join(uniq)


def run_java_analyzer(root: Path, classpath: str = "", old_json: Path | None = None) -> dict:
    if not JAVA_JAR.exists():
        raise AnalysisError(
            "java-analyzer.jar 未构建,请先在 analyzer/java-analyzer 执行 mvn package", 500
        )
    out = DATA_DIR / "analysis-tmp.json"
    cmd = [find_java(), "-jar", str(JAVA_JAR), str(root), str(out)]
    if classpath:
        cmd.append(classpath)
    if old_json is not None and old_json.exists():
        cmd += ["--incremental", str(old_json)]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=1800)
    if r.returncode != 0:
        raise AnalysisError(f"Java 分析失败: {(r.stderr or r.stdout)[-800:]}", 500)
    return json.loads(out.read_text(encoding="utf-8"))


def run_analysis(
    root: Path,
    incremental: bool = True,
    force: bool = False,
    classpath: str = "",
) -> dict:
    """完整编排:指纹 diff -> 跳过 / 增量 / 全量 -> 合并 AI 缓存 -> 落盘。

    - 指纹未变:直接复用缓存;
    - Java 且有旧结果:把旧 analysis.json 传给分析器做真增量(只重解析变更文件及其依赖方);
    - Python:全量本身是秒级,增量参数对前端透明,始终全量重算;
    - 任一路径都会保留仍有效的 AI 缓存。
    """
    root = root.resolve()
    lang = detect_language(root)
    pid = store.slugify(root.name, str(root))
    old = store.load_project(pid)

    # 增量快路径:指纹未变则直接复用
    if old and incremental and not force:
        stale = store.check_staleness(old)
        if not stale["stale"]:
            save_current(old, pid)
            return {
                "ok": True,
                "language": lang,
                "stats": old["project"]["stats"],
                "project_id": pid,
                "skipped": True,
                "reason": "文件未变更,复用缓存",
            }

    incremental_used = False
    if lang == "java":
        cp = build_java_classpath(root, classpath)
        old_json = store.project_path(pid) if (old and incremental and not force) else None
        data = run_java_analyzer(root, cp, old_json=old_json)
        incremental_used = old_json is not None
        data["file_hashes"] = store.compute_file_hashes(root, "java")
        if cp:
            data["project"]["classpath_jars"] = len(cp.split(os.pathsep))
    else:
        data = analyze_python_project(root).to_dict()

    data = store.merge_ai_cache(old, data)
    pid = save_current(data, pid)
    return {
        "ok": True,
        "language": lang,
        "stats": data["project"]["stats"],
        "project_id": pid,
        "skipped": False,
        "incremental": incremental_used,
    }

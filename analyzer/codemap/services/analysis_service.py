"""分析编排:语言检测、Java classpath 收集、增量决策、AI 缓存合并。"""

from __future__ import annotations

import glob
import json
import os
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path

from .. import store
from ..model import SCHEMA_VERSION
from ..python_analyzer import analyze_python_project
from . import java_shard
from .state import BASE_DIR, DATA_DIR, JAVA_JAR, save_current

# 进度回调:(消息, 百分比或 None)
ProgressFn = Callable[[str, float | None], None]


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


_TS_EXTS = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"}


def detect_language(root: Path) -> str:
    py = java = ts = 0
    skip = {".git", "venv", ".venv", "node_modules", "__pycache__", "target", "build", "dist"}
    for p in root.rglob("*"):
        if any(part in skip for part in p.parts):
            continue
        if p.suffix == ".py":
            py += 1
        elif p.suffix == ".java":
            java += 1
        elif p.suffix in _TS_EXTS and not p.name.endswith((".d.ts", ".min.js")):
            ts += 1
    best = max(py, java, ts)
    if best == 0 or best == py:
        return "python"
    return "java" if best == java else "typescript"


def build_java_classpath(root: Path, extra: str = "") -> str:
    """收集 lib/*.jar、libs/*.jar,以及可选的 Maven dependency classpath。"""
    jars: list[str] = []
    for pattern in ("lib/**/*.jar", "libs/**/*.jar", "**/build/libs/*.jar"):
        jars.extend(str(p) for p in root.glob(pattern) if p.is_file())

    if (root / "pom.xml").exists():
        # 按项目缓存 mvn classpath:pom 未变则复用,避免大仓库每次分析都跑 Maven
        key = store.slugify(root.name, str(root))
        out = DATA_DIR / f"mvn-cp-{key}.txt"
        meta = DATA_DIR / f"mvn-cp-{key}.meta"
        pom_stamp = str(max((p.stat().st_mtime_ns for p in root.glob("**/pom.xml")), default=0))
        cached = (
            out.exists() and meta.exists() and meta.read_text(encoding="utf-8").strip() == pom_stamp
        )
        if not cached:
            try:
                # -am 让 reactor 多模块项目一次性聚合各模块依赖
                r = subprocess.run(
                    [
                        "mvn",
                        "-q",
                        "-am",
                        "-f",
                        str(root / "pom.xml"),
                        "dependency:build-classpath",
                        f"-Dmdep.outputFile={out}",
                        # reactor 多模块:各模块 classpath 追加写入同一文件
                        "-Dmdep.appendOutput=true",
                    ],
                    capture_output=True,
                    text=True,
                    timeout=900,
                    cwd=str(root),
                )
                if r.returncode == 0 and out.exists():
                    meta.write_text(pom_stamp, encoding="utf-8")
                else:
                    out.unlink(missing_ok=True)
            except Exception:  # noqa: BLE001 - Maven 不可用时静默降级
                pass
        if out.exists():
            for line in out.read_text(encoding="utf-8", errors="replace").splitlines():
                jars.extend(p for p in line.strip().split(os.pathsep) if p)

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


TS_ANALYZER = BASE_DIR / "ts-analyzer"


def _run_streaming(cmd: list[str], label: str, on_progress: ProgressFn | None) -> None:
    """执行外部分析器并转发其 `PROGRESS <pct|-> <消息>` 行到进度回调。"""
    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    tail: list[str] = []
    assert proc.stdout is not None
    for line in proc.stdout:
        line = line.rstrip()
        if not line:
            continue
        tail.append(line)
        if len(tail) > 30:
            tail.pop(0)
        if on_progress and line.startswith("PROGRESS "):
            parts = line.split(" ", 2)
            pct = None
            if len(parts) >= 2 and parts[1] != "-":
                try:
                    pct = float(parts[1])
                except ValueError:
                    pct = None
            on_progress(parts[2] if len(parts) >= 3 else line, pct)
    proc.wait(timeout=1800)
    if proc.returncode != 0:
        raise AnalysisError(f"{label} 分析失败: {' | '.join(tail[-8:])[-800:]}", 500)


def run_ts_analyzer(root: Path, on_progress: ProgressFn | None = None) -> dict:
    """调用 Node 版 TS/JS 分析器(需要 Node.js 18+,依赖已随仓库 npm install)。"""
    entry = TS_ANALYZER / "index.mjs"
    if not (TS_ANALYZER / "node_modules" / "typescript").exists():
        raise AnalysisError(
            "ts-analyzer 依赖未安装,请先在 analyzer/ts-analyzer 执行 npm install", 500
        )
    out = DATA_DIR / "analysis-tmp.json"
    _run_streaming(["node", str(entry), str(root), str(out)], "TS", on_progress)
    return json.loads(out.read_text(encoding="utf-8"))


def run_java_analyzer(
    root: Path,
    classpath: str = "",
    old_json: Path | None = None,
    on_progress: ProgressFn | None = None,
) -> dict:
    if not JAVA_JAR.exists():
        raise AnalysisError(
            "java-analyzer.jar 未构建,请先在 analyzer/java-analyzer 执行 mvn package", 500
        )
    out = DATA_DIR / "analysis-tmp.json"
    cmd = [
        find_java(),
        "-Dfile.encoding=UTF-8",
        "-Dstdout.encoding=UTF-8",
        "-Dstderr.encoding=UTF-8",
        "-jar",
        str(JAVA_JAR),
        str(root),
        str(out),
    ]
    if classpath:
        cmd.append(classpath)
    if old_json is not None and old_json.exists():
        cmd += ["--incremental", str(old_json)]
    _run_streaming(cmd, "Java", on_progress)
    return json.loads(out.read_text(encoding="utf-8"))


def run_analysis(
    root: Path,
    incremental: bool = True,
    force: bool = False,
    classpath: str = "",
    deep: bool = False,
    on_progress: ProgressFn | None = None,
) -> dict:
    """完整编排:指纹 diff -> 跳过 / 增量 / 全量 -> 合并 AI 缓存 -> 落盘。

    - 指纹未变:直接复用缓存;
    - Java 且有旧结果:把旧 analysis.json 传给分析器做真增量(只重解析变更文件及其依赖方);
    - Python:全量本身是秒级,增量参数对前端透明,始终全量重算;
    - 任一路径都会保留仍有效的 AI 缓存。
    """
    root = root.resolve()
    if on_progress:
        on_progress("检测项目语言…", None)
    lang = detect_language(root)
    pid = store.slugify(root.name, str(root))
    old = store.load_project(pid)
    # 旧 schema 缓存不可复用/不可增量,自动全量重建
    schema_ok = bool(old and old.get("schema_version") == SCHEMA_VERSION)

    # 增量快路径:指纹未变则直接复用
    if old and schema_ok and incremental and not force:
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
        if on_progress:
            on_progress("收集 Java classpath…", None)
        cp = build_java_classpath(root, classpath)
        java_file_count = sum(1 for _ in store.compute_file_hashes(root, "java"))
        if java_file_count >= java_shard.SHARD_THRESHOLD:
            # 大项目:分片并行 + 分片输出即检查点;文件未变的分片自动复用(模块级增量)
            data = java_shard.run_sharded_java_analysis(
                root,
                find_java(),
                JAVA_JAR,
                cp,
                DATA_DIR / "shards" / pid,
                on_progress=on_progress,
                force=force,
            )
            incremental_used = not force
        else:
            can_inc = old is not None and schema_ok and incremental and not force
            old_json = store.project_path(pid) if can_inc else None
            data = run_java_analyzer(root, cp, old_json=old_json, on_progress=on_progress)
            incremental_used = old_json is not None
            data["file_hashes"] = store.compute_file_hashes(root, "java")
        if cp:
            data["project"]["classpath_jars"] = len(cp.split(os.pathsep))
    elif lang == "typescript":
        data = run_ts_analyzer(root, on_progress=on_progress)
        data["file_hashes"] = store.compute_file_hashes(root, "typescript")
    else:
        data = analyze_python_project(root, deep=deep, on_progress=on_progress).to_dict()

    if on_progress:
        on_progress("合并 AI 缓存并落盘…", 95.0)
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

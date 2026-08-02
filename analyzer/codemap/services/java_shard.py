"""大型 Java 项目的分片并行分析编排。

把项目文件清单切成若干分片,每个分片一个独立 JVM 进程(java-analyzer --only-file),
天然并行且互不影响;分片输出落盘即检查点,中断后重跑只补缺失分片;
文件未变更的分片直接复用(模块级增量)。最后把分片结果合并为一份 analysis。

跨分片调用边由 java 端降级为"方法 -> 目标类"的类级边(目标类 id 按标准
Maven 布局从路径推出,与目标分片生成的顶层类节点 id 一致),合并后自然接上。
"""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

from .. import store

ProgressFn = Callable[[str, float | None], None]

# 超过该文件数走分片并行(小项目保持原单进程路径,行为完全不变)
SHARD_THRESHOLD = int(os.environ.get("CODEMAP_JAVA_SHARD_THRESHOLD", "1200"))
# 每分片最大文件数
SHARD_FILE_LIMIT = int(os.environ.get("CODEMAP_JAVA_SHARD_SIZE", "500"))
# 并行 JVM 数
MAX_PARALLEL = int(os.environ.get("CODEMAP_JAVA_PARALLEL", str(min(4, os.cpu_count() or 2))))
# 每个分片 JVM 的堆上限
SHARD_XMX = os.environ.get("CODEMAP_JAVA_SHARD_XMX", "3g")


def split_shards(files: list[str], limit: int = SHARD_FILE_LIMIT) -> list[list[str]]:
    """按排序后的路径贪心分组,同目录文件尽量不跨组。"""
    shards: list[list[str]] = []
    cur: list[str] = []
    cur_dir = None
    for f in sorted(files):
        d = f.rsplit("/", 1)[0] if "/" in f else ""
        if cur and len(cur) >= limit and d != cur_dir:
            shards.append(cur)
            cur = []
        cur.append(f)
        cur_dir = d
    if cur:
        shards.append(cur)
    return shards


def _shard_key(files: list[str]) -> str:
    return hashlib.sha1("\n".join(files).encode("utf-8")).hexdigest()[:12]


def _shard_reusable(shard_out: Path, files: list[str], disk_hashes: dict[str, str]) -> bool:
    """分片输出存在且其记录的文件指纹与磁盘一致 -> 可复用(检查点/增量)。"""
    if not shard_out.exists():
        return False
    try:
        data = json.loads(shard_out.read_text(encoding="utf-8"))
    except Exception:
        return False
    hashes = data.get("file_hashes") or {}
    return all(hashes.get(f) == disk_hashes.get(f) for f in files)


def run_sharded_java_analysis(
    root: Path,
    java_exe: str,
    jar: Path,
    classpath: str,
    work_dir: Path,
    on_progress: ProgressFn | None = None,
    force: bool = False,
) -> dict:
    """分片并行执行 java-analyzer 并合并结果。work_dir 存放分片清单与输出(检查点)。"""
    disk_hashes = store.compute_file_hashes(root, "java")
    files = sorted(disk_hashes.keys())
    shards = split_shards(files)
    work_dir.mkdir(parents=True, exist_ok=True)

    if force:
        for old in work_dir.glob("shard-*.json"):
            old.unlink(missing_ok=True)

    total = len(shards)
    done_lock = threading.Lock()
    done = [0]
    reused = [0]

    def report(msg: str) -> None:
        if on_progress:
            pct = 5.0 + 85.0 * done[0] / max(total, 1)
            on_progress(msg, pct)

    def run_one(idx: int, shard: list[str]) -> Path:
        key = _shard_key(shard)
        out = work_dir / f"shard-{idx:03d}-{key}.json"
        if _shard_reusable(out, shard, disk_hashes):
            with done_lock:
                done[0] += 1
                reused[0] += 1
                report(f"分片 {done[0]}/{total} 复用缓存")
            return out
        listfile = work_dir / f"shard-{idx:03d}-{key}.list"
        listfile.write_text("\n".join(shard), encoding="utf-8")
        cmd = [
            java_exe,
            f"-Xmx{SHARD_XMX}",
            "-Dfile.encoding=UTF-8",
            "-Dstdout.encoding=UTF-8",
            "-Dstderr.encoding=UTF-8",
            "-jar",
            str(jar),
            str(root),
            str(out),
        ]
        if classpath:
            cmd.append(classpath)
        cmd += ["--only-file", str(listfile)]
        r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
        if r.returncode != 0 or not out.exists():
            tail = (r.stdout or "")[-400:] + (r.stderr or "")[-400:]
            raise RuntimeError(f"分片 {idx} 分析失败: {tail}")
        with done_lock:
            done[0] += 1
            report(f"分片 {done[0]}/{total} 完成({len(shard)} 文件)")
        return out

    if on_progress:
        on_progress(
            f"大型项目分片并行分析:{len(files)} 文件 / {total} 分片 / 并行 {MAX_PARALLEL}", 2.0
        )

    outputs: list[Path | None] = [None] * total
    with ThreadPoolExecutor(max_workers=MAX_PARALLEL) as pool:
        futs = {pool.submit(run_one, i, s): i for i, s in enumerate(shards)}
        for fut in as_completed(futs):
            outputs[futs[fut]] = fut.result()  # 失败直接抛出,已完成分片保留为检查点

    if on_progress:
        on_progress("合并分片结果…", 92.0)
    results = [json.loads(p.read_text(encoding="utf-8")) for p in outputs if p is not None]
    merged = merge_shard_results(results)
    merged["file_hashes"] = disk_hashes
    if reused[0] and on_progress:
        on_progress(f"合并完成(复用 {reused[0]}/{total} 分片)", 94.0)
    return merged


# ---------- 合并 ----------


def _merge_tree(base: dict, other: dict) -> None:
    index = {c["id"]: c for c in base["children"]}
    for c in other["children"]:
        exist = index.get(c["id"])
        if exist is not None and c.get("kind") == "package":
            _merge_tree(exist, c)
        elif exist is None:
            base["children"].append(c)
            index[c["id"]] = c


def _sort_tree(node: dict) -> None:
    kids = node.get("children") or []
    kids.sort(key=lambda c: (c.get("kind") != "package", c.get("name", "")))
    for c in kids:
        if c.get("kind") == "package":
            _sort_tree(c)


def _collect_ids(node: dict, out: set[str]) -> int:
    out.add(node["id"])
    n = 1
    for c in node.get("children") or []:
        n += _collect_ids(c, out)
    return n


def merge_shard_results(results: list[dict]) -> dict:
    """合并各分片的 tree/edges/position_index/entrypoints/method_sig_map。"""
    if not results:
        raise RuntimeError("没有可合并的分片结果")
    merged = results[0]
    tree = merged["tree"]
    edges: dict[tuple[str, str, str], dict] = {
        (e["source"], e["target"], e["type"]): e for e in merged.get("edges", [])
    }
    budget_skipped = merged["project"]["stats"].get("budget_skipped_files", 0)

    for data in results[1:]:
        _merge_tree(tree, data["tree"])
        for e in data.get("edges", []):
            key = (e["source"], e["target"], e["type"])
            ex = edges.get(key)
            if ex is None:
                edges[key] = e
            else:
                ex["weight"] = ex.get("weight", 1) + e.get("weight", 1)
                for fld in ("lines", "ref_lines", "symbols"):
                    if e.get(fld):
                        vals = list(dict.fromkeys((ex.get(fld) or []) + e[fld]))
                        ex[fld] = sorted(vals) if fld != "symbols" else vals[:30]
        merged["position_index"].update(data.get("position_index") or {})
        merged["method_sig_map"].update(data.get("method_sig_map") or {})
        merged["entrypoints"].extend(data.get("entrypoints") or [])
        budget_skipped += data["project"]["stats"].get("budget_skipped_files", 0)

    _sort_tree(tree)
    all_ids: set[str] = set()
    node_count = _collect_ids(tree, all_ids)
    # 清理两端节点不存在的悬空边(极少数非标准布局的跨分片降级边)
    merged["edges"] = [e for (s, t, _), e in edges.items() if s in all_ids and t in all_ids]
    merged["entrypoints"].sort(
        key=lambda e: (e.get("kind", ""), e.get("path", ""), e.get("node", ""))
    )

    stats = merged["project"]["stats"]
    stats["files"] = len(merged.get("position_index") or {})
    stats["nodes"] = node_count - 1  # java 端 nodeCount 不含 root,保持口径一致
    stats["edges"] = len(merged["edges"])
    if budget_skipped:
        stats["budget_skipped_files"] = budget_skipped
    else:
        stats.pop("budget_skipped_files", None)
    return merged

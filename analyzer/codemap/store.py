"""多项目分析结果缓存。

目录布局:
  data/
    current.json              # {"id": "requests"}
    projects/
      <slug>/analysis.json
    index.json                # [{id,name,root,language,analyzed_at,stats}]
"""

from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .runtime import app_dir

BASE_DIR = app_dir()
DATA_DIR = BASE_DIR / "data"
PROJECTS_DIR = DATA_DIR / "projects"
INDEX_FILE = DATA_DIR / "index.json"
CURRENT_FILE = DATA_DIR / "current.json"
LEGACY_FILE = DATA_DIR / "analysis.json"

SKIP_DIRS = {
    ".git",
    ".hg",
    ".svn",
    ".idea",
    ".vscode",
    "__pycache__",
    "venv",
    ".venv",
    "env",
    "node_modules",
    "build",
    "dist",
    "target",
    "out",
    ".tox",
    ".mypy_cache",
    ".pytest_cache",
}


def _ensure() -> None:
    PROJECTS_DIR.mkdir(parents=True, exist_ok=True)


def slugify(name: str, root: str) -> str:
    base = re.sub(r"[^a-zA-Z0-9._-]+", "-", name).strip("-").lower() or "project"
    digest = hashlib.sha1(root.encode("utf-8")).hexdigest()[:8]
    return f"{base}-{digest}"


LANG_EXTS: dict[str, set[str]] = {
    "python": {".py"},
    "java": {".java"},
    "typescript": {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"},
}


def compute_file_hashes(root: Path, language: str) -> dict[str, str]:
    """相对路径 -> mtime_ns:size。用于过期检测与增量判断。"""
    exts = LANG_EXTS.get(language, {".py"})
    out: dict[str, str] = {}
    root = root.resolve()

    def walk(d: Path) -> None:
        try:
            entries = list(d.iterdir())
        except OSError:
            return
        for p in entries:
            name = p.name
            if p.is_dir():
                if name not in SKIP_DIRS and not name.startswith("."):
                    walk(p)
            elif p.suffix in exts:
                try:
                    st = p.stat()
                    rel = p.relative_to(root).as_posix()
                    out[rel] = f"{st.st_mtime_ns}:{st.st_size}"
                except OSError:
                    continue

    walk(root)
    return out


def load_index() -> list[dict[str, Any]]:
    _ensure()
    if not INDEX_FILE.exists():
        return []
    return json.loads(INDEX_FILE.read_text(encoding="utf-8"))


def _save_index(items: list[dict[str, Any]]) -> None:
    _ensure()
    INDEX_FILE.write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


def get_current_id() -> str | None:
    if CURRENT_FILE.exists():
        return json.loads(CURRENT_FILE.read_text(encoding="utf-8")).get("id")
    return None


def set_current_id(project_id: str) -> None:
    _ensure()
    CURRENT_FILE.write_text(json.dumps({"id": project_id}), encoding="utf-8")


def project_path(project_id: str) -> Path:
    return PROJECTS_DIR / project_id / "analysis.json"


def load_project(project_id: str) -> dict | None:
    p = project_path(project_id)
    if not p.exists():
        return None
    return json.loads(p.read_text(encoding="utf-8"))


def save_project(data: dict, project_id: str | None = None) -> str:
    """保存分析结果并更新索引;返回 project_id。"""
    _ensure()
    proj = data["project"]
    root = str(Path(proj["root"]).resolve())
    pid = project_id or slugify(proj["name"], root)
    dest = project_path(pid)
    dest.parent.mkdir(parents=True, exist_ok=True)

    # 写入指纹
    lang = proj.get("language", "python")
    data.setdefault("file_hashes", compute_file_hashes(Path(root), lang))
    data["project"]["id"] = pid

    dest.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    # 兼容旧路径
    LEGACY_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")

    meta = {
        "id": pid,
        "name": proj["name"],
        "root": root,
        "language": lang,
        "analyzed_at": proj.get("analyzed_at"),
        "stats": proj.get("stats", {}),
    }
    items = [i for i in load_index() if i["id"] != pid]
    items.insert(0, meta)
    _save_index(items)
    set_current_id(pid)
    return pid


def delete_project(project_id: str) -> None:
    p = project_path(project_id)
    if p.parent.exists():
        for f in p.parent.iterdir():
            f.unlink(missing_ok=True)
        p.parent.rmdir()
    items = [i for i in load_index() if i["id"] != project_id]
    _save_index(items)
    if get_current_id() == project_id:
        if items:
            set_current_id(items[0]["id"])
            # 同步 legacy
            data = load_project(items[0]["id"])
            if data:
                LEGACY_FILE.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        else:
            CURRENT_FILE.unlink(missing_ok=True)
            LEGACY_FILE.unlink(missing_ok=True)


def migrate_legacy() -> None:
    """把旧的 data/analysis.json 迁入多项目库。"""
    _ensure()
    if get_current_id() or not LEGACY_FILE.exists():
        return
    try:
        data = json.loads(LEGACY_FILE.read_text(encoding="utf-8"))
        save_project(data)
    except Exception:
        pass


def check_staleness(data: dict) -> dict[str, Any]:
    """对比磁盘指纹,返回是否过期及变更文件列表。"""
    root = Path(data["project"]["root"])
    if not root.is_dir():
        return {
            "stale": True,
            "reason": "项目目录不存在",
            "changed": [],
            "removed": [],
            "added": [],
        }
    lang = data["project"].get("language", "python")
    old = data.get("file_hashes") or {}
    new = compute_file_hashes(root, lang)
    old_keys, new_keys = set(old), set(new)
    changed = sorted(k for k in old_keys & new_keys if old[k] != new[k])
    removed = sorted(old_keys - new_keys)
    added = sorted(new_keys - old_keys)
    stale = bool(changed or removed or added)
    return {
        "stale": stale,
        "changed": changed[:50],
        "removed": removed[:50],
        "added": added[:50],
        "changed_count": len(changed),
        "removed_count": len(removed),
        "added_count": len(added),
    }


def merge_ai_cache(old: dict | None, new: dict) -> dict:
    """全量重分析后尽量保留仍有效的 AI 缓存。"""
    if not old:
        return new
    old_ai = old.get("ai") or {}
    new_ai = new.setdefault("ai", {"overview_md": None, "entries": [], "annotations": {}})
    # 总览:同根目录且未强制刷新时可保留(由调用方决定是否传入)
    if old_ai.get("overview_md") and not new_ai.get("overview_md"):
        new_ai["overview_md"] = old_ai["overview_md"]
        new_ai["entries"] = old_ai.get("entries") or []
    # 注解:只保留节点仍存在的
    valid: set[str] = set()
    for path, entries in new.get("position_index", {}).items():
        valid.add(path)
        valid.update(e["node"] for e in entries)
    kept = {}
    for k, v in (old_ai.get("annotations") or {}).items():
        if k.startswith("node:"):
            if k[5:] in valid:
                kept[k] = v
        else:
            # range:path:start-end — 文件仍在就保留
            parts = k.split(":", 2)
            if len(parts) >= 2 and parts[1] in valid:
                kept[k] = v
    new_ai["annotations"] = {**kept, **(new_ai.get("annotations") or {})}
    # 模块概念标注:节点(含包/文件)仍存在的全部保留
    if old_ai.get("module_notes"):
        tree_ids: set[str] = set()

        def collect(n: dict) -> None:
            tree_ids.add(n["id"])
            for c in n.get("children", []):
                collect(c)

        collect(new["tree"])
        new_ai["module_notes"] = {k: v for k, v in old_ai["module_notes"].items() if k in tree_ids}
    return new


def now_iso() -> str:
    return datetime.now(UTC).astimezone().isoformat(timespec="seconds")

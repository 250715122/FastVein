"""命令行入口:python -m codemap.cli <仓库路径> [-o analysis.json]"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .python_analyzer import analyze_python_project


def main() -> None:
    parser = argparse.ArgumentParser(description="静态分析 Python 项目,输出 analysis.json")
    parser.add_argument("path", help="仓库根目录")
    parser.add_argument("-o", "--output", default="analysis.json", help="输出文件路径")
    args = parser.parse_args()

    root = Path(args.path)
    if not root.is_dir():
        print(f"目录不存在: {root}", file=sys.stderr)
        sys.exit(1)

    analysis = analyze_python_project(root)
    out = Path(args.output)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(analysis.to_dict(), ensure_ascii=False, indent=1), encoding="utf-8")
    s = analysis.stats
    print(f"完成: {s['files']} 个文件, {s['nodes']} 个节点, {s['edges']} 条边 -> {out}")


if __name__ == "__main__":
    main()

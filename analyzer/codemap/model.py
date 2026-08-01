"""analysis.json 的数据模型。

设计要点(见 设计方案.md 第 3 节):
- 结构树为递归树,深度由代码真实包含关系决定;
- 边只挂在叶子级(module/class/function),视图层向上聚合;
- 节点 id = 相对路径::限定名,重分析后保持稳定。
"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

# v2: 新增顶层 entrypoints(静态识别的框架入口)与 Java 侧 method_sig_map(增量解析用)
# v3: call 边新增 lines(调用点在源文件中的行号,去重升序,上限 20 个)
# v4: 节点新增 role("data"=核心数据对象)与 fields(字段清单);边新增 via(框架隐形边标注)
# v5: import 边新增 symbols(具体导入的符号名清单)与 lines(导入语句行号)
SCHEMA_VERSION = 5

# 数据对象最多记录的字段数
MAX_NODE_FIELDS = 40

# 每条边最多记录的调用点行号数(防止热点边撑大产物)
MAX_EDGE_LINES = 20

# 每条 import 边最多记录的符号数
MAX_EDGE_SYMBOLS = 30


@dataclass
class Node:
    id: str
    kind: str  # project | package | module | class | function
    name: str
    path: str = ""  # 相对仓库根的文件/目录路径
    start_line: int | None = None
    end_line: int | None = None
    signature: str | None = None
    docstring: str | None = None
    # v4: role="data" 表示核心数据对象(dataclass/pydantic/ORM 模型等)
    role: str | None = None
    # v4: 数据对象的字段清单 [{name, type?}],上限 MAX_NODE_FIELDS
    fields: list[dict[str, str]] = field(default_factory=list)
    children: list[Node] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        d: dict[str, Any] = {"id": self.id, "kind": self.kind, "name": self.name}
        if self.path:
            d["path"] = self.path
        if self.start_line is not None:
            d["start_line"] = self.start_line
        if self.end_line is not None:
            d["end_line"] = self.end_line
        if self.signature:
            d["signature"] = self.signature
        if self.docstring:
            d["docstring"] = self.docstring
        if self.role:
            d["role"] = self.role
        if self.fields:
            d["fields"] = self.fields[:MAX_NODE_FIELDS]
        d["children"] = [c.to_dict() for c in self.children]
        return d


@dataclass
class Edge:
    source: str
    target: str
    type: str  # call | import | inherit
    weight: int = 1
    confidence: str = "certain"  # certain | heuristic
    # 调用点行号(source 所在文件内,去重升序,上限 MAX_EDGE_LINES)
    lines: list[int] = field(default_factory=list)
    # v4: 框架隐形边标注:di | task | event | mq(普通边为 None)
    via: str | None = None
    # v5: import 边具体导入的符号名(去重保序,上限 MAX_EDGE_SYMBOLS)
    symbols: list[str] = field(default_factory=list)
    # import 边:导入符号在 source 模块内的使用点行号(不含 import 语句行)。
    # 支撑"仅导入未检出调用"的人工追查(工厂映射/类型注解/返回类引用等)
    ref_lines: list[int] = field(default_factory=list)

    def key(self) -> tuple[str, str, str]:
        return (self.source, self.target, self.type)

    def add_line(self, line: int | None) -> None:
        if line is not None and line not in self.lines and len(self.lines) < MAX_EDGE_LINES:
            self.lines.append(line)

    def add_ref_line(self, line: int | None) -> None:
        if (
            line is not None
            and line not in self.ref_lines
            and len(self.ref_lines) < MAX_EDGE_LINES
        ):
            self.ref_lines.append(line)

    def add_symbol(self, symbol: str | None) -> None:
        if symbol and symbol not in self.symbols and len(self.symbols) < MAX_EDGE_SYMBOLS:
            self.symbols.append(symbol)

    def to_dict(self) -> dict[str, Any]:
        d = {
            "source": self.source,
            "target": self.target,
            "type": self.type,
            "weight": self.weight,
        }
        if self.confidence and self.confidence != "certain":
            d["confidence"] = self.confidence
        if self.lines:
            d["lines"] = sorted(self.lines)
        if self.via:
            d["via"] = self.via
        if self.symbols:
            d["symbols"] = self.symbols
        if self.ref_lines:
            d["ref_lines"] = sorted(self.ref_lines)
        return d


@dataclass
class Analysis:
    project_name: str
    project_root: str  # 绝对路径(IDE 跳转用)
    language: str
    analyzed_at: str
    tree: Node = None  # type: ignore[assignment]
    edges: list[Edge] = field(default_factory=list)
    # 文件相对路径 -> [{start, end, node}],按 start 升序,用于 码->图 反向联动
    position_index: dict[str, list[dict[str, Any]]] = field(default_factory=dict)
    stats: dict[str, int] = field(default_factory=dict)
    file_hashes: dict[str, str] = field(default_factory=dict)
    # 静态识别的框架入口:[{kind: http|main, method, path, node}]
    entrypoints: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "project": {
                "name": self.project_name,
                "root": self.project_root,
                "language": self.language,
                "analyzed_at": self.analyzed_at,
                "stats": self.stats,
            },
            "tree": self.tree.to_dict() if self.tree else None,
            "edges": [e.to_dict() for e in self.edges],
            "position_index": self.position_index,
            "file_hashes": self.file_hashes,
            "entrypoints": self.entrypoints,
            "ai": {"overview_md": None, "entries": [], "annotations": {}},
        }

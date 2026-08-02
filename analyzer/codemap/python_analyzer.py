"""Python 静态分析器:纯 ast,零 LLM。

产出(见 设计方案.md 第 4.1 节):
- 结构树:目录(package) -> 文件(module) -> 类 -> 函数/方法(含嵌套);
- import 边(仅项目内部)、inherit 边、call 边(符号表启发式,宁缺毋滥);
- 位置索引(码->图 反向联动)。
"""

from __future__ import annotations

import ast
import builtins
from datetime import UTC, datetime
from pathlib import Path

from .model import Analysis, Edge, Node
from .store import compute_file_hashes

_BUILTIN_NAMES = frozenset(dir(builtins))

# jedi 推断的调用点数量上限(超大项目防止分析时间爆炸)
_JEDI_BUDGET = 4000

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
    ".env",
    "node_modules",
    "build",
    "dist",
    ".tox",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    "site-packages",
    "eggs",
    ".eggs",
}


def _rel(path: Path, root: Path) -> str:
    return path.relative_to(root).as_posix()


_HTTP_METHODS = {"get", "post", "put", "delete", "patch", "head", "options"}

# 数据对象识别(schema v4):强信号 = 装饰器/知名数据基类;弱信号 = Base 类基类且有字段
_DATA_DECORATORS = {"dataclass", "define"}
_DATA_BASES_STRONG = {"BaseModel", "Model", "TypedDict", "NamedTuple", "Struct", "SQLModel"}
_DATA_BASES_WEAK = {"Base", "DeclarativeBase"}
_ORM_FIELD_FUNCS = {"Column", "relationship", "ForeignKey", "Field", "fields"}


def _detect_data_object(stmt: ast.ClassDef) -> tuple[bool, list[dict[str, str]]]:
    """判断类是否为核心数据对象(dataclass/pydantic/ORM 等),并提取字段清单。"""
    deco_names: set[str] = set()
    for d in stmt.decorator_list:
        t = d.func if isinstance(d, ast.Call) else d
        if isinstance(t, ast.Name):
            deco_names.add(t.id)
        elif isinstance(t, ast.Attribute):
            deco_names.add(t.attr)
    base_names: set[str] = set()
    for b in stmt.bases:
        t = b.value if isinstance(b, ast.Subscript) else b
        if isinstance(t, ast.Name):
            base_names.add(t.id)
        elif isinstance(t, ast.Attribute):
            base_names.add(t.attr)

    fields: list[dict[str, str]] = []
    for s in stmt.body:
        if isinstance(s, ast.AnnAssign) and isinstance(s.target, ast.Name):
            if s.target.id.startswith("_"):
                continue
            try:
                ftype = ast.unparse(s.annotation)
            except Exception:
                ftype = ""
            fields.append({"name": s.target.id, "type": ftype})
        elif (
            isinstance(s, ast.Assign)
            and len(s.targets) == 1
            and isinstance(s.targets[0], ast.Name)
            and not s.targets[0].id.startswith("_")
            and isinstance(s.value, ast.Call)
        ):
            fn = s.value.func
            fname = fn.attr if isinstance(fn, ast.Attribute) else getattr(fn, "id", "")
            # Django models.CharField(...) / SQLAlchemy Column(...) / tortoise fields.IntField(...)
            if fname.endswith("Field") or fname in _ORM_FIELD_FUNCS:
                fields.append({"name": s.targets[0].id, "type": fname})

    strong = bool(deco_names & _DATA_DECORATORS or base_names & _DATA_BASES_STRONG)
    weak = bool(base_names & _DATA_BASES_WEAK) and len(fields) >= 1
    return strong or weak, fields


def _route_decorator(dec: ast.expr) -> tuple[str, str] | None:
    """识别 Flask/FastAPI 风格的路由装饰器,返回 (HTTP方法, 路径) 或 None。

    支持 @app.get("/x")、@router.post("/x")、@bp.route("/x", methods=[...]) 等;
    纯语法匹配,要求首个位置参数是以 / 开头的字符串字面量,宁缺毋滥。
    """
    if not isinstance(dec, ast.Call):
        return None
    func = dec.func
    if isinstance(func, ast.Attribute):
        attr = func.attr
    elif isinstance(func, ast.Name):
        attr = func.id
    else:
        return None

    if attr in _HTTP_METHODS:
        method = attr.upper()
    elif attr in ("route", "api_route", "websocket"):
        method = "ANY" if attr != "websocket" else "WS"
    else:
        return None

    if not (
        dec.args
        and isinstance(dec.args[0], ast.Constant)
        and isinstance(dec.args[0].value, str)
        and dec.args[0].value.startswith("/")
    ):
        return None
    path = dec.args[0].value

    for kw in dec.keywords or []:
        if kw.arg == "methods" and isinstance(kw.value, (ast.List, ast.Tuple)):
            ms = [
                e.value
                for e in kw.value.elts
                if isinstance(e, ast.Constant) and isinstance(e.value, str)
            ]
            if ms:
                method = "/".join(m.upper() for m in ms)
    return method, path


def _has_main_guard(tree: ast.Module) -> bool:
    """模块顶层是否存在 if __name__ == "__main__" 守卫。"""
    for stmt in tree.body:
        if not isinstance(stmt, ast.If):
            continue
        t = stmt.test
        if (
            isinstance(t, ast.Compare)
            and isinstance(t.left, ast.Name)
            and t.left.id == "__name__"
            and len(t.comparators) == 1
            and isinstance(t.comparators[0], ast.Constant)
            and t.comparators[0].value == "__main__"
        ):
            return True
    return False


# 顶层裸执行时视为脚本入口的调用形态(避免把日志配置等任意顶层调用误判为入口)
_BARE_RUN_CALLEES = frozenset({"main"})
_BARE_RUN_ATTRS = frozenset({"run"})  # asyncio.run / app.run / uvicorn.run 等 xx.run(...)


def _has_bare_toplevel_run(tree: ast.Module) -> bool:
    """模块顶层是否直接裸调 asyncio.run(...) / main() 等(无 __main__ 守卫的脚本写法)。"""
    for stmt in tree.body:
        if not (isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Call)):
            continue
        fn = stmt.value.func
        if isinstance(fn, ast.Name) and fn.id in _BARE_RUN_CALLEES:
            return True
        if isinstance(fn, ast.Attribute) and fn.attr in _BARE_RUN_ATTRS:
            return True
    return False


def _discover_py_files(root: Path) -> list[Path]:
    result: list[Path] = []

    def walk(d: Path) -> None:
        try:
            entries = sorted(d.iterdir(), key=lambda p: p.name.lower())
        except OSError:
            return
        for p in entries:
            if p.is_dir():
                if p.name not in SKIP_DIRS and not p.name.startswith("."):
                    walk(p)
            elif p.suffix == ".py":
                result.append(p)

    walk(root)
    return result


def _repo_dotted(file: Path, root: Path) -> str:
    """相对仓库根的完整点分路径(如 src.admin.admin)。"""
    rel_parts = list(file.relative_to(root).parts)
    stem = rel_parts[-1][:-3]
    if stem == "__init__":
        return ".".join(rel_parts[:-1]) if len(rel_parts) > 1 else stem
    return ".".join(rel_parts[:-1] + [stem])


def _import_name(file: Path, root: Path) -> str:
    """推断模块的 import 名(处理 src-layout):沿 __init__.py 链向上找包根。"""
    parts: list[str] = []
    d = file.parent
    while d != root and (d / "__init__.py").exists():
        parts.insert(0, d.name)
        d = d.parent
    if not parts:
        # 无包结构:退化为相对仓库根的点分路径
        return _repo_dotted(file, root)
    stem = file.stem
    if stem == "__init__":
        return ".".join(parts)
    return ".".join(parts + [stem])


class _ModuleInfo:
    def __init__(self, file: Path, root: Path):
        self.file = file
        self.rel = _rel(file, root)
        self.dotted = _import_name(file, root)
        self.tree: ast.Module | None = None
        self.node: Node | None = None
        # 顶层符号名 -> 节点 id(函数与类)
        self.symbols: dict[str, str] = {}
        # 本模块名字绑定:name -> ("module", dotted) | ("symbol", node_id)
        self.bindings: dict[str, tuple[str, str]] = {}
        # 导入绑定名 -> 来源模块 rel path(含 router 等模块级变量,
        # bindings 只记函数/类,include_router 挂载解析需要它)
        self.import_sources: dict[str, str] = {}


class PythonAnalyzer:
    def __init__(self, root: Path, deep: bool = False):
        self.root = root.resolve()
        self.deep = deep  # 是否用 jedi 对未解析调用做类型推断兜底
        self.modules: dict[str, _ModuleInfo] = {}  # rel_path -> info
        self.by_dotted: dict[str, _ModuleInfo] = {}  # import 名 -> info
        self.class_methods: dict[str, dict[str, str]] = {}  # 类节点 id -> {方法名: 节点 id}
        self.class_bases: dict[str, list[str]] = {}  # 类节点 id -> [基类节点 id](项目内)
        self.edges: dict[tuple[str, str, str], Edge] = {}
        self.position_index: dict[str, list[dict]] = {}
        self.node_count = 0
        self.entrypoints: list[dict] = []
        # 符号表启发式未能解析的调用点:(模块, 源节点id, 行, 列)
        self.unresolved_calls: list[tuple[_ModuleInfo, str, int, int]] = []
        # 框架隐形边注册表(schema v4 via 标注)
        self.celery_tasks: dict[str, str] = {}  # 任务函数名 -> 节点 id
        self.signal_handlers: dict[str, set[str]] = {}  # 信号名 -> {handler 节点 id}

    # ---------- 入口 ----------

    def analyze(self, on_progress=None) -> Analysis:
        def rep(msg: str, pct: float | None = None) -> None:
            if on_progress:
                on_progress(msg, pct)

        files = _discover_py_files(self.root)
        for i, f in enumerate(files):
            if i % 50 == 0:
                rep(f"解析文件 {i + 1}/{len(files)}", 40 * (i + 1) / max(len(files), 1))
            info = _ModuleInfo(f, self.root)
            try:
                source = f.read_text(encoding="utf-8", errors="replace")
                info.tree = ast.parse(source)
            except SyntaxError:
                info.tree = None
            self.modules[info.rel] = info
            self.by_dotted.setdefault(info.dotted, info)
            # 别名:相对仓库根的完整点分路径。适配"以仓库根为运行目录"的项目——
            # 子包有 __init__.py 而中间目录(如 src/)没有时,包根名(admin.admin)
            # 与代码里的绝对导入(src.admin.admin)对不上,导致跨包边全部丢失
            alias = _repo_dotted(info.file, self.root)
            if alias != info.dotted:
                self.by_dotted.setdefault(alias, info)

        rep("构建结构树与符号表…", 45)
        tree = self._build_tree()  # 第一遍:结构树 + 符号表
        rep("解析 import / 继承…", 60)
        for info in self.modules.values():  # 第二遍 a:import 绑定 + import/inherit 边
            if info.tree is not None:
                self._resolve_imports(info)
        for info in self.modules.values():
            if info.tree is not None:
                self._resolve_inherits(info)
        rep("解析调用关系…", 75)
        for info in self.modules.values():  # 第二遍 b:call 边(需要完整继承信息)
            if info.tree is not None:
                self._resolve_calls(info)
        for info in self.modules.values():  # 第三遍:Django urls.py 入口(需要 import 绑定)
            if info.tree is not None and info.rel.endswith("urls.py"):
                self._collect_django_urls(info)
        rep("解析框架隐形边…", 80)
        for info in self.modules.values():  # 框架边 a:注册 Celery 任务与 signal handler
            if info.tree is not None:
                self._register_framework_defs(info)
        for info in self.modules.values():  # 框架边 b:delay/Depends/send 连边
            if info.tree is not None:
                self._resolve_framework_calls(info)
        if self.deep:
            rep("jedi 深度类型推断…", 85)
            self._jedi_pass()  # 第四遍:jedi 类型推断兜底(可选)

        edges = sorted(self.edges.values(), key=lambda e: (e.source, e.target, e.type))
        return Analysis(
            project_name=self.root.name,
            project_root=str(self.root),
            language="python",
            analyzed_at=datetime.now(UTC).astimezone().isoformat(timespec="seconds"),
            tree=tree,
            edges=edges,
            position_index=self.position_index,
            stats={
                "files": len(self.modules),
                "nodes": self.node_count,
                "edges": len(edges),
            },
            file_hashes=compute_file_hashes(self.root, "python"),
            entrypoints=sorted(self.entrypoints, key=lambda e: (e["kind"], e["path"], e["node"])),
        )

    # ---------- 第一遍:结构树 ----------

    def _build_tree(self) -> Node:
        root_node = Node(id="root", kind="project", name=self.root.name, path="")
        dir_nodes: dict[str, Node] = {"": root_node}

        def dir_node_for(rel_dir: str) -> Node:
            if rel_dir in dir_nodes:
                return dir_nodes[rel_dir]
            parent_rel = rel_dir.rsplit("/", 1)[0] if "/" in rel_dir else ""
            parent = dir_node_for(parent_rel)
            node = Node(id=rel_dir, kind="package", name=rel_dir.rsplit("/", 1)[-1], path=rel_dir)
            parent.children.append(node)
            dir_nodes[rel_dir] = node
            self.node_count += 1
            return node

        for rel in sorted(self.modules.keys()):
            info = self.modules[rel]
            parent_rel = rel.rsplit("/", 1)[0] if "/" in rel else ""
            parent = dir_node_for(parent_rel)
            end_line = None
            if info.tree is not None and info.tree.body:
                end_line = max((getattr(s, "end_lineno", 0) or 0) for s in info.tree.body)
            mod_node = Node(
                id=rel,
                kind="module",
                name=rel.rsplit("/", 1)[-1],
                path=rel,
                start_line=1,
                end_line=end_line,
                docstring=ast.get_docstring(info.tree) if info.tree else None,
            )
            parent.children.append(mod_node)
            info.node = mod_node
            self.node_count += 1
            if info.tree is not None and (
                _has_main_guard(info.tree) or _has_bare_toplevel_run(info.tree)
            ):
                self.entrypoints.append(
                    {"kind": "main", "method": "", "path": "python " + rel, "node": rel}
                )

            index: list[dict] = []
            if info.tree is not None:
                self._collect_defs(
                    info, info.tree.body, mod_node, qual="", class_id=None, index=index
                )
            index.sort(key=lambda x: (x["start"], -x["end"]))
            self.position_index[rel] = index

        return root_node

    def _collect_defs(
        self,
        info: _ModuleInfo,
        body: list[ast.stmt],
        parent: Node,
        qual: str,
        class_id: str | None,
        index: list[dict],
    ) -> None:
        for stmt in body:
            if isinstance(stmt, ast.ClassDef):
                q = f"{qual}.{stmt.name}" if qual else stmt.name
                node_id = f"{info.rel}::{q}"
                node = Node(
                    id=node_id,
                    kind="class",
                    name=stmt.name,
                    path=info.rel,
                    start_line=stmt.lineno,
                    end_line=stmt.end_lineno,
                    docstring=ast.get_docstring(stmt),
                )
                is_data, data_fields = _detect_data_object(stmt)
                if is_data:
                    node.role = "data"
                    node.fields = data_fields
                parent.children.append(node)
                self.node_count += 1
                index.append(
                    {"start": stmt.lineno, "end": stmt.end_lineno or stmt.lineno, "node": node_id}
                )
                if not qual:  # 仅顶层类进模块符号表
                    info.symbols[stmt.name] = node_id
                self.class_methods.setdefault(node_id, {})
                self._collect_defs(info, stmt.body, node, q, node_id, index)
            elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                q = f"{qual}.{stmt.name}" if qual else stmt.name
                node_id = f"{info.rel}::{q}"
                try:
                    sig = f"def {stmt.name}({ast.unparse(stmt.args)})"
                    if stmt.returns is not None:
                        sig += f" -> {ast.unparse(stmt.returns)}"
                except Exception:
                    sig = f"def {stmt.name}(...)"
                node = Node(
                    id=node_id,
                    kind="function",
                    name=stmt.name,
                    path=info.rel,
                    start_line=stmt.lineno,
                    end_line=stmt.end_lineno,
                    signature=sig,
                    docstring=ast.get_docstring(stmt),
                )
                parent.children.append(node)
                self.node_count += 1
                index.append(
                    {"start": stmt.lineno, "end": stmt.end_lineno or stmt.lineno, "node": node_id}
                )
                if not qual:
                    info.symbols[stmt.name] = node_id
                if class_id is not None:
                    self.class_methods[class_id][stmt.name] = node_id
                for dec in stmt.decorator_list:
                    ep = _route_decorator(dec)
                    if ep:
                        self.entrypoints.append(
                            {"kind": "http", "method": ep[0], "path": ep[1], "node": node_id}
                        )
                # 嵌套定义:qual 延续,但不再属于外层类的方法表
                self._collect_defs(info, stmt.body, node, q, None, index)

    # ---------- 第二遍 a:import ----------

    def _resolve_relative(self, info: _ModuleInfo, level: int, module: str) -> str:
        """把相对导入还原为绝对 import 名。"""
        base = info.dotted.split(".")
        if info.file.stem != "__init__":
            base = base[:-1]
        drop = level - 1
        if drop:
            base = base[:-drop] if drop <= len(base) else []
        return ".".join(base + ([module] if module else []))

    def _resolve_imports(self, info: _ModuleInfo) -> None:
        # v5:记录导入语句行号与具体导入的符号名,供边明细展示"导入了哪些"
        # 绑定名 -> import 边 key,供后面扫描"符号使用点"(ref_lines)
        bound_to_key: dict[str, tuple[str, str, str]] = {}
        for stmt in ast.walk(info.tree):
            if isinstance(stmt, ast.Import):
                for alias in stmt.names:
                    target = self.by_dotted.get(alias.name)
                    if target is not None:
                        shown = f"{alias.name} as {alias.asname}" if alias.asname else alias.name
                        self._add_edge(
                            info.rel, target.rel, "import", line=stmt.lineno, symbol=shown
                        )
                        bound = alias.asname or alias.name.split(".")[0]
                        bound_to_key[bound] = (info.rel, target.rel, "import")
                        info.import_sources[bound] = target.rel
                    if alias.asname:
                        info.bindings[alias.asname] = ("module", alias.name)
                    else:
                        top = alias.name.split(".")[0]
                        info.bindings[top] = ("module", top)
            elif isinstance(stmt, ast.ImportFrom):
                module = stmt.module or ""
                if stmt.level:
                    module = self._resolve_relative(info, stmt.level, module)
                mod_info = self.by_dotted.get(module)
                for alias in stmt.names:
                    bound = alias.asname or alias.name
                    shown = f"{alias.name} as {alias.asname}" if alias.asname else alias.name
                    # from m import x:x 可能是子模块,也可能是 m 内的符号
                    sub = self.by_dotted.get(f"{module}.{alias.name}" if module else alias.name)
                    if sub is not None:
                        self._add_edge(info.rel, sub.rel, "import", line=stmt.lineno, symbol=shown)
                        info.bindings[bound] = ("module", sub.dotted)
                        bound_to_key[bound] = (info.rel, sub.rel, "import")
                        info.import_sources[bound] = sub.rel
                    elif mod_info is not None:
                        self._add_edge(
                            info.rel, mod_info.rel, "import", line=stmt.lineno, symbol=shown
                        )
                        bound_to_key[bound] = (info.rel, mod_info.rel, "import")
                        info.import_sources[bound] = mod_info.rel
                        sym = mod_info.symbols.get(alias.name)
                        if sym:
                            info.bindings[bound] = ("symbol", sym)
        # 使用点扫描:导入符号在模块内被引用的行号(工厂映射/类型注解/返回类引用
        # 等"仅导入未检出调用"的情况靠它人工追查)。import 语句行本身不算
        if bound_to_key:
            for node in ast.walk(info.tree):
                if (
                    isinstance(node, ast.Name)
                    and isinstance(node.ctx, ast.Load)
                    and node.id in bound_to_key
                ):
                    edge = self.edges.get(bound_to_key[node.id])
                    if edge is not None and node.lineno not in edge.lines:
                        edge.add_ref_line(node.lineno)

    # ---------- 第二遍 a:inherit ----------

    def _resolve_class_ref(self, info: _ModuleInfo, expr: ast.expr) -> str | None:
        """把基类/调用目标表达式解析成项目内的类节点 id。"""
        if isinstance(expr, ast.Name):
            b = info.bindings.get(expr.id)
            if b and b[0] == "symbol" and b[1] in self.class_methods:
                return b[1]
            sym = info.symbols.get(expr.id)
            if sym and sym in self.class_methods:
                return sym
        elif isinstance(expr, ast.Attribute) and isinstance(expr.value, ast.Name):
            b = info.bindings.get(expr.value.id)
            if b and b[0] == "module":
                mod = self.by_dotted.get(b[1])
                if mod:
                    sym = mod.symbols.get(expr.attr)
                    if sym and sym in self.class_methods:
                        return sym
        return None

    def _resolve_inherits(self, info: _ModuleInfo) -> None:
        for stmt in ast.walk(info.tree):
            if isinstance(stmt, ast.ClassDef):
                child_id = self._find_class_id(info, stmt)
                if child_id is None:
                    continue
                for base in stmt.bases:
                    base_id = self._resolve_class_ref(info, base)
                    if base_id:
                        self._add_edge(child_id, base_id, "inherit")
                        self.class_bases.setdefault(child_id, []).append(base_id)

    def _find_class_id(self, info: _ModuleInfo, stmt: ast.ClassDef) -> str | None:
        for cid in self.class_methods:
            if cid.startswith(info.rel + "::") and (
                cid.endswith("." + stmt.name) or cid == f"{info.rel}::{stmt.name}"
            ):
                # 用行号精确匹配,避免同名类混淆
                entry = next(
                    (
                        e
                        for e in self.position_index.get(info.rel, [])
                        if e["node"] == cid and e["start"] == stmt.lineno
                    ),
                    None,
                )
                if entry:
                    return cid
        return None

    # ---------- 第三遍:Django urls.py ----------

    def _collect_django_urls(self, info: _ModuleInfo) -> None:
        """从 urls.py 的 path()/re_path() 调用中提取 HTTP 入口(尽力解析视图引用)。"""
        for stmt in ast.walk(info.tree):
            if not (
                isinstance(stmt, ast.Call)
                and isinstance(stmt.func, ast.Name)
                and stmt.func.id in ("path", "re_path", "url")
                and len(stmt.args) >= 2
                and isinstance(stmt.args[0], ast.Constant)
                and isinstance(stmt.args[0].value, str)
            ):
                continue
            route = stmt.args[0].value
            view = stmt.args[1]
            node_id: str | None = None
            if isinstance(view, ast.Name):
                b = info.bindings.get(view.id)
                if b and b[0] == "symbol":
                    node_id = b[1]
            elif isinstance(view, ast.Attribute) and isinstance(view.value, ast.Name):
                b = info.bindings.get(view.value.id)
                if b and b[0] == "module":
                    mod = self.by_dotted.get(b[1])
                    if mod:
                        node_id = mod.symbols.get(view.attr)
            if node_id:
                self.entrypoints.append(
                    {"kind": "http", "method": "ANY", "path": "/" + route, "node": node_id}
                )

    # ---------- 第二遍 b:call ----------

    def _lookup_method(self, class_id: str, name: str, depth: int = 0) -> str | None:
        if depth > 8:
            return None
        m = self.class_methods.get(class_id, {}).get(name)
        if m:
            return m
        for base in self.class_bases.get(class_id, []):
            found = self._lookup_method(base, name, depth + 1)
            if found:
                return found
        return None

    def _resolve_calls(self, info: _ModuleInfo) -> None:
        analyzer = self

        class Visitor(ast.NodeVisitor):
            def __init__(self) -> None:
                self.scope: list[str] = []  # 函数/类 qual 栈
                self.func_stack: list[str] = []  # 最近的函数节点 id
                self.class_stack: list[str] = []  # 最近的类节点 id
                self.unresolved: list[tuple[str, int, int]] = []
                # 类引用逃逸:(函数id, 类id, 行号)。函数把类作为值交出
                # (返回值/字典值/回调注册),运行时经调用方实例化 -> via=factory
                self.factory_refs: set[tuple[str, str, int]] = set()

            def _collect_escapes(self, expr: ast.expr | None) -> None:
                """收集 expr 中裸引用的项目内类(排除 Call.func 调用位置)。仅函数体内。"""
                if expr is None or not self.func_stack:
                    return
                skip: set[int] = set()
                for n in ast.walk(expr):
                    if isinstance(n, ast.Call):
                        skip.add(id(n.func))
                        if isinstance(n.func, ast.Attribute) and isinstance(n.func.value, ast.Name):
                            skip.add(id(n.func.value))
                for n in ast.walk(expr):
                    if (
                        isinstance(n, ast.Name)
                        and isinstance(n.ctx, ast.Load)
                        and id(n) not in skip
                    ):
                        cid = analyzer._resolve_class_ref(info, n)
                        if cid:
                            self.factory_refs.add((self.func_stack[-1], cid, n.lineno))

            def visit_Return(self, node: ast.Return) -> None:
                self._collect_escapes(node.value)
                self.generic_visit(node)

            def _qual(self, name: str) -> str:
                return ".".join(self.scope + [name]) if self.scope else name

            def visit_ClassDef(self, node: ast.ClassDef) -> None:
                cid = f"{info.rel}::{self._qual(node.name)}"
                self.scope.append(node.name)
                self.class_stack.append(cid)
                self.generic_visit(node)
                self.class_stack.pop()
                self.scope.pop()

            def _visit_func(self, node) -> None:
                self._bind_annotations(node)
                fid = f"{info.rel}::{self._qual(node.name)}"
                self.scope.append(node.name)
                self.func_stack.append(fid)
                self.generic_visit(node)
                self.func_stack.pop()
                self.scope.pop()

            def _bind_annotations(self, node) -> None:
                """把参数类型注解绑定为 type → 类节点,供后续启发式解析。"""
                for arg in list(node.args.args) + list(node.args.kwonlyargs):
                    if arg.annotation is None:
                        continue
                    cid = analyzer._resolve_class_ref(info, arg.annotation)
                    if cid:
                        info.bindings[arg.arg] = ("type", cid)

            visit_FunctionDef = _visit_func
            visit_AsyncFunctionDef = _visit_func

            def visit_Assign(self, node: ast.Assign) -> None:
                """局部类型传播:x = ClassName(...) 后,x.method() 可按该类解析。"""
                if (
                    len(node.targets) == 1
                    and isinstance(node.targets[0], ast.Name)
                    and isinstance(node.value, ast.Call)
                ):
                    cid = analyzer._resolve_class_ref(info, node.value.func)
                    if cid:
                        info.bindings[node.targets[0].id] = ("type", cid)
                self._collect_escapes(node.value)
                self.generic_visit(node)

            def visit_Call(self, node: ast.Call) -> None:
                source = self.func_stack[-1] if self.func_stack else info.rel
                resolved = self._resolve_target(node.func)
                if resolved:
                    target, conf = resolved
                    if target != source:
                        analyzer._add_edge(source, target, "call", conf, line=node.lineno)
                else:
                    self._record_unresolved(source, node.func)
                # 实参里裸传项目内类(回调/工厂注册)也算引用逃逸;类型检查除外
                fn = node.func.id if isinstance(node.func, ast.Name) else None
                if fn not in ("isinstance", "issubclass", "cast"):
                    for a in list(node.args) + [kw.value for kw in node.keywords]:
                        self._collect_escapes(a)
                self.generic_visit(node)

            def _record_unresolved(self, source: str, func: ast.expr) -> None:
                """记下符号表解析不了的调用点,留给 jedi 兜底(跳过内建函数)。"""
                if isinstance(func, ast.Name):
                    if func.id in _BUILTIN_NAMES:
                        return
                    self.unresolved.append((source, func.lineno, func.col_offset + 1))
                elif isinstance(func, ast.Attribute) and func.end_lineno and func.end_col_offset:
                    # 定位到属性名内部(末列减 1),jedi 才会推断该属性
                    self.unresolved.append((source, func.end_lineno, func.end_col_offset - 1))

            def _resolve_target(self, func: ast.expr) -> tuple[str, str] | None:
                """返回 (节点id, confidence) 或 None。"""
                if isinstance(func, ast.Name):
                    b = info.bindings.get(func.id)
                    if b and b[0] == "symbol":
                        return b[1], "certain"
                    sym = info.symbols.get(func.id)
                    if sym:
                        return sym, "certain"
                elif isinstance(func, ast.Attribute):
                    val, attr = func.value, func.attr
                    if isinstance(val, ast.Name):
                        if val.id in ("self", "cls") and self.class_stack:
                            m = analyzer._lookup_method(self.class_stack[-1], attr)
                            if m:
                                return m, "certain"
                        b = info.bindings.get(val.id)
                        if b:
                            if b[0] == "module":
                                mod = analyzer.by_dotted.get(b[1])
                                if mod:
                                    sym = mod.symbols.get(attr)
                                    if sym:
                                        return sym, "certain"
                            elif b[0] == "symbol" and b[1] in analyzer.class_methods:
                                m = analyzer._lookup_method(b[1], attr)
                                if m:
                                    return m, "certain"
                            elif b[0] == "type" and b[1] in analyzer.class_methods:
                                m = analyzer._lookup_method(b[1], attr)
                                if m:
                                    return m, "heuristic"
                        sym = info.symbols.get(val.id)
                        if sym and sym in analyzer.class_methods:
                            m = analyzer._lookup_method(sym, attr)
                            if m:
                                return m, "certain"
                    else:
                        try:
                            dotted = ast.unparse(val)
                        except Exception:
                            return None
                        mod = analyzer.by_dotted.get(dotted)
                        if mod:
                            sym = mod.symbols.get(attr)
                            if sym:
                                return sym, "heuristic"
                return None

        v = Visitor()
        v.visit(info.tree)
        for source, line, col in v.unresolved:
            self.unresolved_calls.append((info, source, line, col))
        # 类引用逃逸延后落边:同函数对同类已有真实调用边(实例化/方法调用)时不再
        # 重复记,避免虚增权重、污染 via
        factory_groups: dict[tuple[str, str], list[int]] = {}
        for source, cid, line in v.factory_refs:
            if source != cid:
                factory_groups.setdefault((source, cid), []).append(line)
        for (source, cid), lines in factory_groups.items():
            if (source, cid, "call") in self.edges:
                continue
            for ln in sorted(lines):
                self._add_edge(source, cid, "call", "heuristic", line=ln, via="factory")

    # ---------- 框架隐形边(Celery / FastAPI Depends / signal) ----------

    _TASK_DECORATORS = frozenset({"task", "shared_task"})

    def _resolve_symbol_ref(self, info: _ModuleInfo, expr: ast.expr) -> str | None:
        """把 Name / module.attr 引用解析为项目内节点 id,解析不了返回 None。"""
        if isinstance(expr, ast.Name):
            b = info.bindings.get(expr.id)
            if b and b[0] == "symbol":
                return b[1]
            return info.symbols.get(expr.id)
        if isinstance(expr, ast.Attribute) and isinstance(expr.value, ast.Name):
            b = info.bindings.get(expr.value.id)
            if b and b[0] == "module":
                mod = self.by_dotted.get(b[1])
                if mod:
                    return mod.symbols.get(expr.attr)
        return None

    @staticmethod
    def _signal_key(expr: ast.expr) -> str | None:
        """信号对象的配对键:取表达式最后一段名字(post_save.connect / post_save.send)。"""
        if isinstance(expr, ast.Name):
            return expr.id
        if isinstance(expr, ast.Attribute):
            return expr.attr
        return None

    def _register_framework_defs(self, info: _ModuleInfo) -> None:
        """注册 Celery 任务(@task/@shared_task)与 signal handler(connect/@receiver)。"""
        for stmt in ast.walk(info.tree):
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                for dec in stmt.decorator_list:
                    t = dec.func if isinstance(dec, ast.Call) else dec
                    name = t.attr if isinstance(t, ast.Attribute) else getattr(t, "id", "")
                    if name in self._TASK_DECORATORS:
                        nid = info.symbols.get(stmt.name)
                        if nid:
                            self.celery_tasks.setdefault(stmt.name, nid)
                    elif name == "receiver" and isinstance(dec, ast.Call) and dec.args:
                        # Django @receiver(post_save) 装饰的 handler
                        key = self._signal_key(dec.args[0])
                        nid = info.symbols.get(stmt.name)
                        if key and nid:
                            self.signal_handlers.setdefault(key, set()).add(nid)
            elif isinstance(stmt, ast.Call):
                f = stmt.func
                if isinstance(f, ast.Attribute) and f.attr == "connect" and stmt.args:
                    hid = self._resolve_symbol_ref(info, stmt.args[0])
                    key = self._signal_key(f.value)
                    if hid and key:
                        self.signal_handlers.setdefault(key, set()).add(hid)

    def _resolve_framework_calls(self, info: _ModuleInfo) -> None:
        """连框架隐形边:xx.delay/apply_async -> Celery 任务;Depends(fn) -> fn;
        sig.send -> 已注册的 handler。均为 heuristic + via 标注。"""
        analyzer = self

        class Visitor(ast.NodeVisitor):
            def __init__(self) -> None:
                self.scope: list[str] = []
                self.func_stack: list[str] = []

            def _visit_func(self, node) -> None:
                fid = f"{info.rel}::{'.'.join([*self.scope, node.name])}"
                # FastAPI 风格:参数默认值 Depends(fn) -> di 边
                defaults = list(node.args.defaults) + [d for d in node.args.kw_defaults if d]
                for default in defaults:
                    if not isinstance(default, ast.Call):
                        continue
                    fn = default.func
                    fname = fn.attr if isinstance(fn, ast.Attribute) else getattr(fn, "id", "")
                    if fname == "Depends" and default.args:
                        dep = analyzer._resolve_symbol_ref(info, default.args[0])
                        if dep:
                            analyzer._add_edge(
                                fid, dep, "call", "heuristic", line=default.lineno, via="di"
                            )
                self.scope.append(node.name)
                self.func_stack.append(fid)
                self.generic_visit(node)
                self.func_stack.pop()
                self.scope.pop()

            visit_FunctionDef = _visit_func
            visit_AsyncFunctionDef = _visit_func

            def visit_ClassDef(self, node: ast.ClassDef) -> None:
                self.scope.append(node.name)
                self.generic_visit(node)
                self.scope.pop()

            def visit_Call(self, node: ast.Call) -> None:
                source = self.func_stack[-1] if self.func_stack else info.rel
                f = node.func
                if isinstance(f, ast.Attribute):
                    base = f.value
                    if f.attr in ("delay", "apply_async"):
                        tname = (
                            base.attr
                            if isinstance(base, ast.Attribute)
                            else getattr(base, "id", "")
                        )
                        tid = analyzer.celery_tasks.get(tname)
                        if tid:
                            analyzer._add_edge(
                                source, tid, "call", "heuristic", line=node.lineno, via="task"
                            )
                    elif f.attr in ("send", "send_robust"):
                        key = analyzer._signal_key(base)
                        for hid in analyzer.signal_handlers.get(key or "", ()):
                            analyzer._add_edge(
                                source, hid, "call", "heuristic", line=node.lineno, via="event"
                            )
                    elif f.attr == "add_job" and node.args:
                        # APScheduler 等调度器:add_job(fn, ...) 把函数注册为定时任务,
                        # 运行时由调度器触发,代码中无直接调用 -> 目标函数会成为"无上游悬空根"
                        job = analyzer._resolve_symbol_ref(info, node.args[0])
                        if job:
                            analyzer._add_edge(
                                source, job, "call", "heuristic", line=node.lineno, via="task"
                            )
                    elif f.attr == "include_router" and node.args:
                        # FastAPI app.include_router(router):路由挂载。router 是模块级
                        # 变量(bindings 只记函数/类),按导入绑定名回溯来源模块连边,
                        # 让"api.py 被 app.py 装配"在图上可见
                        arg = node.args[0]
                        mod_rel: str | None = None
                        if isinstance(arg, ast.Name):
                            mod_rel = info.import_sources.get(arg.id)
                        elif isinstance(arg, ast.Attribute) and isinstance(arg.value, ast.Name):
                            b = info.bindings.get(arg.value.id)
                            if b and b[0] == "module":
                                mod = analyzer.by_dotted.get(b[1])
                                if mod:
                                    mod_rel = mod.rel
                        if mod_rel and mod_rel != info.rel:
                            analyzer._add_edge(
                                source, mod_rel, "call", "heuristic", line=node.lineno, via="mount"
                            )
                self.generic_visit(node)

        Visitor().visit(info.tree)

    # ---------- 第四遍:jedi 类型推断兜底 ----------

    def _jedi_pass(self) -> None:
        """对符号表启发式未解析的调用点做 jedi 推断。

        只接受推断结果唯一且落在项目内已知节点上的情况(宁缺毋滥);
        jedi 未安装或单点推断失败都静默跳过,不影响主流程。
        """
        if not self.unresolved_calls:
            return
        try:
            import jedi
        except ImportError:
            return

        # 定义行 -> 节点 id 的精确映射(函数/类定义的 def/class 行)
        def_line_map: dict[tuple[str, int], str] = {}
        for rel, entries in self.position_index.items():
            for e in entries:
                def_line_map.setdefault((rel, e["start"]), e["node"])

        project = jedi.Project(path=str(self.root))
        scripts: dict[str, object] = {}
        budget = _JEDI_BUDGET
        for info, source, line, col in self.unresolved_calls:
            if budget <= 0:
                break
            script = scripts.get(info.rel)
            if script is None:
                try:
                    script = jedi.Script(path=str(info.file), project=project)
                except Exception:
                    script = False
                scripts[info.rel] = script
            if script is False:
                continue
            budget -= 1
            try:
                defs = script.infer(line, col)
            except Exception:
                continue
            targets: set[str] = set()
            for d in defs:
                if d.module_path is None or d.line is None:
                    continue
                try:
                    rel = d.module_path.resolve().relative_to(self.root).as_posix()
                except ValueError:
                    continue  # 项目外(标准库/第三方)
                node_id = def_line_map.get((rel, d.line))
                if node_id:
                    targets.add(node_id)
            if len(targets) == 1:  # 推断歧义时放弃,不出可疑边
                self._add_edge(source, targets.pop(), "call", "certain", line=line)

    # ---------- 工具 ----------

    def _add_edge(
        self,
        source: str,
        target: str,
        type_: str,
        confidence: str = "certain",
        line: int | None = None,
        via: str | None = None,
        symbol: str | None = None,
    ) -> None:
        if source == target:
            return
        key = (source, target, type_)
        if key in self.edges:
            self.edges[key].weight += 1
            # 一旦出现某些确定边,整体升为 certain
            if confidence == "certain":
                self.edges[key].confidence = "certain"
        else:
            self.edges[key] = Edge(
                source=source,
                target=target,
                type=type_,
                confidence=confidence,
                via=via,
            )
        self.edges[key].add_line(line)
        self.edges[key].add_symbol(symbol)


def analyze_python_project(root: str | Path, deep: bool = False, on_progress=None) -> Analysis:
    """deep=True 时启用 jedi 类型推断兜底(解析率更高但明显更慢,默认关闭)。"""
    return PythonAnalyzer(Path(root), deep=deep).analyze(on_progress=on_progress)

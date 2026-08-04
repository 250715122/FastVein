/**
 * FastVein TypeScript/JavaScript 静态分析器。
 *
 * 用法: node index.mjs <项目根目录> <输出.json>
 *
 * 输出与 Python/Java 分析器同构的 analysis.json(schema v2):
 * - 结构树: 目录(package) -> 文件(module) -> 类/接口/枚举(class) -> 方法(function),
 *   以及顶层函数(含 const f = () => {} 形式);
 * - import 边(仅项目内部)、inherit 边(extends/implements)、call 边(TypeChecker 符号级解析);
 * - position_index(码->图反向联动)、entrypoints(Express/Koa 风格路由 + package.json bin)。
 */

import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

const [, , rootArg, outArg] = process.argv;
if (!rootArg || !outArg) {
  console.error("用法: node index.mjs <项目根目录> <输出.json>");
  process.exit(2);
}
const ROOT = path.resolve(rootArg);
const OUT = path.resolve(outArg);

const SKIP_DIRS = new Set([
  ".git", ".hg", ".svn", ".idea", ".vscode", "node_modules", "dist", "build",
  "out", "coverage", "__pycache__", ".next", ".nuxt", ".turbo", "vendor",
]);
const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

function discoverFiles(dir, acc = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name) && !e.name.startsWith(".")) discoverFiles(full, acc);
    } else if (
      EXTS.has(path.extname(e.name)) &&
      !e.name.endsWith(".d.ts") &&
      !e.name.endsWith(".min.js")
    ) {
      acc.push(full);
    }
  }
  return acc;
}

function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join("/");
}

// ---------- 编译选项:优先读项目 tsconfig,失败则用宽松默认 ----------

function loadCompilerOptions() {
  const cfgPath = ts.findConfigFile(ROOT, ts.sys.fileExists, "tsconfig.json");
  const fallback = {
    allowJs: true,
    checkJs: false,
    noEmit: true,
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
    skipLibCheck: true,
    allowSyntheticDefaultImports: true,
  };
  if (!cfgPath) return fallback;
  try {
    const cfg = ts.readConfigFile(cfgPath, ts.sys.readFile);
    const parsed = ts.parseJsonConfigFileContent(cfg.config ?? {}, ts.sys, path.dirname(cfgPath));
    return { ...parsed.options, allowJs: true, noEmit: true, skipLibCheck: true };
  } catch {
    return fallback;
  }
}

const files = discoverFiles(ROOT);
console.log(`PROGRESS 10 加载 ${files.length} 个文件,构建 TS Program…`);
const options = loadCompilerOptions();
const program = ts.createProgram(files, options);
const checker = program.getTypeChecker();
console.log("PROGRESS 40 Program 构建完成");

// ---------- 结构树 ----------

let nodeCount = 0;
const declToId = new Map(); // ts.Node(声明) -> 节点 id
const positionIndex = {}; // rel -> [{start,end,node}]
const edges = new Map(); // "s|t|type" -> {source,target,type,weight,confidence}
const entrypoints = [];

const rootNode = { id: "root", kind: "project", name: path.basename(ROOT), path: "", children: [] };
const dirNodes = new Map([["", rootNode]]);

function dirNodeFor(relDir) {
  if (dirNodes.has(relDir)) return dirNodes.get(relDir);
  const parentRel = relDir.includes("/") ? relDir.slice(0, relDir.lastIndexOf("/")) : "";
  const parent = dirNodeFor(parentRel);
  const node = {
    id: relDir,
    kind: "package",
    name: relDir.split("/").pop(),
    path: relDir,
    children: [],
  };
  parent.children.push(node);
  dirNodes.set(relDir, node);
  nodeCount++;
  return node;
}

function lineOf(sf, pos) {
  return sf.getLineAndCharacterOfPosition(pos).line + 1;
}

function jsDocOf(node) {
  const docs = node.jsDoc;
  if (!docs || !docs.length) return null;
  const c = docs[docs.length - 1].comment;
  if (typeof c === "string") return c;
  if (Array.isArray(c)) return c.map((p) => p.text ?? "").join("");
  return null;
}

function signatureOf(sf, node) {
  const start = node.getStart(sf);
  const bodyStart = node.body ? node.body.getStart(sf) : node.getEnd();
  const text = sf.text.slice(start, bodyStart).replace(/\s+/g, " ").trim();
  return text.length > 200 ? text.slice(0, 200) + "…" : text;
}

const MAX_NODE_FIELDS = 40;

/**
 * 数据对象识别(schema v4):导出的 interface(≥2 个属性)或
 * 字段型 class(全是属性,无业务方法)。返回字段清单或 null。
 */
function detectDataObject(stmt, sf) {
  const fields = [];
  const isExported = stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
  const typeText = (m) => (m.type ? m.type.getText(sf).replace(/\s+/g, " ").slice(0, 80) : "");
  if (ts.isInterfaceDeclaration(stmt)) {
    for (const m of stmt.members) {
      if (ts.isPropertySignature(m) && m.name && ts.isIdentifier(m.name)) {
        fields.push({ name: m.name.text, type: typeText(m) });
      }
    }
    return isExported && fields.length >= 2 ? fields : null;
  }
  if (ts.isClassDeclaration(stmt)) {
    let hasRealMethod = false;
    for (const m of stmt.members) {
      if (ts.isPropertyDeclaration(m) && m.name && ts.isIdentifier(m.name)) {
        fields.push({ name: m.name.text, type: typeText(m) });
      } else if (ts.isMethodDeclaration(m)) {
        const n = m.name && ts.isIdentifier(m.name) ? m.name.text : "";
        if (!/^(get|set|is|with|equals|toString|toJSON)/.test(n)) hasRealMethod = true;
      }
    }
    return !hasRealMethod && fields.length >= 2 ? fields : null;
  }
  return null;
}

/** 顶层可调用:function 声明 / const x = (箭头|函数表达式) */
function callableOfStatement(stmt) {
  if (ts.isFunctionDeclaration(stmt) && stmt.name) return { name: stmt.name.text, fn: stmt, decl: stmt };
  if (ts.isVariableStatement(stmt)) {
    for (const d of stmt.declarationList.declarations) {
      if (
        ts.isIdentifier(d.name) &&
        d.initializer &&
        (ts.isArrowFunction(d.initializer) || ts.isFunctionExpression(d.initializer))
      ) {
        return { name: d.name.text, fn: d.initializer, decl: d };
      }
    }
  }
  return null;
}

function collectFile(sf) {
  const fileRel = rel(sf.fileName);
  const parentRel = fileRel.includes("/") ? fileRel.slice(0, fileRel.lastIndexOf("/")) : "";
  const parent = dirNodeFor(parentRel);
  const modNode = {
    id: fileRel,
    kind: "module",
    name: fileRel.split("/").pop(),
    path: fileRel,
    start_line: 1,
    end_line: lineOf(sf, sf.getEnd()),
    children: [],
  };
  parent.children.push(modNode);
  nodeCount++;
  const index = [];
  positionIndex[fileRel] = index;

  const addNode = (parentTree, id, kind, name, node, sig, doc, extraDecls = []) => {
    const start = lineOf(sf, node.getStart(sf));
    const end = lineOf(sf, node.getEnd());
    const treeNode = {
      id, kind, name, path: fileRel,
      start_line: start, end_line: end,
      signature: sig ?? null, docstring: doc ?? null,
      children: [],
    };
    parentTree.children.push(treeNode);
    nodeCount++;
    index.push({ start, end, node: id });
    declToId.set(node, id);
    for (const d of extraDecls) declToId.set(d, id);
    return treeNode;
  };

  for (const stmt of sf.statements) {
    if (
      ts.isClassDeclaration(stmt) ||
      ts.isInterfaceDeclaration(stmt) ||
      ts.isEnumDeclaration(stmt)
    ) {
      const name = stmt.name ? stmt.name.text : "default";
      const cid = `${fileRel}::${name}`;
      const classNode = addNode(modNode, cid, "class", name, stmt, null, jsDocOf(stmt));
      const dataFields = detectDataObject(stmt, sf);
      if (dataFields) {
        classNode.role = "data";
        classNode.fields = dataFields.slice(0, MAX_NODE_FIELDS);
      }
      if (ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) {
        for (const member of stmt.members) {
          const isMethod =
            ts.isMethodDeclaration(member) ||
            ts.isMethodSignature(member) ||
            ts.isConstructorDeclaration(member) ||
            ts.isGetAccessorDeclaration(member) ||
            ts.isSetAccessorDeclaration(member);
          if (!isMethod) continue;
          const mName = ts.isConstructorDeclaration(member)
            ? "constructor"
            : member.name && ts.isIdentifier(member.name)
              ? member.name.text
              : null;
          if (!mName) continue;
          addNode(
            classNode,
            `${cid}.${mName}`,
            "function",
            mName,
            member,
            signatureOf(sf, member),
            jsDocOf(member),
          );
        }
      }
    } else {
      const c = callableOfStatement(stmt);
      if (c) {
        addNode(
          modNode,
          `${fileRel}::${c.name}`,
          "function",
          c.name,
          c.fn,
          signatureOf(sf, c.fn),
          jsDocOf(c.decl === c.fn ? c.fn : stmt),
          [c.decl, stmt],
        );
      }
    }
  }
  index.sort((a, b) => a.start - b.start || b.end - a.end);
  return modNode;
}

// ---------- 边 ----------

const MAX_EDGE_LINES = 20;
const MAX_EDGE_SYMBOLS = 30;

function addEdge(source, target, type, line = null, symbols = null) {
  if (source === target) return;
  const key = `${source}|${target}|${type}`;
  let e = edges.get(key);
  if (e) {
    e.weight++;
  } else {
    e = { source, target, type, weight: 1, confidence: "certain" };
    edges.set(key, e);
  }
  if (symbols?.length) {
    e.symbols ??= [];
    for (const s of symbols) {
      if (e.symbols.length >= MAX_EDGE_SYMBOLS) break;
      if (!e.symbols.includes(s)) e.symbols.push(s);
    }
  }
  if (line != null) {
    e.lines ??= [];
    if (e.lines.length < MAX_EDGE_LINES && !e.lines.includes(line)) {
      e.lines.push(line);
      e.lines.sort((a, b) => a - b);
    }
  }
}

/** 声明节点 -> 项目内节点 id(逐级向上找已登记的声明)。 */
function idOfDecl(decl) {
  let n = decl;
  while (n) {
    const id = declToId.get(n);
    if (id) return id;
    n = n.parent;
  }
  const sf = decl.getSourceFile();
  if (!sf) return null;
  const fileRel = rel(sf.fileName);
  return positionIndex[fileRel] !== undefined ? fileRel : null;
}

/** 符号 -> 项目内节点 id。 */
function idOfSymbol(sym) {
  if (!sym) return null;
  if (sym.flags & ts.SymbolFlags.Alias) {
    try {
      sym = checker.getAliasedSymbol(sym);
    } catch {
      return null;
    }
  }
  const decls = sym.declarations;
  if (!decls || !decls.length) return null;
  for (const d of decls) {
    const sf = d.getSourceFile();
    if (!sf || sf.isDeclarationFile) continue;
    const fileRel = rel(sf.fileName);
    if (fileRel.startsWith("..") || positionIndex[fileRel] === undefined) continue;
    const id = idOfDecl(d);
    if (id) return id;
  }
  return null;
}

const HTTP_METHODS = new Set(["get", "post", "put", "delete", "patch", "head", "options", "all"]);

function resolveEdges(sf) {
  const fileRel = rel(sf.fileName);
  /** 最近的已登记外层节点(函数/类),否则模块。 */
  function enclosingId(node) {
    let n = node.parent;
    while (n) {
      const id = declToId.get(n);
      if (id) return id;
      n = n.parent;
    }
    return fileRel;
  }

  function visit(node) {
    // import / export-from -> 模块级 import 边
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const r = ts.resolveModuleName(node.moduleSpecifier.text, sf.fileName, options, ts.sys);
      const resolved = r.resolvedModule?.resolvedFileName;
      if (resolved) {
        const targetRel = rel(resolved);
        if (!targetRel.startsWith("..") && positionIndex[targetRel] !== undefined) {
          // v5:收集具体导入了哪些符号(默认导入/命名空间/命名导入)
          const symbols = [];
          const clause = ts.isImportDeclaration(node) ? node.importClause : undefined;
          if (clause) {
            if (clause.name) symbols.push(clause.name.text);
            const nb = clause.namedBindings;
            if (nb && ts.isNamespaceImport(nb)) symbols.push(`* as ${nb.name.text}`);
            if (nb && ts.isNamedImports(nb)) {
              for (const el of nb.elements) {
                symbols.push(
                  el.propertyName ? `${el.propertyName.text} as ${el.name.text}` : el.name.text,
                );
              }
            }
          } else if (ts.isExportDeclaration(node)) {
            const ec = node.exportClause;
            if (ec && ts.isNamedExports(ec)) {
              for (const el of ec.elements) symbols.push(el.name.text);
            } else {
              symbols.push("*");
            }
          }
          addEdge(fileRel, targetRel, "import", lineOf(sf, node.getStart(sf)), symbols);
        }
      }
    }

    // call 边 + Express 风格路由入口
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const targetId = idOfSymbol(checker.getSymbolAtLocation(callee));
      if (targetId) addEdge(enclosingId(node), targetId, "call", lineOf(sf, node.getStart(sf)));

      if (
        ts.isPropertyAccessExpression(callee) &&
        HTTP_METHODS.has(callee.name.text) &&
        node.arguments.length >= 2 &&
        ts.isStringLiteral(node.arguments[0]) &&
        node.arguments[0].text.startsWith("/")
      ) {
        // 处理函数:最后一个参数若能解析到项目内节点则指向它,否则挂当前位置
        let handler = null;
        const last = node.arguments[node.arguments.length - 1];
        if (ts.isIdentifier(last) || ts.isPropertyAccessExpression(last)) {
          handler = idOfSymbol(checker.getSymbolAtLocation(last));
        }
        entrypoints.push({
          kind: "http",
          method: callee.name.text === "all" ? "ANY" : callee.name.text.toUpperCase(),
          path: node.arguments[0].text,
          node: handler ?? enclosingId(node),
        });
      }
    }

    // new X() -> 指向类节点
    if (ts.isNewExpression(node)) {
      const targetId = idOfSymbol(checker.getSymbolAtLocation(node.expression));
      if (targetId) addEdge(enclosingId(node), targetId, "call", lineOf(sf, node.getStart(sf)));
    }

    // extends / implements -> inherit 边
    if (
      (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) &&
      node.heritageClauses
    ) {
      const childId = declToId.get(node);
      if (childId) {
        for (const clause of node.heritageClauses) {
          for (const t of clause.types) {
            const baseId = idOfSymbol(checker.getSymbolAtLocation(t.expression));
            if (baseId) addEdge(childId, baseId, "inherit");
          }
        }
      }
    }

    ts.forEachChild(node, visit);
  }
  visit(sf);
}

// ---------- 主流程 ----------

const projectFiles = program
  .getSourceFiles()
  .filter((sf) => !sf.isDeclarationFile && files.includes(path.resolve(sf.fileName)));

for (const sf of projectFiles) collectFile(sf);
console.log("PROGRESS 55 结构树完成,解析引用关系…");
let done = 0;
for (const sf of projectFiles) {
  if (done++ % 50 === 0) {
    console.log(`PROGRESS ${55 + Math.floor((35 * done) / Math.max(projectFiles.length, 1))} 解析引用 ${done}/${projectFiles.length}`);
  }
  resolveEdges(sf);
}

// package.json bin -> main 入口
try {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf-8"));
  const bins =
    typeof pkg.bin === "string" ? { [pkg.name ?? "cli"]: pkg.bin } : (pkg.bin ?? {});
  for (const [name, p] of Object.entries(bins)) {
    const binRel = rel(path.resolve(ROOT, p));
    if (positionIndex[binRel] !== undefined) {
      entrypoints.push({ kind: "main", method: "", path: `npx ${name}`, node: binRel });
    }
  }
} catch {
  /* 无 package.json 或解析失败:跳过 */
}

const edgeList = [...edges.values()].sort(
  (a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target) || a.type.localeCompare(b.type),
);
entrypoints.sort((a, b) => (a.kind + a.path + a.node).localeCompare(b.kind + b.path + b.node));

const result = {
  schema_version: 5,
  project: {
    name: path.basename(ROOT),
    root: ROOT,
    language: "typescript",
    analyzed_at: new Date().toISOString(),
    stats: { files: projectFiles.length, nodes: nodeCount, edges: edgeList.length },
  },
  tree: rootNode,
  edges: edgeList,
  position_index: positionIndex,
  entrypoints,
  ai: { overview_md: null, entries: [], annotations: {} },
};

fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(result), "utf-8");
console.log(
  `完成: ${projectFiles.length} 个文件, ${nodeCount} 个节点, ${edgeList.length} 条边, ${entrypoints.length} 个入口 -> ${OUT}`,
);

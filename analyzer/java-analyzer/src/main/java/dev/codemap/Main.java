package dev.codemap;

import com.github.javaparser.JavaParser;
import com.github.javaparser.ParserConfiguration;
import com.github.javaparser.ast.CompilationUnit;
import com.github.javaparser.ast.ImportDeclaration;
import com.github.javaparser.ast.Node;
import com.github.javaparser.ast.body.*;
import com.github.javaparser.ast.expr.MethodCallExpr;
import com.github.javaparser.ast.expr.ObjectCreationExpr;
import com.github.javaparser.symbolsolver.JavaSymbolSolver;
import com.github.javaparser.symbolsolver.resolution.typesolvers.CombinedTypeSolver;
import com.github.javaparser.symbolsolver.resolution.typesolvers.JarTypeSolver;
import com.github.javaparser.symbolsolver.resolution.typesolvers.JavaParserTypeSolver;
import com.github.javaparser.symbolsolver.resolution.typesolvers.ReflectionTypeSolver;
import com.google.gson.Gson;
import com.google.gson.GsonBuilder;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.OffsetDateTime;
import java.time.format.DateTimeFormatter;
import java.util.*;

/**
 * codemap 的 Java 静态分析器。
 * 用法: java -jar java-analyzer.jar <项目根目录> <输出json路径>
 * 输出与 Python 分析器(codemap/python_analyzer.py)完全同构的 analysis.json。
 */
public class Main {

    static final Set<String> SKIP_DIRS = Set.of(
            ".git", ".hg", ".svn", ".idea", ".vscode", "target", "build", "out",
            "node_modules", "bin", ".gradle", "generated", "generated-sources");

    // ---------- 输出 DTO(字段名与 schema 一致) ----------

    static class NodeDto {
        String id, kind, name, path;
        Integer start_line, end_line;
        String signature, docstring;
        List<NodeDto> children = new ArrayList<>();

        NodeDto(String id, String kind, String name, String path) {
            this.id = id; this.kind = kind; this.name = name; this.path = path;
        }
    }

    static class EdgeDto {
        String source, target, type;
        int weight = 1;
        EdgeDto(String s, String t, String ty) { source = s; target = t; type = ty; }
    }

    static class PosEntry {
        int start, end;
        String node;
        PosEntry(int s, int e, String n) { start = s; end = e; node = n; }
    }

    // ---------- 全局状态 ----------

    Path root;
    final Map<String, CompilationUnit> units = new LinkedHashMap<>();     // rel -> CU
    final Map<String, String> typeToClassId = new HashMap<>();            // 全限定类型名 -> 类节点 id
    final Map<String, String> typeToModule = new HashMap<>();             // 全限定类型名 -> 文件 rel
    final Map<String, String> methodSigToId = new HashMap<>();            // 全限定方法签名 -> 函数节点 id
    final Map<String, EdgeDto> edges = new LinkedHashMap<>();
    final Map<String, List<PosEntry>> positionIndex = new LinkedHashMap<>();
    int nodeCount = 0;

    public static void main(String[] args) throws IOException {
        if (args.length < 2) {
            System.err.println("用法: java -jar java-analyzer.jar <项目根目录> <输出json> [classpath]");
            System.err.println("  classpath: 可选,用系统路径分隔符分隔的 jar 列表");
            System.exit(1);
        }
        String classpath = args.length >= 3 ? args[2] : "";
        new Main().run(Paths.get(args[0]).toAbsolutePath().normalize(), Paths.get(args[1]), classpath);
    }

    void run(Path projectRoot, Path output, String classpath) throws IOException {
        this.root = projectRoot;

        List<Path> javaFiles = new ArrayList<>();
        collectJavaFiles(root, javaFiles);

        // 第一遍:普通解析,拿包名推断源码根(处理 src/main/java 等布局)
        JavaParser plain = new JavaParser(new ParserConfiguration()
                .setLanguageLevel(ParserConfiguration.LanguageLevel.BLEEDING_EDGE)
                .setCharacterEncoding(StandardCharsets.UTF_8));
        Set<Path> sourceRoots = new LinkedHashSet<>();
        for (Path f : javaFiles) {
            plain.parse(f).getResult().ifPresent(cu -> {
                units.put(rel(f), cu);
                String pkg = cu.getPackageDeclaration()
                        .map(p -> p.getNameAsString()).orElse("");
                Path dir = f.getParent();
                if (!pkg.isEmpty()) {
                    String[] parts = pkg.split("\\.");
                    Path d = dir;
                    for (int i = parts.length - 1; i >= 0 && d != null; i--) {
                        if (!d.getFileName().toString().equals(parts[i])) { d = null; break; }
                        d = d.getParent();
                    }
                    if (d != null) sourceRoots.add(d);
                } else {
                    sourceRoots.add(dir);
                }
            });
        }

        // 符号解析器:JDK 反射 + 源码根 + 可选 jar classpath
        CombinedTypeSolver solver = new CombinedTypeSolver(new ReflectionTypeSolver(false));
        for (Path sr : sourceRoots) solver.add(new JavaParserTypeSolver(sr));
        int jarCount = 0;
        if (classpath != null && !classpath.isBlank()) {
            for (String jar : splitClasspath(classpath)) {
                Path jp = Paths.get(jar.trim());
                if (Files.isRegularFile(jp) && jar.toLowerCase().endsWith(".jar")) {
                    try {
                        solver.add(new JarTypeSolver(jp));
                        jarCount++;
                    } catch (Exception ex) {
                        System.err.println("跳过无法加载的 jar: " + jp + " (" + ex.getMessage() + ")");
                    }
                }
            }
        }
        JavaSymbolSolver symbolSolver = new JavaSymbolSolver(solver);
        units.values().forEach(symbolSolver::inject);

        NodeDto tree = buildTree();
        resolveImports();
        resolveInheritsAndCalls();

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("schema_version", 1);
        Map<String, Object> project = new LinkedHashMap<>();
        project.put("name", root.getFileName().toString());
        project.put("root", root.toString());
        project.put("language", "java");
        project.put("analyzed_at",
                OffsetDateTime.now().format(DateTimeFormatter.ISO_OFFSET_DATE_TIME));
        if (jarCount > 0) project.put("classpath_jars", jarCount);
        Map<String, Integer> stats = new LinkedHashMap<>();
        stats.put("files", units.size());
        stats.put("nodes", nodeCount);
        stats.put("edges", edges.size());
        project.put("stats", stats);
        result.put("project", project);
        result.put("tree", tree);
        result.put("edges", new ArrayList<>(edges.values()));
        result.put("position_index", positionIndex);
        result.put("file_hashes", computeFileHashes(javaFiles));
        Map<String, Object> ai = new LinkedHashMap<>();
        ai.put("overview_md", null);
        ai.put("entries", new ArrayList<>());
        ai.put("annotations", new LinkedHashMap<>());
        result.put("ai", ai);

        Gson gson = new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
        Files.createDirectories(output.toAbsolutePath().getParent());
        Files.writeString(output, gson.toJson(result), StandardCharsets.UTF_8);
        System.out.println("完成: " + units.size() + " 个文件, " + nodeCount
                + " 个节点, " + edges.size() + " 条边"
                + (jarCount > 0 ? (", classpath jars=" + jarCount) : "")
                + " -> " + output);
    }

    static List<String> splitClasspath(String classpath) {
        List<String> out = new ArrayList<>();
        // 同时接受 ; 与 :
        StringBuilder cur = new StringBuilder();
        for (int i = 0; i < classpath.length(); i++) {
            char c = classpath.charAt(i);
            // Windows 盘符 C:\... 中的冒号不拆
            if (c == ';') {
                if (cur.length() > 0) { out.add(cur.toString()); cur.setLength(0); }
            } else if (c == ':' && !(cur.length() == 1 && Character.isLetter(cur.charAt(0)))) {
                if (cur.length() > 0) { out.add(cur.toString()); cur.setLength(0); }
            } else {
                cur.append(c);
            }
        }
        if (cur.length() > 0) out.add(cur.toString());
        return out;
    }

    Map<String, String> computeFileHashes(List<Path> files) {
        Map<String, String> map = new LinkedHashMap<>();
        for (Path f : files) {
            try {
                var st = Files.getLastModifiedTime(f);
                long size = Files.size(f);
                map.put(rel(f), st.toMillis() * 1_000_000L + ":" + size);
            } catch (IOException ignored) { }
        }
        return map;
    }

    void collectJavaFiles(Path dir, List<Path> out) throws IOException {
        try (DirectoryStream<Path> ds = Files.newDirectoryStream(dir)) {
            List<Path> sorted = new ArrayList<>();
            ds.forEach(sorted::add);
            sorted.sort(Comparator.comparing(p -> p.getFileName().toString().toLowerCase()));
            for (Path p : sorted) {
                String name = p.getFileName().toString();
                if (Files.isDirectory(p)) {
                    if (!SKIP_DIRS.contains(name) && !name.startsWith(".")) collectJavaFiles(p, out);
                } else if (name.endsWith(".java") && !name.equals("package-info.java")
                        && !name.equals("module-info.java")) {
                    out.add(p);
                }
            }
        }
    }

    String rel(Path f) {
        return root.relativize(f).toString().replace('\\', '/');
    }

    // ---------- 结构树 ----------

    NodeDto buildTree() {
        NodeDto rootNode = new NodeDto("root", "project", root.getFileName().toString(), "");
        Map<String, NodeDto> dirNodes = new HashMap<>();
        dirNodes.put("", rootNode);

        for (Map.Entry<String, CompilationUnit> e : units.entrySet()) {
            String relPath = e.getKey();
            CompilationUnit cu = e.getValue();
            NodeDto parent = dirNodeFor(parentOf(relPath), dirNodes);
            String fileName = relPath.contains("/")
                    ? relPath.substring(relPath.lastIndexOf('/') + 1) : relPath;
            NodeDto module = new NodeDto(relPath, "module", fileName, relPath);
            module.start_line = 1;
            module.end_line = cu.getRange().map(r -> r.end.line).orElse(null);
            parent.children.add(module);
            nodeCount++;

            List<PosEntry> index = new ArrayList<>();
            String pkg = cu.getPackageDeclaration().map(p -> p.getNameAsString()).orElse("");
            for (TypeDeclaration<?> td : cu.getTypes()) {
                collectType(relPath, pkg, td, module, "", index);
            }
            index.sort(Comparator.<PosEntry>comparingInt(p -> p.start)
                    .thenComparing(p -> -p.end));
            positionIndex.put(relPath, index);
        }
        return rootNode;
    }

    String parentOf(String relPath) {
        return relPath.contains("/") ? relPath.substring(0, relPath.lastIndexOf('/')) : "";
    }

    NodeDto dirNodeFor(String relDir, Map<String, NodeDto> dirNodes) {
        NodeDto exist = dirNodes.get(relDir);
        if (exist != null) return exist;
        NodeDto parent = dirNodeFor(parentOf(relDir), dirNodes);
        String name = relDir.contains("/") ? relDir.substring(relDir.lastIndexOf('/') + 1) : relDir;
        NodeDto node = new NodeDto(relDir, "package", name, relDir);
        parent.children.add(node);
        dirNodes.put(relDir, node);
        nodeCount++;
        return node;
    }

    void collectType(String relPath, String pkg, TypeDeclaration<?> td,
                     NodeDto parent, String qualPrefix, List<PosEntry> index) {
        String simple = td.getNameAsString();
        String qual = qualPrefix.isEmpty() ? simple : qualPrefix + "." + simple;
        String id = relPath + "::" + qual;
        NodeDto node = new NodeDto(id, "class", simple, relPath);
        td.getRange().ifPresent(r -> { node.start_line = r.begin.line; node.end_line = r.end.line; });
        node.docstring = td.getJavadocComment()
                .map(c -> c.getContent().replaceAll("(?m)^\\s*\\*\\s?", "").trim()).orElse(null);
        parent.children.add(node);
        nodeCount++;
        if (node.start_line != null) index.add(new PosEntry(node.start_line, node.end_line, id));

        String fqn = pkg.isEmpty() ? qual : pkg + "." + qual;
        typeToClassId.put(fqn, id);
        typeToModule.put(fqn, relPath);
        // 内部类的二进制名(Outer$Inner)也登记,提升解析命中率
        typeToClassId.putIfAbsent(fqn.replace('.', '$'), id);

        for (BodyDeclaration<?> member : td.getMembers()) {
            if (member instanceof TypeDeclaration<?> nested) {
                collectType(relPath, pkg, nested, node, qual, index);
            } else if (member instanceof CallableDeclaration<?> callable) {
                collectCallable(relPath, qual, callable, node, index);
            }
        }
    }

    void collectCallable(String relPath, String classQual, CallableDeclaration<?> cd,
                         NodeDto parent, List<PosEntry> index) {
        String sig = cd.getSignature().asString();     // 如 foo(int, String)
        String id = relPath + "::" + classQual + "." + sig;
        NodeDto node = new NodeDto(id, "function", cd.getNameAsString(), relPath);
        cd.getRange().ifPresent(r -> { node.start_line = r.begin.line; node.end_line = r.end.line; });
        node.signature = cd.getDeclarationAsString(false, false, true);
        node.docstring = cd.getJavadocComment()
                .map(c -> c.getContent().replaceAll("(?m)^\\s*\\*\\s?", "").trim()).orElse(null);
        parent.children.add(node);
        nodeCount++;
        if (node.start_line != null) index.add(new PosEntry(node.start_line, node.end_line, id));

        // 全限定签名 -> 节点 id(调用边解析用)
        try {
            String qsig;
            if (cd instanceof MethodDeclaration md) qsig = md.resolve().getQualifiedSignature();
            else qsig = ((ConstructorDeclaration) cd).resolve().getQualifiedSignature();
            methodSigToId.put(qsig, id);
        } catch (Throwable ignored) { /* 解析失败则该方法收不到精确调用边 */ }
    }

    // ---------- 边 ----------

    void resolveImports() {
        for (Map.Entry<String, CompilationUnit> e : units.entrySet()) {
            for (ImportDeclaration imp : e.getValue().getImports()) {
                if (imp.isAsterisk()) continue;
                String name = imp.getNameAsString();
                // 静态导入 a.b.C.member -> 去掉最后一段再查类型
                String target = typeToModule.get(name);
                if (target == null && imp.isStatic() && name.contains(".")) {
                    target = typeToModule.get(name.substring(0, name.lastIndexOf('.')));
                }
                if (target != null && !target.equals(e.getKey())) {
                    addEdge(e.getKey(), target, "import");
                }
            }
        }
    }

    void resolveInheritsAndCalls() {
        for (Map.Entry<String, CompilationUnit> e : units.entrySet()) {
            String relPath = e.getKey();
            CompilationUnit cu = e.getValue();

            cu.findAll(ClassOrInterfaceDeclaration.class).forEach(cls -> {
                String childId = classIdOf(relPath, cls);
                if (childId == null) return;
                cls.getExtendedTypes().forEach(t -> linkInherit(childId, t));
                cls.getImplementedTypes().forEach(t -> linkInherit(childId, t));
            });

            cu.findAll(MethodCallExpr.class).forEach(call -> {
                try {
                    String qsig = call.resolve().getQualifiedSignature();
                    String targetId = methodSigToId.get(qsig);
                    if (targetId != null) {
                        String src = enclosingId(relPath, call);
                        if (src != null && !src.equals(targetId)) addEdge(src, targetId, "call");
                    }
                } catch (Throwable ignored) { /* 无法解析的调用直接丢弃,不出假边 */ }
            });

            cu.findAll(ObjectCreationExpr.class).forEach(nw -> {
                try {
                    var ctor = nw.resolve();
                    String targetId = methodSigToId.get(ctor.getQualifiedSignature());
                    if (targetId == null) {
                        targetId = typeToClassId.get(ctor.declaringType().getQualifiedName());
                    }
                    if (targetId != null) {
                        String src = enclosingId(relPath, nw);
                        if (src != null && !src.equals(targetId)) addEdge(src, targetId, "call");
                    }
                } catch (Throwable ignored) { }
            });
        }
    }

    void linkInherit(String childId, com.github.javaparser.ast.type.ClassOrInterfaceType t) {
        try {
            String qn = t.resolve().asReferenceType().getQualifiedName();
            String baseId = typeToClassId.get(qn);
            if (baseId != null && !baseId.equals(childId)) addEdge(childId, baseId, "inherit");
        } catch (Throwable ignored) { }
    }

    String classIdOf(String relPath, TypeDeclaration<?> td) {
        try {
            return typeToClassId.get(td.resolve().getQualifiedName());
        } catch (Throwable ex) {
            return null;
        }
    }

    /** 调用点所在的最近函数节点 id;不在函数内则退回类/文件节点。 */
    String enclosingId(String relPath, Node n) {
        Optional<CallableDeclaration> callable = n.findAncestor(CallableDeclaration.class);
        if (callable.isPresent()) {
            CallableDeclaration<?> cd = callable.get();
            Optional<TypeDeclaration> owner = cd.findAncestor(TypeDeclaration.class);
            if (owner.isPresent()) {
                String classId = classIdOf(relPath, owner.get());
                if (classId != null) {
                    String qual = classId.substring(classId.indexOf("::") + 2);
                    return relPath + "::" + qual + "." + cd.getSignature().asString();
                }
            }
        }
        Optional<TypeDeclaration> type = n.findAncestor(TypeDeclaration.class);
        if (type.isPresent()) {
            String classId = classIdOf(relPath, type.get());
            if (classId != null) return classId;
        }
        return relPath;
    }

    void addEdge(String source, String target, String type) {
        String key = source + "|" + target + "|" + type;
        EdgeDto ex = edges.get(key);
        if (ex != null) ex.weight++;
        else edges.put(key, new EdgeDto(source, target, type));
    }
}

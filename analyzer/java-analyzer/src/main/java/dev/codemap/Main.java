package dev.codemap;

import com.github.javaparser.JavaParser;
import com.github.javaparser.ParserConfiguration;
import com.github.javaparser.ast.CompilationUnit;
import com.github.javaparser.ast.ImportDeclaration;
import com.github.javaparser.ast.Node;
import com.github.javaparser.ast.body.*;
import com.github.javaparser.ast.expr.AnnotationExpr;
import com.github.javaparser.ast.expr.ArrayInitializerExpr;
import com.github.javaparser.ast.expr.ClassExpr;
import com.github.javaparser.ast.expr.Expression;
import com.github.javaparser.ast.expr.MethodCallExpr;
import com.github.javaparser.ast.expr.MethodReferenceExpr;
import com.github.javaparser.ast.expr.NameExpr;
import com.github.javaparser.ast.expr.NormalAnnotationExpr;
import com.github.javaparser.ast.expr.ObjectCreationExpr;
import com.github.javaparser.ast.expr.SingleMemberAnnotationExpr;
import com.github.javaparser.ast.expr.StringLiteralExpr;
import com.github.javaparser.ast.expr.TypeExpr;
import com.github.javaparser.ast.type.ClassOrInterfaceType;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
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
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicInteger;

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
        String role;                       // v4: "data" = 核心数据对象
        List<Map<String, String>> fields;  // v4: 数据对象字段清单 [{name, type}]
        List<NodeDto> children = new ArrayList<>();

        NodeDto(String id, String kind, String name, String path) {
            this.id = id; this.kind = kind; this.name = name; this.path = path;
        }
    }

    static class EdgeDto {
        String source, target, type;
        int weight = 1;
        List<Integer> lines;  // 调用点行号(去重升序,上限 MAX_EDGE_LINES),无则不输出
        String via;           // v4: 框架隐形边标注 di|task|event|mq|factory
        String confidence;    // 框架边为 heuristic,普通边不输出(默认 certain)
        List<String> symbols; // v5: import 边具体导入的符号名,无则不输出
        // import 边:导入符号在 source 文件内的使用点行号(不含 import 语句行),
        // 与 Python 分析器的 ref_lines 对等,支撑"仅导入未检出调用"的人工追查
        List<Integer> ref_lines;
        EdgeDto(String s, String t, String ty) { source = s; target = t; type = ty; }
    }

    static final int MAX_EDGE_LINES = 20;
    static final int MAX_EDGE_SYMBOLS = 30;
    static final int MAX_NODE_FIELDS = 40;

    static class PosEntry {
        int start, end;
        String node;
        PosEntry(int s, int e, String n) { start = s; end = e; node = n; }
    }

    static class EntryDto {
        String kind, method, path, node;
        EntryDto(String k, String m, String p, String n) { kind = k; method = m; path = p; node = n; }
    }

    // ---------- 全局状态 ----------

    Path root;
    final Map<String, CompilationUnit> units = new LinkedHashMap<>();     // rel -> CU
    final Map<String, String> typeToClassId = new HashMap<>();            // 全限定类型名 -> 类节点 id
    final Map<String, String> simpleToClassId = new HashMap<>();          // 简单类名 -> 类节点 id(DI 解析用)
    final Map<String, String> typeToModule = new HashMap<>();             // 全限定类型名 -> 文件 rel
    final Map<String, String> methodSigToId = new HashMap<>();            // 全限定方法签名 -> 函数节点 id
    final Map<String, EdgeDto> edges = new LinkedHashMap<>();
    final Map<String, List<PosEntry>> positionIndex = new LinkedHashMap<>();
    final List<EntryDto> entrypoints = new ArrayList<>();
    final Set<String> allNodeIds = new HashSet<>();
    final Set<String> functionNodeIds = new HashSet<>();  // 类引用逃逸只在方法体内检测
    /** 增量模式下需要重新符号解析的文件;null 表示全量 */
    Set<String> dirtyFiles = null;
    /** 分片模式(--only-file):只分析清单内文件;null 表示全量 */
    Set<String> shardFiles = null;
    int nodeCount = 0;
    /** 单文件符号求解预算(纳秒),超时后该文件剩余 resolve 降级跳过 */
    final long fileBudgetNs = Long.parseLong(
            System.getenv().getOrDefault("CODEMAP_FILE_BUDGET_MS", "10000")) * 1_000_000L;
    long currentFileDeadline = Long.MAX_VALUE;
    int budgetSkippedFiles = 0;

    public static void main(String[] args) throws IOException {
        List<String> positional = new ArrayList<>();
        String oldJson = null;
        String onlyFile = null;
        for (int i = 0; i < args.length; i++) {
            if ("--incremental".equals(args[i]) && i + 1 < args.length) {
                oldJson = args[++i];
            } else if ("--only-file".equals(args[i]) && i + 1 < args.length) {
                onlyFile = args[++i];
            } else {
                positional.add(args[i]);
            }
        }
        if (positional.size() < 2) {
            System.err.println("用法: java -jar java-analyzer.jar <项目根目录> <输出json> [classpath] [--incremental <旧analysis.json>] [--only-file <相对路径清单文件>]");
            System.err.println("  classpath: 可选,用系统路径分隔符分隔的 jar 列表");
            System.err.println("  --only-file: 大项目分片模式,只分析清单内文件(每行一个 / 相对路径)");
            System.exit(1);
        }
        String classpath = positional.size() >= 3 ? positional.get(2) : "";
        Main m = new Main();
        if (onlyFile != null) {
            m.shardFiles = new HashSet<>();
            for (String line : Files.readAllLines(Paths.get(onlyFile), StandardCharsets.UTF_8)) {
                if (!line.isBlank()) m.shardFiles.add(line.trim().replace('\\', '/'));
            }
        }
        m.run(Paths.get(positional.get(0)).toAbsolutePath().normalize(),
                Paths.get(positional.get(1)), classpath, oldJson);
    }

    void run(Path projectRoot, Path output, String classpath, String oldJsonPath) throws IOException {
        this.root = projectRoot;

        List<Path> allFiles = new ArrayList<>();
        collectJavaFiles(root, allFiles);

        // 分片模式:只 parse/分析清单内文件;分片外文件做零解析的轻量类型登记,
        // 让 import 边与"跨分片调用降级类级边"仍能命中(见 registerLightweight)
        List<Path> javaFiles = allFiles;
        if (shardFiles != null) {
            javaFiles = new ArrayList<>();
            for (Path f : allFiles) {
                if (shardFiles.contains(rel(f))) javaFiles.add(f);
                else registerLightweight(f);
            }
        }

        // 增量模式:读取旧结果,算出 变更+新增+受影响(直接依赖方) 的脏文件集
        JsonObject old = null;
        if (oldJsonPath != null && Files.isRegularFile(Paths.get(oldJsonPath))) {
            try {
                old = JsonParser.parseString(
                        Files.readString(Paths.get(oldJsonPath), StandardCharsets.UTF_8)).getAsJsonObject();
            } catch (Exception ex) {
                System.err.println("旧 analysis.json 读取失败,退回全量: " + ex.getMessage());
            }
        }
        if (old != null && old.has("file_hashes") && old.has("method_sig_map")) {
            Map<String, String> newHashes = computeFileHashes(javaFiles);
            JsonObject oldHashes = old.getAsJsonObject("file_hashes");
            Set<String> changed = new HashSet<>();
            for (Map.Entry<String, String> e : newHashes.entrySet()) {
                JsonElement oh = oldHashes.get(e.getKey());
                if (oh == null || !oh.getAsString().equals(e.getValue())) changed.add(e.getKey());
            }
            // 直接依赖方(旧 import 边指向变更文件的源文件)也重解析,吸收签名变化
            Set<String> dirty = new HashSet<>(changed);
            if (old.has("edges")) {
                for (JsonElement el : old.getAsJsonArray("edges")) {
                    JsonObject edge = el.getAsJsonObject();
                    if (!"import".equals(edge.get("type").getAsString())) continue;
                    String tgtFile = fileOfId(edge.get("target").getAsString());
                    if (changed.contains(tgtFile)) dirty.add(fileOfId(edge.get("source").getAsString()));
                }
            }
            this.dirtyFiles = dirty;
        } else if (oldJsonPath != null) {
            old = null; // 旧格式缺 method_sig_map,无法增量
        }

        // 第一遍:普通解析,拿包名推断源码根(处理 src/main/java 等布局)。
        // 文件级并行:JavaParser 实例线程私有,结果收 ConcurrentHashMap 再按序放回
        Set<Path> sourceRoots = ConcurrentHashMap.newKeySet();
        Map<String, CompilationUnit> parsedMap = new ConcurrentHashMap<>();
        AtomicInteger parsedCount = new AtomicInteger();
        int totalToParse = javaFiles.size();
        ThreadLocal<JavaParser> parserTl = ThreadLocal.withInitial(() ->
                new JavaParser(new ParserConfiguration()
                        .setLanguageLevel(ParserConfiguration.LanguageLevel.BLEEDING_EDGE)
                        .setCharacterEncoding(StandardCharsets.UTF_8)));
        javaFiles.parallelStream().forEach(f -> {
            int n = parsedCount.incrementAndGet();
            if (n % 200 == 0) {
                System.out.println("PROGRESS " + (int) (40.0 * n / Math.max(totalToParse, 1))
                        + " 解析文件 " + n + "/" + totalToParse);
            }
            try {
                parserTl.get().parse(f).getResult().ifPresent(cu -> {
                    parsedMap.put(rel(f), cu);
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
            } catch (IOException ignored) { /* 读不了的文件跳过 */ }
        });
        for (Path f : javaFiles) {
            CompilationUnit cu = parsedMap.get(rel(f));
            if (cu != null) units.put(rel(f), cu);
        }

        // 分片模式:分片外文件不 parse,按标准 Maven 布局从路径补源码根,跨分片类型仍可求解
        if (shardFiles != null) {
            for (Path f : allFiles) {
                Path sr = standardSourceRoot(f);
                if (sr != null) sourceRoots.add(sr);
            }
        }

        // 符号解析器:JDK 反射 + 源码根 + 生成源(target/generated-sources,只作求解依据
        // 不入图,thrift/protobuf/ANTLR 生成类可解析)+ 可选 jar classpath
        System.out.println("PROGRESS 42 构建符号解析器…");
        CombinedTypeSolver solver = new CombinedTypeSolver(new ReflectionTypeSolver(false));
        for (Path sr : sourceRoots) solver.add(new JavaParserTypeSolver(sr));
        for (Path gen : collectGeneratedSourceRoots(root)) {
            try {
                solver.add(new JavaParserTypeSolver(gen));
            } catch (Exception ignored) { }
        }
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

        // 增量:未变文件的 全限定签名->节点id 直接复用旧表(避免逐方法 resolve,这是最耗时的一步)
        if (dirtyFiles != null && old != null) {
            JsonObject oldSigMap = old.getAsJsonObject("method_sig_map");
            for (Map.Entry<String, JsonElement> e : oldSigMap.entrySet()) {
                String id = e.getValue().getAsString();
                if (!dirtyFiles.contains(fileOfId(id)) && allNodeIds.contains(id)) {
                    methodSigToId.putIfAbsent(e.getKey(), id);
                }
            }
        }

        resolveImports();
        resolveInheritsAndCalls();
        resolveFrameworkEdges();

        // 增量:未变文件贡献的 call/inherit 边直接复用(两端节点仍存在才保留,清理悬空边)
        if (dirtyFiles != null && old != null && old.has("edges")) {
            for (JsonElement el : old.getAsJsonArray("edges")) {
                JsonObject edge = el.getAsJsonObject();
                String type = edge.get("type").getAsString();
                if ("import".equals(type)) continue; // import 边已全量重算
                String src = edge.get("source").getAsString();
                String tgt = edge.get("target").getAsString();
                if (dirtyFiles.contains(fileOfId(src))) continue;
                if (!allNodeIds.contains(src) || !allNodeIds.contains(tgt)) continue;
                String key = src + "|" + tgt + "|" + type;
                if (!edges.containsKey(key)) {
                    EdgeDto dto = new EdgeDto(src, tgt, type);
                    dto.weight = edge.get("weight").getAsInt();
                    if (edge.has("via") && !edge.get("via").isJsonNull()) dto.via = edge.get("via").getAsString();
                    if (edge.has("confidence") && !edge.get("confidence").isJsonNull())
                        dto.confidence = edge.get("confidence").getAsString();
                    if (edge.has("lines") && edge.get("lines").isJsonArray()) {
                        dto.lines = new ArrayList<>();
                        for (JsonElement ln : edge.getAsJsonArray("lines")) dto.lines.add(ln.getAsInt());
                    }
                    edges.put(key, dto);
                }
            }
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("schema_version", 5);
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
        if (budgetSkippedFiles > 0) stats.put("budget_skipped_files", budgetSkippedFiles);
        project.put("stats", stats);
        result.put("project", project);
        result.put("tree", tree);
        result.put("edges", new ArrayList<>(edges.values()));
        result.put("position_index", positionIndex);
        result.put("file_hashes", computeFileHashes(javaFiles));
        entrypoints.sort(Comparator.<EntryDto, String>comparing(x -> x.kind)
                .thenComparing(x -> x.path).thenComparing(x -> x.node));
        result.put("entrypoints", entrypoints);
        result.put("method_sig_map", methodSigToId);
        Map<String, Object> ai = new LinkedHashMap<>();
        ai.put("overview_md", null);
        ai.put("entries", new ArrayList<>());
        ai.put("annotations", new LinkedHashMap<>());
        result.put("ai", ai);

        Gson gson = new GsonBuilder().disableHtmlEscaping().serializeNulls().create();
        Files.createDirectories(output.toAbsolutePath().getParent());
        Files.writeString(output, gson.toJson(result), StandardCharsets.UTF_8);
        System.out.println("完成: " + units.size() + " 个文件, " + nodeCount
                + " 个节点, " + edges.size() + " 条边, " + entrypoints.size() + " 个入口"
                + (jarCount > 0 ? (", classpath jars=" + jarCount) : "")
                + (dirtyFiles != null ? (", 增量重解析 " + dirtyFiles.size() + "/" + units.size() + " 文件") : "")
                + (shardFiles != null ? (", 分片模式 " + units.size() + "/" + shardFiles.size() + " 文件") : "")
                + (budgetSkippedFiles > 0 ? (", " + budgetSkippedFiles + " 个文件超单文件预算已降级") : "")
                + " -> " + output);
    }

    static String fileOfId(String id) {
        int i = id.indexOf("::");
        return i >= 0 ? id.substring(0, i) : id;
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
                // 纳秒精度,与 Python 侧 store.compute_file_hashes 的 st_mtime_ns:size 完全一致
                long ns = Files.getLastModifiedTime(f).to(java.util.concurrent.TimeUnit.NANOSECONDS);
                long size = Files.size(f);
                map.put(rel(f), ns + ":" + size);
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

    // ---------- 分片模式辅助 ----------

    static final String[] SRC_MARKERS = {"src/main/java/", "src/test/java/", "src/gen/java/", "src/java/"};

    /** 标准 Maven/Gradle 布局下,返回文件所属源码根(绝对路径);非标准布局返回 null。 */
    Path standardSourceRoot(Path f) {
        String rel = rel(f);
        for (String marker : SRC_MARKERS) {
            int i = rel.indexOf(marker);
            if (i == 0 || (i > 0 && rel.charAt(i - 1) == '/')) {
                return root.resolve(rel.substring(0, i + marker.length() - 1));
            }
        }
        return null;
    }

    /**
     * 分片外文件的零解析登记:按标准布局从路径推出顶层类 FQN,填充
     * typeToClassId/typeToModule/simpleToClassId。类节点 id 与目标分片
     * buildTree 生成的顶层类 id(relPath::Simple)一致,合并后即可对上。
     * 跨分片方法级调用查不到签名时降级为指向该类的类级边(见 resolveInheritsAndCalls)。
     */
    void registerLightweight(Path f) {
        String rel = rel(f);
        for (String marker : SRC_MARKERS) {
            int i = rel.indexOf(marker);
            if (i != 0 && (i <= 0 || rel.charAt(i - 1) != '/')) continue;
            String pkgPath = rel.substring(i + marker.length());
            if (!pkgPath.endsWith(".java")) return;
            String fqn = pkgPath.substring(0, pkgPath.length() - 5).replace('/', '.');
            String simple = fqn.contains(".") ? fqn.substring(fqn.lastIndexOf('.') + 1) : fqn;
            String classId = rel + "::" + simple;
            typeToClassId.putIfAbsent(fqn, classId);
            typeToClassId.putIfAbsent(fqn.replace('.', '$'), classId);
            typeToModule.putIfAbsent(fqn, rel);
            simpleToClassId.putIfAbsent(simple, classId);
            return;
        }
    }

    /** 收集 target/generated-sources、build/generated 下的生成源目录(深度 ≤2 的子目录)。 */
    static List<Path> collectGeneratedSourceRoots(Path root) {
        List<Path> out = new ArrayList<>();
        Deque<Path> stack = new ArrayDeque<>();
        stack.push(root);
        while (!stack.isEmpty()) {
            Path dir = stack.pop();
            try (DirectoryStream<Path> ds = Files.newDirectoryStream(dir)) {
                for (Path p : ds) {
                    if (!Files.isDirectory(p)) continue;
                    String name = p.getFileName().toString();
                    if (name.startsWith(".") || name.equals("node_modules")) continue;
                    if (name.equals("target") || name.equals("build")) {
                        for (String genName : new String[]{"generated-sources", "generated", "generated-test-sources"}) {
                            Path gen = p.resolve(genName);
                            if (!Files.isDirectory(gen)) continue;
                            // generated-sources 下常见 thrift/、protobuf/java/、annotations/ 等一到两层
                            out.add(gen);
                            try (DirectoryStream<Path> gs = Files.newDirectoryStream(gen)) {
                                for (Path g1 : gs) {
                                    if (!Files.isDirectory(g1)) continue;
                                    out.add(g1);
                                    try (DirectoryStream<Path> gs2 = Files.newDirectoryStream(g1)) {
                                        for (Path g2 : gs2) if (Files.isDirectory(g2)) out.add(g2);
                                    } catch (IOException ignored) { }
                                }
                            } catch (IOException ignored) { }
                        }
                    } else if (!SKIP_DIRS.contains(name)) {
                        stack.push(p);
                    }
                }
            } catch (IOException ignored) { }
        }
        return out;
    }

    // ---------- 结构树 ----------

    NodeDto buildTree() {
        NodeDto rootNode = new NodeDto("root", "project", root.getFileName().toString(), "");
        allNodeIds.add("root");
        Map<String, NodeDto> dirNodes = new HashMap<>();
        dirNodes.put("", rootNode);

        for (Map.Entry<String, CompilationUnit> e : units.entrySet()) {
            String relPath = e.getKey();
            CompilationUnit cu = e.getValue();
            currentFileDeadline = System.nanoTime() + fileBudgetNs;
            NodeDto parent = dirNodeFor(parentOf(relPath), dirNodes);
            String fileName = relPath.contains("/")
                    ? relPath.substring(relPath.lastIndexOf('/') + 1) : relPath;
            NodeDto module = new NodeDto(relPath, "module", fileName, relPath);
            module.start_line = 1;
            module.end_line = cu.getRange().map(r -> r.end.line).orElse(null);
            parent.children.add(module);
            allNodeIds.add(relPath);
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
        allNodeIds.add(relDir);
        nodeCount++;
        return node;
    }

    // ---------- Spring 入口识别(纯语法) ----------

    static final Map<String, String> MAPPING_ANN = Map.of(
            "GetMapping", "GET", "PostMapping", "POST", "PutMapping", "PUT",
            "DeleteMapping", "DELETE", "PatchMapping", "PATCH", "RequestMapping", "ANY");

    /** 从映射注解中取路径:@X("/a")、@X(value="/a")、@X(path="/a")、@X({"/a","/b"}) 取首个。 */
    static String annotationPath(AnnotationExpr a) {
        if (a == null) return "";
        Expression value = null;
        if (a instanceof SingleMemberAnnotationExpr sm) {
            value = sm.getMemberValue();
        } else if (a instanceof NormalAnnotationExpr na) {
            for (var pair : na.getPairs()) {
                String n = pair.getNameAsString();
                if (n.equals("value") || n.equals("path")) { value = pair.getValue(); break; }
            }
        }
        if (value instanceof ArrayInitializerExpr arr && !arr.getValues().isEmpty()) {
            value = arr.getValues().get(0);
        }
        if (value instanceof StringLiteralExpr s) return s.getValue();
        return "";
    }

    static String joinPaths(String base, String sub) {
        String p = (base + (sub.startsWith("/") || base.endsWith("/") || sub.isEmpty() ? "" : "/") + sub);
        if (p.isEmpty()) p = "/";
        if (!p.startsWith("/")) p = "/" + p;
        return p.replaceAll("//+", "/");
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
        detectDataObject(td, node);
        parent.children.add(node);
        allNodeIds.add(id);
        nodeCount++;
        if (node.start_line != null) index.add(new PosEntry(node.start_line, node.end_line, id));

        String fqn = pkg.isEmpty() ? qual : pkg + "." + qual;
        typeToClassId.put(fqn, id);
        simpleToClassId.putIfAbsent(simple, id);
        typeToModule.put(fqn, relPath);
        // 内部类的二进制名(Outer$Inner)也登记,提升解析命中率
        typeToClassId.putIfAbsent(fqn.replace('.', '$'), id);

        // Spring 控制器:类级 @RequestMapping 作为方法路径前缀
        String basePath = annotationPath(td.getAnnotationByName("RequestMapping").orElse(null));

        // StarRocks 风格入口启发式(纯语法):
        // 1) thrift RPC 服务:实现 X.Iface 的类,其 public 实例方法是 RPC 入口;
        // 2) 自研 HTTP Action:父类简单名以 Action 结尾且类内有 execute* 方法;
        // 3) Hive UDF 插件:继承 GenericUDF/UDF 系基类,evaluate/process 由 Hive 引擎反射调用
        String rpcService = null;
        boolean actionBase = false;
        boolean udfBase = false;
        if (td instanceof ClassOrInterfaceDeclaration cls && !cls.isInterface()) {
            for (ClassOrInterfaceType t : cls.getImplementedTypes()) {
                if (t.getNameAsString().equals("Iface")) {
                    rpcService = t.getScope().map(ClassOrInterfaceType::getNameAsString).orElse(simple);
                }
            }
            boolean extendsAction = cls.getExtendedTypes().stream()
                    .anyMatch(t -> t.getNameAsString().endsWith("Action"));
            boolean hasExecute = td.getMethods().stream()
                    .anyMatch(m -> m.getNameAsString().startsWith("execute") && m.isPublic());
            actionBase = extendsAction && hasExecute;
            udfBase = cls.getExtendedTypes().stream()
                    .anyMatch(t -> UDF_BASE_TYPES.contains(t.getNameAsString()));
        }

        for (BodyDeclaration<?> member : td.getMembers()) {
            if (member instanceof TypeDeclaration<?> nested) {
                collectType(relPath, pkg, nested, node, qual, index);
            } else if (member instanceof CallableDeclaration<?> callable) {
                collectCallable(relPath, qual, callable, node, index, basePath, rpcService, actionBase,
                        udfBase);
            }
        }
    }

    /** Hive UDF 系基类简单名(GenericUDF=标量、GenericUDTF=表、GenericUDAFEvaluator=聚合) */
    static final Set<String> UDF_BASE_TYPES = Set.of(
            "GenericUDF", "UDF", "GenericUDTF", "GenericUDAFEvaluator", "UDAF");
    /** Hive 引擎反射调用的 UDF 入口方法名 */
    static final Set<String> UDF_ENTRY_METHODS = Set.of("evaluate", "process");

    // ---------- 数据对象识别(schema v4) ----------

    static final Set<String> DATA_ANNOTATIONS = Set.of(
            "Entity", "Table", "Document", "Embeddable", "MappedSuperclass", "Value", "Data");
    static final Set<String> ACCESSOR_PREFIXES = Set.of("get", "set", "is", "with");
    static final Set<String> POJO_ALLOWED_METHODS = Set.of(
            "equals", "hashCode", "toString", "builder", "canEqual", "compareTo", "clone");

    /**
     * 判断类型是否为核心数据对象并提取字段:
     * record / JPA·Lombok 注解(@Entity/@Data 等)为强信号;
     * 否则按 POJO 启发式:至少 2 个实例字段,且所有方法都是访问器或 equals/hashCode 类。
     */
    void detectDataObject(TypeDeclaration<?> td, NodeDto node) {
        List<Map<String, String>> fields = new ArrayList<>();
        if (td instanceof RecordDeclaration rd) {
            rd.getParameters().forEach(p -> {
                if (fields.size() < MAX_NODE_FIELDS) {
                    fields.add(Map.of("name", p.getNameAsString(), "type", p.getTypeAsString()));
                }
            });
            node.role = "data";
            node.fields = fields;
            return;
        }
        if (!(td instanceof ClassOrInterfaceDeclaration cls) || cls.isInterface()) return;

        for (FieldDeclaration fd : cls.getFields()) {
            if (fd.isStatic()) continue;
            fd.getVariables().forEach(v -> {
                if (fields.size() < MAX_NODE_FIELDS) {
                    fields.add(Map.of("name", v.getNameAsString(), "type", v.getTypeAsString()));
                }
            });
        }

        boolean annotated = cls.getAnnotations().stream()
                .anyMatch(a -> DATA_ANNOTATIONS.contains(a.getNameAsString()));
        if (annotated && !fields.isEmpty()) {
            node.role = "data";
            node.fields = fields;
            return;
        }

        // POJO 启发式
        if (fields.size() < 2) return;
        List<MethodDeclaration> methods = cls.getMethods();
        boolean allAccessors = methods.stream().allMatch(m -> {
            String n = m.getNameAsString();
            if (POJO_ALLOWED_METHODS.contains(n)) return true;
            return ACCESSOR_PREFIXES.stream().anyMatch(p -> n.startsWith(p) && n.length() > p.length());
        });
        if (allAccessors) {
            node.role = "data";
            node.fields = fields;
        }
    }

    void collectCallable(String relPath, String classQual, CallableDeclaration<?> cd,
                         NodeDto parent, List<PosEntry> index, String basePath,
                         String rpcService, boolean actionBase, boolean udfBase) {
        String sig = cd.getSignature().asString();     // 如 foo(int, String)
        String id = relPath + "::" + classQual + "." + sig;
        NodeDto node = new NodeDto(id, "function", cd.getNameAsString(), relPath);
        cd.getRange().ifPresent(r -> { node.start_line = r.begin.line; node.end_line = r.end.line; });
        node.signature = cd.getDeclarationAsString(false, false, true);
        node.docstring = cd.getJavadocComment()
                .map(c -> c.getContent().replaceAll("(?m)^\\s*\\*\\s?", "").trim()).orElse(null);
        parent.children.add(node);
        allNodeIds.add(id);
        functionNodeIds.add(id);
        nodeCount++;
        if (node.start_line != null) index.add(new PosEntry(node.start_line, node.end_line, id));

        if (cd instanceof MethodDeclaration md) {
            // Spring MVC 映射注解 -> HTTP 入口
            for (AnnotationExpr ann : md.getAnnotations()) {
                String httpMethod = MAPPING_ANN.get(ann.getNameAsString());
                if (httpMethod != null) {
                    entrypoints.add(new EntryDto("http", httpMethod,
                            joinPaths(basePath, annotationPath(ann)), id));
                }
            }
            // public static void main -> 程序入口
            if (md.getNameAsString().equals("main") && md.isStatic() && md.isPublic()) {
                entrypoints.add(new EntryDto("main", "", "java " + classQual, id));
            }
            // Spring @Scheduled 定时任务:运行时由调度器触发、代码内无上游,
            // 与 Python 侧 APScheduler 识别对等,避免看起来像"死代码"
            if (md.getAnnotationByName("Scheduled").isPresent()) {
                entrypoints.add(new EntryDto("main", "",
                        "@Scheduled " + classQual + "." + md.getNameAsString(), id));
            }
            // thrift RPC 服务实现(X.Iface):public 实例方法由 RPC 框架分发触发
            if (rpcService != null && md.isPublic() && !md.isStatic()) {
                entrypoints.add(new EntryDto("rpc", "RPC",
                        rpcService + "." + md.getNameAsString(), id));
            }
            // 自研 HTTP Action(StarRocks BaseAction 系):execute* 方法由 HTTP 服务器分发
            if (actionBase && md.isPublic() && md.getNameAsString().startsWith("execute")) {
                entrypoints.add(new EntryDto("http", "ACTION", classQual, id));
            }
            // Hive UDF 插件:evaluate/process 由 Hive 引擎运行时反射调用,项目内天然无调用方
            if (udfBase && md.isPublic() && !md.isStatic()
                    && UDF_ENTRY_METHODS.contains(md.getNameAsString())) {
                entrypoints.add(new EntryDto("udf", "UDF",
                        classQual + "." + md.getNameAsString(), id));
            }
        }

        // 全限定签名 -> 节点 id(调用边解析用);增量模式下未变文件复用旧表,跳过昂贵的 resolve
        if (dirtyFiles != null && !dirtyFiles.contains(relPath)) return;
        // 单文件预算耗尽:跳过声明 resolve,该文件方法退化为只收类级调用边
        if (System.nanoTime() > currentFileDeadline) return;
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
            // 代码中实际绑定的名字 -> import 边(普通导入=简单类名,静态导入=成员名)
            Map<String, EdgeDto> boundToEdge = new HashMap<>();
            for (ImportDeclaration imp : e.getValue().getImports()) {
                if (imp.isAsterisk()) continue;
                String name = imp.getNameAsString();
                String bound = name.contains(".") ? name.substring(name.lastIndexOf('.') + 1) : name;
                // 静态导入 a.b.C.member -> 去掉最后一段再查类型
                String target = typeToModule.get(name);
                String symbol = bound;
                if (target == null && imp.isStatic() && name.contains(".")) {
                    String owner = name.substring(0, name.lastIndexOf('.'));
                    target = typeToModule.get(owner);
                    // 静态导入带上宿主类,如 Collections.sort
                    String cls = owner.contains(".") ? owner.substring(owner.lastIndexOf('.') + 1) : owner;
                    symbol = cls + "." + symbol;
                }
                if (target != null && !target.equals(e.getKey())) {
                    Integer line = imp.getBegin().map(p -> p.line).orElse(null);
                    addEdge(e.getKey(), target, "import", line, symbol);
                    boundToEdge.put(bound, edges.get(e.getKey() + "|" + target + "|import"));
                }
            }
            if (boundToEdge.isEmpty()) continue;
            // 使用点扫描(与 Python 的 ref_lines 对等):类型引用 / 名字引用 / 无宿主的静态导入方法调用
            CompilationUnit cu = e.getValue();
            cu.findAll(ClassOrInterfaceType.class).forEach(t ->
                    addRefLine(boundToEdge.get(t.getNameAsString()),
                            t.getBegin().map(p -> p.line).orElse(null)));
            cu.findAll(NameExpr.class).forEach(n ->
                    addRefLine(boundToEdge.get(n.getNameAsString()),
                            n.getBegin().map(p -> p.line).orElse(null)));
            cu.findAll(MethodCallExpr.class).forEach(c -> {
                if (c.getScope().isEmpty()) {
                    addRefLine(boundToEdge.get(c.getNameAsString()),
                            c.getBegin().map(p -> p.line).orElse(null));
                }
            });
        }
    }

    /** import 语句本身的行(已记在 lines)不算使用点。 */
    void addRefLine(EdgeDto ed, Integer line) {
        if (ed == null || line == null || (ed.lines != null && ed.lines.contains(line))) return;
        if (ed.ref_lines == null) ed.ref_lines = new ArrayList<>();
        if (ed.ref_lines.size() < MAX_EDGE_LINES && !ed.ref_lines.contains(line)) {
            ed.ref_lines.add(line);
            Collections.sort(ed.ref_lines);
        }
    }

    void resolveInheritsAndCalls() {
        int done = 0;
        // 类引用逃逸(与 Python via=factory 对齐):方法体内把项目内的类当值交出
        // (X.class 字面量、X::new 构造引用、X::method 方法引用),运行时经调用方
        // 实例化/回调 -> 延后落 heuristic 边,已有真实调用边的 (source,target) 不重复记
        Set<String> factoryRefs = new LinkedHashSet<>();  // "src|tgt|line"
        for (Map.Entry<String, CompilationUnit> e : units.entrySet()) {
            String relPath = e.getKey();
            CompilationUnit cu = e.getValue();
            if (done++ % 25 == 0) {
                System.out.println("PROGRESS " + (50 + (int) (40.0 * done / Math.max(units.size(), 1)))
                        + " 解析调用关系 " + done + "/" + units.size());
            }
            // 增量模式:未变文件的 call/inherit 边由旧结果合并,跳过昂贵解析
            if (dirtyFiles != null && !dirtyFiles.contains(relPath)) continue;

            // 单文件符号求解预算:超时后跳过该文件剩余调用解析(退化为已解析的部分 + import 边)
            long deadline = System.nanoTime() + fileBudgetNs;
            boolean exceeded = false;

            for (ClassOrInterfaceDeclaration cls : cu.findAll(ClassOrInterfaceDeclaration.class)) {
                if (System.nanoTime() > deadline) { exceeded = true; break; }
                String childId = classIdOf(relPath, cls);
                if (childId == null) continue;
                cls.getExtendedTypes().forEach(t -> linkInherit(childId, t));
                cls.getImplementedTypes().forEach(t -> linkInherit(childId, t));
            }

            for (MethodCallExpr call : cu.findAll(MethodCallExpr.class)) {
                if (System.nanoTime() > deadline) { exceeded = true; break; }
                try {
                    var rm = call.resolve();
                    String targetId = methodSigToId.get(rm.getQualifiedSignature());
                    if (targetId == null) {
                        // 跨分片/声明解析失败:降级为指向目标类的类级调用边,不丢跨模块关系
                        targetId = typeToClassId.get(rm.declaringType().getQualifiedName());
                    }
                    if (targetId != null) {
                        String src = enclosingId(relPath, call);
                        Integer line = call.getBegin().map(p -> p.line).orElse(null);
                        if (src != null && !src.equals(targetId)) addEdge(src, targetId, "call", line);
                    }
                } catch (Throwable ignored) { /* 无法解析的调用直接丢弃,不出假边 */ }
            }

            for (ObjectCreationExpr nw : cu.findAll(ObjectCreationExpr.class)) {
                if (System.nanoTime() > deadline) { exceeded = true; break; }
                try {
                    var ctor = nw.resolve();
                    String targetId = methodSigToId.get(ctor.getQualifiedSignature());
                    if (targetId == null) {
                        targetId = typeToClassId.get(ctor.declaringType().getQualifiedName());
                    }
                    if (targetId != null) {
                        String src = enclosingId(relPath, nw);
                        Integer line = nw.getBegin().map(p -> p.line).orElse(null);
                        if (src != null && !src.equals(targetId)) addEdge(src, targetId, "call", line);
                    }
                } catch (Throwable ignored) { }
            }

            // X.class 字面量:类被当值交出(工厂映射/反射注册/返回值)
            for (ClassExpr ce : cu.findAll(ClassExpr.class)) {
                if (System.nanoTime() > deadline) { exceeded = true; break; }
                try {
                    String qn = ce.getType().resolve().asReferenceType().getQualifiedName();
                    collectFactoryRef(relPath, ce, typeToClassId.get(qn), factoryRefs);
                } catch (Throwable ignored) { }
            }
            // 方法引用:X::new 记到类,X::method 记到具体方法(找不到精确签名退回类)
            for (MethodReferenceExpr mr : cu.findAll(MethodReferenceExpr.class)) {
                if (System.nanoTime() > deadline) { exceeded = true; break; }
                try {
                    String targetId = null;
                    if ("new".equals(mr.getIdentifier())) {
                        if (mr.getScope() instanceof TypeExpr te) {
                            String qn = te.getType().resolve().asReferenceType().getQualifiedName();
                            targetId = typeToClassId.get(qn);
                        }
                    } else {
                        var rm = mr.resolve();
                        targetId = methodSigToId.get(rm.getQualifiedSignature());
                        if (targetId == null) targetId = typeToClassId.get(rm.declaringType().getQualifiedName());
                    }
                    collectFactoryRef(relPath, mr, targetId, factoryRefs);
                } catch (Throwable ignored) { }
            }
            if (exceeded) budgetSkippedFiles++;
        }

        // 延后落边:同 (source,target) 已有真实调用边则跳过,不虚增权重、不污染 via
        for (String refKey : factoryRefs) {
            int a = refKey.indexOf('|'), b = refKey.lastIndexOf('|');
            String src = refKey.substring(0, a), tgt = refKey.substring(a + 1, b);
            String ln = refKey.substring(b + 1);
            Integer line = "null".equals(ln) ? null : Integer.valueOf(ln);
            EdgeDto ex = edges.get(src + "|" + tgt + "|call");
            if (ex != null && !"factory".equals(ex.via)) continue;
            addFrameworkEdge(src, tgt, line, "factory");
        }
    }

    /** 记录一处类引用逃逸;仅方法体内(类级注解/字段初始化不算,与 Python 跳过模块级一致)。 */
    void collectFactoryRef(String relPath, Node n, String targetId, Set<String> out) {
        if (targetId == null) return;
        String src = enclosingId(relPath, n);
        if (src == null || src.equals(targetId) || !functionNodeIds.contains(src)) return;
        Integer line = n.getBegin().map(p -> p.line).orElse(null);
        out.add(src + "|" + targetId + "|" + line);
    }

    // ---------- 框架隐形边(Spring DI / 事件 / MQ,纯语法,heuristic + via 标注) ----------

    static final Set<String> DI_FIELD_ANN = Set.of("Autowired", "Inject", "Resource");
    static final Set<String> COMPONENT_ANN = Set.of(
            "Component", "Service", "Controller", "RestController", "Repository", "Configuration");
    static final Set<String> MQ_LISTENER_ANN = Set.of("KafkaListener", "RabbitListener", "JmsListener");

    /** 去掉泛型与包名的简单类型名:java.util.List<Foo> -> List */
    static String simpleTypeName(String t) {
        int lt = t.indexOf('<');
        if (lt >= 0) t = t.substring(0, lt);
        int dot = t.lastIndexOf('.');
        return (dot >= 0 ? t.substring(dot + 1) : t).trim();
    }

    /** 注解里的字符串值(value/topics/queues/destination,含数组),MQ topic 配对用 */
    static List<String> annotationStrings(AnnotationExpr a) {
        List<Expression> values = new ArrayList<>();
        if (a instanceof SingleMemberAnnotationExpr sm) values.add(sm.getMemberValue());
        else if (a instanceof NormalAnnotationExpr na) {
            for (var pair : na.getPairs()) {
                String n = pair.getNameAsString();
                if (n.equals("value") || n.equals("topics") || n.equals("queues") || n.equals("destination"))
                    values.add(pair.getValue());
            }
        }
        List<String> out = new ArrayList<>();
        for (Expression v : values) {
            if (v instanceof ArrayInitializerExpr arr) {
                for (Expression e : arr.getValues())
                    if (e instanceof StringLiteralExpr s) out.add(s.getValue());
            } else if (v instanceof StringLiteralExpr s) out.add(s.getValue());
        }
        return out;
    }

    /** 方法声明自身的节点 id(与 collectCallable 的 id 规则一致) */
    String methodIdOf(String relPath, MethodDeclaration md) {
        Optional<TypeDeclaration> owner = md.findAncestor(TypeDeclaration.class);
        if (owner.isEmpty()) return null;
        String classId = classIdOf(relPath, owner.get());
        if (classId == null) return null;
        String qual = classId.substring(classId.indexOf("::") + 2);
        String id = relPath + "::" + qual + "." + md.getSignature().asString();
        return allNodeIds.contains(id) ? id : null;
    }

    void addFrameworkEdge(String source, String target, Integer line, String via) {
        if (source == null || target == null || source.equals(target)) return;
        String key = source + "|" + target + "|call";
        EdgeDto ex = edges.get(key);
        if (ex == null) {
            edges.put(key, ex = new EdgeDto(source, target, "call"));
            ex.confidence = "heuristic";
            ex.via = via;
        } else {
            ex.weight++;
            if (ex.via == null && "heuristic".equals(ex.confidence)) ex.via = via;
        }
        if (line != null && (ex.lines == null || ex.lines.size() < MAX_EDGE_LINES)) {
            if (ex.lines == null) ex.lines = new ArrayList<>();
            if (!ex.lines.contains(line)) { ex.lines.add(line); Collections.sort(ex.lines); }
        }
    }

    void resolveFrameworkEdges() {
        // 注册:@EventListener(事件类型简单名 -> 方法)与 MQ 监听(topic -> 方法)
        Map<String, List<String>> eventListeners = new HashMap<>();
        Map<String, List<String>> mqListeners = new HashMap<>();
        for (Map.Entry<String, CompilationUnit> e : units.entrySet()) {
            String relPath = e.getKey();
            e.getValue().findAll(MethodDeclaration.class).forEach(md -> {
                String mid = methodIdOf(relPath, md);
                if (mid == null) return;
                if (md.getAnnotationByName("EventListener").isPresent() && !md.getParameters().isEmpty()) {
                    String evt = simpleTypeName(md.getParameter(0).getTypeAsString());
                    eventListeners.computeIfAbsent(evt, k -> new ArrayList<>()).add(mid);
                }
                for (String ann : MQ_LISTENER_ANN) {
                    md.getAnnotationByName(ann).ifPresent(a -> {
                        for (String topic : annotationStrings(a))
                            mqListeners.computeIfAbsent(topic, k -> new ArrayList<>()).add(mid);
                    });
                }
            });
        }

        for (Map.Entry<String, CompilationUnit> e : units.entrySet()) {
            String relPath = e.getKey();
            CompilationUnit cu = e.getValue();

            // DI:@Autowired/@Inject/@Resource 字段 -> 字段类型对应的项目内类
            cu.findAll(FieldDeclaration.class).forEach(fd -> {
                boolean di = fd.getAnnotations().stream()
                        .anyMatch(a -> DI_FIELD_ANN.contains(a.getNameAsString()));
                if (!di) return;
                String beanId = simpleToClassId.get(simpleTypeName(fd.getElementType().asString()));
                if (beanId == null) return;
                Optional<TypeDeclaration> owner = fd.findAncestor(TypeDeclaration.class);
                if (owner.isEmpty()) return;
                String src = classIdOf(relPath, owner.get());
                Integer line = fd.getBegin().map(p -> p.line).orElse(null);
                addFrameworkEdge(src, beanId, line, "di");
            });

            // DI:@Component 系注解类的构造注入
            cu.findAll(ConstructorDeclaration.class).forEach(cd -> {
                Optional<TypeDeclaration> owner = cd.findAncestor(TypeDeclaration.class);
                if (owner.isEmpty()) return;
                TypeDeclaration<?> ownerTd = owner.get();
                boolean component = ownerTd.getAnnotations().stream()
                        .anyMatch(a -> COMPONENT_ANN.contains(a.getNameAsString()));
                if (!component) return;
                String src = classIdOf(relPath, ownerTd);
                for (var p : cd.getParameters()) {
                    String beanId = simpleToClassId.get(simpleTypeName(p.getTypeAsString()));
                    Integer line = p.getBegin().map(pos -> pos.line).orElse(null);
                    addFrameworkEdge(src, beanId, line, "di");
                }
            });

            // 事件:publishEvent(new XxxEvent(...)) -> @EventListener(XxxEvent)
            // MQ:send/convertAndSend("topic", ...) -> @KafkaListener(topics="topic") 等
            cu.findAll(MethodCallExpr.class).forEach(call -> {
                String n = call.getNameAsString();
                Integer line = call.getBegin().map(p -> p.line).orElse(null);
                if (n.equals("publishEvent") && !call.getArguments().isEmpty()
                        && call.getArgument(0) instanceof ObjectCreationExpr oc) {
                    String src = enclosingId(relPath, call);
                    for (String lid : eventListeners.getOrDefault(oc.getType().getNameAsString(), List.of()))
                        addFrameworkEdge(src, lid, line, "event");
                } else if ((n.equals("send") || n.equals("convertAndSend"))
                        && !call.getArguments().isEmpty()
                        && call.getArgument(0) instanceof StringLiteralExpr topic) {
                    String src = enclosingId(relPath, call);
                    for (String lid : mqListeners.getOrDefault(topic.getValue(), List.of()))
                        addFrameworkEdge(src, lid, line, "mq");
                }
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

    /** 调用点所在的最近“具名”函数节点 id;匿名类/枚举常量体内的方法向外归属到外层具名方法;
     *  不在函数内则退回类/文件节点。 */
    String enclosingId(String relPath, Node n) {
        Node cur = n;
        while (cur != null) {
            Optional<CallableDeclaration> callable = cur.findAncestor(CallableDeclaration.class);
            if (callable.isEmpty()) break;
            CallableDeclaration<?> cd = callable.get();
            Optional<TypeDeclaration> owner = cd.findAncestor(TypeDeclaration.class);
            if (owner.isPresent()) {
                String classId = classIdOf(relPath, owner.get());
                if (classId != null) {
                    String qual = classId.substring(classId.indexOf("::") + 2);
                    String id = relPath + "::" + qual + "." + cd.getSignature().asString();
                    if (allNodeIds.contains(id)) return id;
                }
            }
            cur = cd; // 合成 id 不是真实节点(匿名类方法等),继续向上找外层具名方法
        }
        Optional<TypeDeclaration> type = n.findAncestor(TypeDeclaration.class);
        if (type.isPresent()) {
            String classId = classIdOf(relPath, type.get());
            if (classId != null && allNodeIds.contains(classId)) return classId;
        }
        return relPath;
    }

    void addEdge(String source, String target, String type) {
        addEdge(source, target, type, null, null);
    }

    void addEdge(String source, String target, String type, Integer line) {
        addEdge(source, target, type, line, null);
    }

    void addEdge(String source, String target, String type, Integer line, String symbol) {
        String key = source + "|" + target + "|" + type;
        EdgeDto ex = edges.get(key);
        if (ex != null) ex.weight++;
        else edges.put(key, ex = new EdgeDto(source, target, type));
        if (line != null) {
            if (ex.lines == null) ex.lines = new ArrayList<>();
            if (ex.lines.size() < MAX_EDGE_LINES && !ex.lines.contains(line)) {
                ex.lines.add(line);
                Collections.sort(ex.lines);
            }
        }
        if (symbol != null) {
            if (ex.symbols == null) ex.symbols = new ArrayList<>();
            if (ex.symbols.size() < MAX_EDGE_SYMBOLS && !ex.symbols.contains(symbol)) {
                ex.symbols.add(symbol);
            }
        }
    }
}

"""Java 大项目分片并行:切分、--only-file 分片输出、合并、入口启发式。

需要本机已构建 java-analyzer.jar 且有 java 运行时,否则跳过端到端用例。
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

from codemap.services.java_shard import merge_shard_results, split_shards

BASE = Path(__file__).resolve().parent.parent
JAR = BASE / "java-analyzer" / "target" / "java-analyzer.jar"
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "java_spring"

PKG = "src/main/java/demo"


def test_split_shards_keeps_dirs_together() -> None:
    files = [f"a/f{i}.java" for i in range(6)] + [f"b/g{i}.java" for i in range(3)]
    shards = split_shards(files, limit=4)
    # a 目录 6 个文件超限也不与 b 混组:a 塞满一组后,b 独立成组
    assert [len(s) for s in shards] == [6, 3]
    assert all(f.startswith("a/") for f in shards[0])
    assert all(f.startswith("b/") for f in shards[1])


def _run_shard(tmp: Path, name: str, files: list[str]) -> dict:
    listfile = tmp / f"{name}.list"
    listfile.write_text("\n".join(files), encoding="utf-8")
    out = tmp / f"{name}.json"
    subprocess.run(
        [
            "java",
            "-Dfile.encoding=UTF-8",
            "-jar",
            str(JAR),
            str(FIXTURE),
            str(out),
            "--only-file",
            str(listfile),
        ],
        check=True,
        capture_output=True,
    )
    return json.loads(out.read_text(encoding="utf-8"))


@pytest.fixture(scope="module")
def merged(tmp_path_factory: pytest.TempPathFactory) -> dict:
    if not JAR.is_file() or shutil.which("java") is None:
        pytest.skip("java-analyzer.jar 未构建或无 java 运行时,跳过")
    tmp = tmp_path_factory.mktemp("java_shard")
    all_files = sorted(p.relative_to(FIXTURE).as_posix() for p in FIXTURE.rglob("*.java"))
    # UserController/MailService、LlmFactory/util.Texts 刻意分开,验证跨分片调用边与 import 边
    shard_a = [
        f
        for f in all_files
        if "UserController" in f or "Audit" in f or "Fake" in f or "LlmFactory" in f
    ]
    shard_b = [f for f in all_files if f not in shard_a]
    a = _run_shard(tmp, "a", shard_a)
    b = _run_shard(tmp, "b", shard_b)
    return merge_shard_results([a, b])


def _all_ids(tree: dict) -> set[str]:
    out: set[str] = set()

    def walk(n: dict) -> None:
        out.add(n["id"])
        for c in n.get("children", []):
            walk(c)

    walk(tree)
    return out


def test_merged_tree_covers_all_files(merged: dict) -> None:
    ids = _all_ids(merged["tree"])
    for f in FIXTURE.rglob("*.java"):
        assert f.relative_to(FIXTURE).as_posix() in ids
    assert merged["project"]["stats"]["files"] == len(list(FIXTURE.rglob("*.java")))


def test_no_dangling_edges(merged: dict) -> None:
    ids = _all_ids(merged["tree"])
    for e in merged["edges"]:
        assert e["source"] in ids and e["target"] in ids


def test_cross_shard_call_degrades_to_class_edge(merged: dict) -> None:
    """UserController(分片A)调用 MailService(分片B):跨分片至少保留类级调用边。"""
    mail = f"{PKG}/MailService.java::MailService"
    cross = [
        e
        for e in merged["edges"]
        if e["type"] == "call"
        and e["source"].startswith(f"{PKG}/UserController.java::")
        and (e["target"] == mail or e["target"].startswith(mail + "."))
    ]
    assert cross, "跨分片的 UserController -> MailService 调用边不应丢失"


def test_cross_shard_import_edge(merged: dict) -> None:
    """LlmFactory(分片A)import demo.util.Texts(分片B):靠分片外轻量类型登记命中。"""
    edge = [
        e
        for e in merged["edges"]
        if e["type"] == "import"
        and e["source"] == f"{PKG}/LlmFactory.java"
        and e["target"] == f"{PKG}/util/Texts.java"
    ]
    assert edge, "跨分片 import 边应通过轻量类型登记保留"
    assert edge[0].get("symbols") == ["Texts"]


def test_rpc_iface_entrypoints(merged: dict) -> None:
    """实现 X.Iface 的类,其 public 实例方法应标为 rpc 入口。"""
    rpc = [e for e in merged["entrypoints"] if e["kind"] == "rpc"]
    nodes = {e["node"] for e in rpc}
    impl = f"{PKG}/FrontendServiceImpl.java::FrontendServiceImpl"
    assert f"{impl}.getTableNames(String)" in nodes
    assert f"{impl}.ping()" in nodes
    assert f"{impl}.internalHelper()" not in nodes, "private 方法不是 RPC 入口"
    assert all(e["path"].startswith("FrontendService.") for e in rpc)


def test_action_entrypoints(merged: dict) -> None:
    """继承 *Action 且有 execute* 方法的类,其 execute* 方法应标为 http 入口。"""
    actions = [e for e in merged["entrypoints"] if e["kind"] == "http" and e["method"] == "ACTION"]
    nodes = {e["node"] for e in actions}
    cls = f"{PKG}/ShowProcAction.java::ShowProcAction"
    assert f"{cls}.execute(Object, Object)" in nodes
    assert f"{cls}.executeGet(Object)" in nodes
    assert f"{cls}.notAnEntry()" not in nodes


def test_udf_entrypoints(merged: dict) -> None:
    """继承 GenericUDF/UDF 系基类的类,evaluate/process 应标为 udf 入口。"""
    udfs = [e for e in merged["entrypoints"] if e["kind"] == "udf"]
    nodes = {e["node"] for e in udfs}
    cls = f"{PKG}/UDFToUpper.java::UDFToUpper"
    assert f"{cls}.evaluate(Object[])" in nodes
    assert f"{cls}.initialize(Object[])" not in nodes, "initialize 不算入口方法"
    assert f"{cls}.getDisplayString(String[])" not in nodes
    assert all(e["method"] == "UDF" for e in udfs)

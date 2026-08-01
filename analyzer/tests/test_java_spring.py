"""Java 分析器 fixture 级测试:ref_lines / via=factory / @Scheduled 入口 / 框架边。

需要本机已构建 java-analyzer.jar(analyzer/java-analyzer 下 mvn package)且有 java
运行时,否则跳过。
"""

import json
import shutil
import subprocess
from pathlib import Path

import pytest

BASE = Path(__file__).resolve().parent.parent
JAR = BASE / "java-analyzer" / "target" / "java-analyzer.jar"
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "java_spring"

FACTORY_FILE = "src/main/java/demo/LlmFactory.java"
MAIL_CLASS = "src/main/java/demo/MailService.java::MailService"


@pytest.fixture(scope="module")
def java_analysis(tmp_path_factory: pytest.TempPathFactory) -> dict:
    if not JAR.is_file() or shutil.which("java") is None:
        pytest.skip("java-analyzer.jar 未构建或无 java 运行时,跳过")
    out = tmp_path_factory.mktemp("java_out") / "analysis.json"
    subprocess.run(
        ["java", "-Dfile.encoding=UTF-8", "-jar", str(JAR), str(FIXTURE), str(out)],
        check=True,
        capture_output=True,
    )
    return json.loads(out.read_text(encoding="utf-8"))


def _edge(analysis: dict, source: str, target: str, type_: str) -> dict | None:
    for e in analysis["edges"]:
        if e["source"] == source and e["target"] == target and e["type"] == type_:
            return e
    return None


def test_import_edge_records_symbols_and_ref_lines(java_analysis: dict) -> None:
    """跨包导入:symbols 记导入的类名,ref_lines 记该类在文件内的使用点(不含 import 行)。"""
    edge = _edge(java_analysis, FACTORY_FILE, "src/main/java/demo/util/Texts.java", "import")
    assert edge is not None, "LlmFactory -> Texts 的 import 边应存在"
    assert edge.get("symbols") == ["Texts"]
    assert edge.get("lines") == [3], "行号应是 import 语句所在行"
    assert edge.get("ref_lines") == [12], "使用点应是 Texts.clean 调用行(不含 import 行)"


def test_factory_class_literal_edge(java_analysis: dict) -> None:
    """return X.class 把类当值交出,应产生 via=factory 的启发式边。"""
    edge = _edge(
        java_analysis, f"{FACTORY_FILE}::LlmFactory.resolveServiceClass()", MAIL_CLASS, "call"
    )
    assert edge is not None
    assert edge.get("via") == "factory"
    assert edge.get("confidence") == "heuristic"


def test_factory_map_value_and_ctor_ref(java_analysis: dict) -> None:
    """字典值 X.class 与 X::new 构造引用同样是类引用逃逸。"""
    for method in ("registry()", "supplier()"):
        edge = _edge(java_analysis, f"{FACTORY_FILE}::LlmFactory.{method}", MAIL_CLASS, "call")
        assert edge is not None, f"{method} 应有 factory 边"
        assert edge.get("via") == "factory"


def test_scheduled_entrypoint(java_analysis: dict) -> None:
    """@Scheduled 定时任务应识别为入口,不再是"无上游悬空根"。"""
    node = "src/main/java/demo/AuditService.java::AuditService.dailySync()"
    entries = [e for e in java_analysis["entrypoints"] if e["node"] == node]
    assert entries and entries[0]["path"].startswith("@Scheduled")


def test_framework_edges_still_work(java_analysis: dict) -> None:
    """回归:DI / 事件 / MQ 框架边不受新逻辑影响。"""
    vias = {e.get("via") for e in java_analysis["edges"]}
    assert {"di", "event", "mq"} <= vias

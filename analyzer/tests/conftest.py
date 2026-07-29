from pathlib import Path

import pytest

from codemap.python_analyzer import analyze_python_project

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="session")
def sample_root() -> Path:
    return FIXTURES / "sample_project"


@pytest.fixture(scope="session")
def sample_analysis(sample_root: Path) -> dict:
    """对固定样例项目跑一次完整 Python 分析(默认模式)。"""
    return analyze_python_project(sample_root).to_dict()


@pytest.fixture(scope="session")
def sample_analysis_deep(sample_root: Path) -> dict:
    """深度模式(jedi 类型推断兜底)。"""
    return analyze_python_project(sample_root, deep=True).to_dict()

from pathlib import Path

import pytest

from codemap.python_analyzer import analyze_python_project

FIXTURES = Path(__file__).parent / "fixtures"


@pytest.fixture(scope="session")
def sample_root() -> Path:
    return FIXTURES / "sample_project"


@pytest.fixture(scope="session")
def sample_analysis(sample_root: Path) -> dict:
    """对固定样例项目跑一次完整 Python 分析。"""
    return analyze_python_project(sample_root).to_dict()

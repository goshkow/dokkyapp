"""Изоляция тестов.

pytest грузит модуль раньше, чем любой тест импортирует Koddi. Папка данных во временном
каталоге не даёт тестам задеть настоящий профиль пользователя.
"""

from __future__ import annotations

import os
import tempfile
from pathlib import Path


TEST_DATA_DIR = Path(tempfile.mkdtemp(prefix="koddi-pytest-"))
os.environ["KODDI_DATA_DIR"] = str(TEST_DATA_DIR)
os.environ["KODDI_PORTABLE"] = "1"
os.environ["KODDI_INTERNAL_TEST"] = "1"


import pytest  # noqa: E402


@pytest.fixture(autouse=True)
def _home_folder(monkeypatch, tmp_path_factory):
    """Чат без проекта создаёт папку «Докки» в документах: в тестах она во временном каталоге."""
    from koddi.projects import service

    folder = tmp_path_factory.mktemp("home") / "Documents" / service.HOME_NAME
    monkeypatch.setattr(service, "home_directory", lambda: folder)
    return folder


@pytest.fixture
def mock_window_commands(monkeypatch):
    """Тесты с подставным DokkyWindow проверяют команды этого помощника даже на Linux."""
    from koddi.computer_use import service
    from koddi.tools.schemas import TOOL_SCHEMAS_BY_NAME

    if service.sys.platform == "linux":
        properties = TOOL_SCHEMAS_BY_NAME["computer.use"]["function"]["parameters"]["properties"]
        monkeypatch.setitem(properties["command"], "enum", list(service.COMMAND_NAMES))

from pathlib import Path

import pytest
from fastapi import HTTPException

from koddi.projects import open_target as targets
from koddi.projects.open_target import open_target, resolve_target
from koddi.tools.computer_info import computer_info


def test_project_targets(tmp_path):
    root = tmp_path / "project"
    root.mkdir()
    outside = tmp_path / "secret.txt"
    outside.write_text("test")
    if targets.sys.platform == "win32":
        # junction не требует права на создание симлинков
        import _winapi

        folder = tmp_path / "outside"
        folder.mkdir()
        _winapi.CreateJunction(str(folder), str(root / "out"))
        assert (root / "out").resolve(strict=True) == folder
    else:
        (root / "out").symlink_to(outside)
    (root / "app.exe").touch()
    assert resolve_target(root, ".") == root
    for name in ["../secret.txt", "out", "file:stream", "https://a.ru/x", "missing", "\0", "\\\\host\\share", "//host/share"]:
        with pytest.raises(HTTPException):
            resolve_target(root, name)
    # полный путь из ответа ведёт куда угодно на компьютере, относительный без проекта - никуда
    assert resolve_target(root, str(outside)) == outside.resolve()
    assert resolve_target(None, str(outside)) == outside.resolve()
    with pytest.raises(HTTPException):
        resolve_target(None, "secret.txt")


def test_programs_start_only_after_confirmation(tmp_path, monkeypatch):
    started = []
    monkeypatch.setattr(targets.sys, "platform", "darwin")
    monkeypatch.setattr(targets.subprocess, "Popen", started.append)
    (tmp_path / "run.command").touch()
    (tmp_path / "Игра.app").mkdir()
    (tmp_path / "папка").mkdir()
    (tmp_path / "отчёт.pdf").touch()
    for name in ("run.command", "Игра.app"):
        answer = open_target(tmp_path, name, "open")
        assert answer["ok"] is False and name in answer["confirm"] and not started
        assert answer["name"] == name and Path(answer["folder"]).name == tmp_path.name
        assert open_target(tmp_path, name, "open", confirmed=True) == {"ok": True}
        assert started.pop() == ["/usr/bin/open", str((tmp_path / name).resolve())]
    assert open_target(tmp_path, "отчёт.pdf", "open") == {"ok": True}
    assert open_target(tmp_path, "папка", "open") == {"ok": True}
    assert started[-1][:3] == ["/usr/bin/open", "-a", "Finder"]
    assert open_target(tmp_path, "run.command", "reveal") == {"ok": True}
    with pytest.raises(HTTPException):
        open_target(tmp_path, "run.command", "delete")


def test_only_available_fixed_disks_are_reported(monkeypatch):
    from types import SimpleNamespace
    from koddi.tools.computer_info import GIB, _fixed_disks

    class Kernel:
        def GetLogicalDrives(self):
            return 0b111100

        def GetDriveTypeW(self, root):
            return {"C:\\": 3, "D:\\": 3, "E:\\": 4, "F:\\": 3}[root]

    def usage(root):
        assert root != "E:\\"
        if root == "D:\\":
            raise OSError
        return SimpleNamespace(total=100 * GIB, free=5 * GIB)

    monkeypatch.setattr("shutil.disk_usage", usage)
    assert _fixed_disks(Kernel()) == [
        {"drive": drive, "total_gb": 100, "free_gb": 5} for drive in ("C:", "F:")
    ]


def test_machine_info_has_no_identifiers():
    info = computer_info()
    assert info["os"] and info["architecture"]
    assert set(info) <= {"ok", "os", "version", "architecture", "cpu", "logical_cpus", "physical_cores", "memory_gb", "model", "gpu",
                         "displays", "disks", "disk_total_gb", "disk_free_gb"}
    import getpass
    import platform

    text = str(info)
    assert platform.node() not in text and getpass.getuser() not in text


def test_system_info_is_available_to_the_agent(tmp_path, monkeypatch):
    from koddi.storage import db as storage

    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "koddi.db")
    storage.init_db()
    from koddi.policy.engine import READ_ONLY_TOOLS
    from koddi.tools import ToolRunner, tool_schemas_for_mode

    assert "system.info" in READ_ONLY_TOOLS
    for mode in ("development", "plan", "review"):
        assert "system.info" in {tool["function"]["name"] for tool in tool_schemas_for_mode(mode)}
    assert ToolRunner(None).run("system.info", {})["ok"]

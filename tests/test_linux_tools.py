import os
import sys
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest
from fastapi import HTTPException

from koddi import linux_desktop
from koddi.computer_use import service
from koddi.integrations.service import _file_commands
from koddi.projects import open_target as targets
from koddi.remote_control import power
from koddi.tools.schemas import TOOL_SCHEMAS_BY_NAME, validate_tool_arguments
from koddi.updates import service as updates


pytestmark = pytest.mark.skipif(sys.platform != "linux", reason="Linux desktop")


def test_open_and_reveal_keep_unsafe_files_behind_confirmation(tmp_path, monkeypatch):
    started = []
    monkeypatch.setattr(targets.subprocess, "Popen", lambda command, **kwargs: started.append(command))
    target = tmp_path / "Пример '1'.desktop"
    target.touch()
    assert targets.open_target(tmp_path, target.name, "open")["confirm"]
    assert not started
    assert targets.open_target(tmp_path, target.name, "open", confirmed=True)["ok"]
    assert started.pop() == ["/usr/bin/xdg-open", str(target)]
    assert not any(command[0].endswith("xdg-open") for command in _file_commands(target, None))

    def unavailable(*args, **kwargs):
        raise OSError("no session bus")

    monkeypatch.setattr(linux_desktop, "_call", unavailable)
    assert targets.open_target(tmp_path, target.name, "reveal")["ok"]
    assert started.pop() == ["/usr/bin/xdg-open", str(tmp_path)]
    with pytest.raises(HTTPException, match="xdg-desktop-portal"):
        targets.open_target(tmp_path, target.name, "choose")
    assert not started
    executable = tmp_path / "script.txt"
    executable.touch(mode=0o700)
    assert targets.open_target(tmp_path, executable.name, "open")["confirm"]


def test_portal_uses_file_descriptor_and_waits_for_choice(tmp_path, monkeypatch):
    from jeepney import HeaderFields, MessageType
    from jeepney.io import blocking

    path = "/org/freedesktop/portal/desktop/request/test/choose"
    connection = MagicMock()
    connection.__enter__.return_value = connection
    connection.send_and_get_reply.return_value = SimpleNamespace(
        header=SimpleNamespace(message_type=MessageType.method_return), body=(path,),
    )
    fields = {HeaderFields.path: path, HeaderFields.member: "Response"}
    connection.recv_until_filtered.return_value = SimpleNamespace(header=SimpleNamespace(fields=fields), body=(1, {}))
    monkeypatch.setattr(blocking, "open_dbus_connection", lambda **kwargs: connection)
    target = tmp_path / "Отчёт за год.pdf"
    target.touch()
    assert targets.open_target(tmp_path, target.name, "choose")["ok"]
    request = connection.send_and_get_reply.call_args.args[0]
    assert request.header.fields[HeaderFields.member] == "OpenFile"
    assert request.body[2] == {"ask": ("b", True)}
    with pytest.raises(OSError):
        os.fstat(request.body[1])
    connection.recv_until_filtered.assert_called_once()
    connection.__exit__.assert_called_once()
    assert targets.open_target(tmp_path, target.name, "reveal")["ok"]
    request = connection.send_and_get_reply.call_args.args[0]
    assert request.header.fields[HeaderFields.member] == "ShowItems"
    assert request.body == ([target.as_uri()], "")


def test_agent_desktop_reports_bus_without_enabling_window_helper(tmp_path, monkeypatch):
    binary = tmp_path / "koddi/computer_use/native/agent-desktop/agent-desktop"
    binary.parent.mkdir(parents=True)
    binary.touch(mode=0o755)
    monkeypatch.setattr(service, "app_dir", lambda: tmp_path)
    monkeypatch.setattr(service, "is_packaged_build", lambda: True)
    assert service.binary_path() == binary
    with pytest.raises(ValueError, match="отдельным окном"):
        service.run_process(["native-windows"], native=True)
    monkeypatch.setattr(service, "consent_enabled", lambda: True)
    monkeypatch.setattr(service, "screen_requests_enabled", lambda: False)
    permissions = {"accessibility": {"state": "granted"}, "screen_recording": {"state": "not_required"}}
    monkeypatch.setattr(service, "run_process", lambda *a, **k: {"ok": True, "data": {"permissions": permissions}})
    status = service.status()
    assert status["ok"] and status["default_scope"] == "overview" and not status["screen_requests"]
    assert "settings_links" not in status and not status["can_restart_elevated"]
    permissions["accessibility"]["state"] = "denied"
    assert not service.status()["ok"]
    tool = TOOL_SCHEMAS_BY_NAME["computer.use"]["function"]
    command_names = tool["parameters"]["properties"]["command"]["enum"]
    assert "native-screen" in command_names and not set(command_names).intersection(service.windows.COMMANDS)
    assert "native-windows" not in tool["description"]
    args = {"command": "snapshot", "window_id": "w-1.11-org-gnome-Calculator-a11y-" + "7" * 50}
    assert validate_tool_arguments("computer.use", args) is None
    assert f"--window-id={args['window_id']}" in service.build_invocation(args).argv


def test_logind_holds_only_idle_and_releases_descriptor(monkeypatch):
    fd = MagicMock()
    call = MagicMock(return_value=(fd,))
    monkeypatch.setattr(linux_desktop, "_call", call)
    guard = power.SleepGuard()
    assert guard.hold(True) and guard.hold(True)
    call.assert_called_once()
    assert call.call_args.args[-1][0] == "idle"
    assert not guard.hold(False) and not guard.active
    fd.close.assert_called_once()
    call.return_value = (("b", True),)
    assert linux_desktop.power_source() == "battery"
    call.return_value = (("b", False),)
    assert linux_desktop.power_source() == "ac"


@pytest.mark.asyncio
async def test_deb_uses_manual_updates_without_mirror(tmp_path, monkeypatch):
    monkeypatch.setattr(updates, "is_packaged_build", lambda: True)
    monkeypatch.setattr(updates, "data_dir", lambda: tmp_path)
    updater = updates.Updater()
    monkeypatch.setattr(updater, "prefs", lambda: {})
    await updater.start()
    assert updater._task is None and updates.platform_id() is None
    assert updater.status()["status"] == "disabled" and updater.status()["method"] == "deb"
    with pytest.raises(updates.UpdateError, match=r"\.deb"):
        await updater.check(manual=True)

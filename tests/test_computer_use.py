import io
import json
import stat
import subprocess
import sys
import threading
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

import koddi.storage.db as storage
from koddi.api import create_app
from koddi.computer_use import service
from koddi.tools import ToolRunner

# подставной agent-desktop: пишет вызовы в журнал и отвечает JSON-конвертами
FAKE = r'''#!{python}
import json, os, sys, time
args = sys.argv[1:]
config = json.load(open(os.environ["FAKE_CONFIG"])) if os.path.exists(os.environ["FAKE_CONFIG"]) else {{}}
stdin = sys.stdin.read()
with open(os.environ["FAKE_LOG"], "a", encoding="utf-8") as log:
    log.write(json.dumps({{"argv": args, "stdin": stdin, "home": os.environ.get("AGENT_DESKTOP_HOME"),
                           "leak": os.environ.get("AGENT_DESKTOP_SESSION")}}) + "\n")
rest = list(args)
while rest and rest[0] in ("--session", "--headed"):
    rest = rest[2:] if rest[0] == "--session" else rest[1:]
command = rest[0] if rest else ""
def flag(name):
    for item in rest:
        if item.startswith("--" + name + "="):
            return item.split("=", 1)[1]
def out(data=None, ok=True, error=None):
    envelope = {{"version": "2.6", "ok": ok, "command": command}}
    envelope["data" if ok else "error"] = data if ok else error
    sys.stdout.write(json.dumps(envelope, ensure_ascii=False))
    sys.exit(0 if ok else 1)
if config.get("sleep"):
    time.sleep(config["sleep"])
if config.get("big"):
    sys.stdout.write("x" * 5_000_000)
    sys.exit(0)
if config.get("garbage"):
    sys.stdout.write("not json")
    sys.exit(0)
if command == "session":
    if rest[1] == "start":
        out({{"session_id": "sess-1", "rendered": config.get("rendered", True)}})
    out({{}})
if command == "cursor-overlay":
    out({{}})
if command == "permissions":
    out({{"guide": "started"}})
if config.get("error") and command not in ("status", "skills"):
    out(ok=False, error=config["error"])
if command == "status":
    out({{"permissions": config.get("permissions", {{"accessibility": {{"state": "granted"}}, "screen_recording": {{"state": "denied"}}}}), "version": "1.2.0"}})
if command == "skills":
    out({{"content": "GUIDE " + " ".join(rest[2:])}})
if command == "list-displays":
    out([{{"is_primary": True, "bounds": {{"x":0,"y":0,"width":1440,"height":900}}}}])
if command == "list-windows":
    out([{{"id": "w-7", "app_name": "Finder", "pid": 1, "title": "t"}}])
if command == "snapshot":
    out({{"app": flag("app"), "snapshot_id": "snap1", "tree": {{}}}})
if command == "launch":
    out({{"app": "TextEdit", "pid": 5, "window": {{"id": "w-9", "app_name": "TextEdit"}}}})
if command == "type" and config.get("partial"):
    out({{"details": {{"verification_reason": "postcondition_mismatch"}}, "disposition": {{"retry": "unsafe"}}}})
if command == "screenshot":
    output = next(arg for arg in rest if arg.endswith("screen.png"))
    open(output, "wb").write(open(config["png"], "rb").read())
    out({{"path": output}})
out({{}})
'''


def png(path, size=(10, 10)):
    Image.new("RGB", size, "red").save(path, format="PNG")
    return path


@pytest.fixture
def computer(tmp_path, monkeypatch):
    monkeypatch.setattr(storage, "DB_PATH", tmp_path / "computer.sqlite3")
    storage.init_db()
    storage.set_setting("dokky_user", {"id": "user-a"})
    with storage.db() as conn:
        project = conn.execute(
            "INSERT INTO projects(name,path) VALUES ('p',?)", (str(tmp_path),)
        ).lastrowid
        chat = conn.execute(
            "INSERT INTO chats(title,project_id,owner_id) VALUES ('a',?,'user-a')", (project,)
        ).lastrowid
        turn = conn.execute(
            "INSERT INTO turns(chat_id,status) VALUES (?,'running')", (chat,)
        ).lastrowid
    binary = tmp_path / "agent-desktop"
    binary.write_text(FAKE.format(python=sys.executable))
    binary.chmod(binary.stat().st_mode | stat.S_IEXEC)
    if sys.platform == "win32":
        def fake_popen(command, **kwargs):
            return subprocess.Popen([sys.executable, *command], **kwargs)

        monkeypatch.setattr(service, "subprocess", SimpleNamespace(
            Popen=fake_popen, PIPE=subprocess.PIPE, CREATE_NO_WINDOW=subprocess.CREATE_NO_WINDOW,
        ))
        monkeypatch.setenv("PYTHONIOENCODING", "utf-8")
    log, config = tmp_path / "calls.jsonl", tmp_path / "config.json"
    monkeypatch.setenv("FAKE_LOG", str(log))
    monkeypatch.setenv("FAKE_CONFIG", str(config))
    monkeypatch.setenv("AGENT_DESKTOP_SESSION", "outer")
    monkeypatch.setattr(service, "binary_path", lambda: binary)
    monkeypatch.setattr(service, "data_dir", lambda: tmp_path / "data")
    (tmp_path / "data").mkdir()
    service._sessions.clear()
    service._snapshot_apps.clear()
    service._window_apps.clear()
    service._app_aliases.clear()
    service.windows.clear()
    service._guide_cache.clear()
    service._revoked.clear()

    def calls():
        return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []

    def configure(**values):
        config.write_text(json.dumps(values))

    yield {
        "path": tmp_path,
        "project": project,
        "chat": chat,
        "turn": turn,
        "calls": calls,
        "configure": configure,
        "runner": ToolRunner(tmp_path, project, turn),
    }
    service._sessions.clear()


def enable(computer):
    service.set_consent(True)
    service.set_screen_requests(True)
    assert use(computer["runner"], command="native-screen")["ok"]
    return computer["runner"]


def use(runner, **args):
    return runner.run("computer.use", args, approved=True)


def commands(computer):
    """Вызовы без служебных session/cursor-overlay/skills."""
    done = []
    for item in computer["calls"]():
        argv = item["argv"][2:] if item["argv"][:1] == ["--session"] else item["argv"]
        if argv[0] not in {"session", "cursor-overlay"}:
            done.append(argv)
    return done


def test_screen_access_does_not_override_disabled_or_read_only(computer):
    runner = computer["runner"]
    storage.set_setting("permission_profile", "trusted")
    assert service.consent_enabled()
    service.set_consent(False)
    assert runner.run("computer.use", {"command": "list-apps"})["blocked"]
    enable(computer)
    assert runner.run("computer.use", {"command": "list-apps"})["ok"]
    assert runner.run("computer.use", {"command": "snapshot", "app": "Finder"})["ok"]
    storage.set_setting("permission_profile", "read-only")
    assert runner.run("computer.use", {"command": "list-apps"}, approved=True)["blocked"]


@pytest.mark.parametrize(
    "args,expected",
    [
        ({"command": "click", "ref": "@abc:e3"}, ["click", "@abc:e3"]),
        ({"command": "find", "app": "Finder", "role": "button", "query": "ok", "options": {"count": 2}},
         ["find", "--app=Finder", "--role=button", "--text=ok", "--count=2"]),
        ({"command": "snapshot", "app": "Finder", "window_id": "w-1", "options": {"max_depth": 3, "interactive_only": True}},
         ["snapshot", "--app=Finder", "--window-id=w-1", "--max-depth=3", "--interactive-only"]),
        ({"command": "mouse-click", "x": -5, "y": 10}, ["--headed", "mouse-click", "--xy=-5,10"]),
        ({"command": "mouse-wheel", "x": 1, "y": -2, "options": {"dy": -3}}, ["--headed", "mouse-wheel", "--x=1", "--y=-2", "--dy=-3"]),
        ({"command": "drag", "ref": "@a:e1", "to_ref": "@a:e2"}, ["--headed", "drag", "--from=@a:e1", "--to=@a:e2"]),
        ({"command": "press", "combo": "cmd+c", "app": "Notes", "headed": True}, ["--headed", "press", "cmd+c", "--app=Notes"]),
        ({"command": "get", "ref": "@a:e1", "value": "Value"}, ["get", "@a:e1", "--property=value"]),
        ({"command": "is", "ref": "@a:e1", "value": " VISIBLE "}, ["is", "@a:e1", "--property=visible"]),
        ({"command": "move-window", "x": -10, "y": 5, "app": "Notes"}, ["move-window", "--app=Notes", "--x=-10", "--y=5"]),
        ({"command": "scroll", "ref": "@a:e1", "direction": "up", "amount": 5}, ["scroll", "@a:e1", "--direction=up", "--amount=5"]),
        ({"command": "launch", "app": "Notes", "options": {"arg": ["a b", "-x"], "activate": True}},
         ["launch", "Notes", "--arg=a b", "--arg=-x", "--activate"]),
        ({"command": "wait", "amount": 500}, ["wait", "500"]),
    ],
)
def test_arguments_become_whitelisted_flags(args, expected):
    assert service.build_invocation(args).argv == expected


@pytest.mark.parametrize(
    "args",
    [
        {"command": "rm"},
        {"command": "click", "ref": "bad"},
        {"command": "click", "ref": "@a:e1", "session": "x"},
        {"command": "click", "ref": "@a:e1", "options": {"trace": "/tmp/x"}},
        {"command": "click", "ref": "@a:e1", "options": {"screenshot": "a.html"}},
        {"command": "snapshot", "options": {"debug": True}},
        {"command": "snapshot", "options": {"cdp": "x"}},
        {"command": "launch", "app": "--cdp"},
        {"command": "launch", "app": "Notes", "options": {"cdp": "9222"}},
        {"command": "select", "ref": "@a:e1", "value": "-x"},
        {"command": "click"},
        {"command": "type", "ref": "@a:e1"},
        {"command": "scroll", "ref": "@a:e1", "direction": "sideways"},
        {"command": "mouse-click", "x": 1},
        {"command": "mouse-click", "x": 1, "y": True},
        {"command": "press", "combo": "cmd+c", "ref": "@a:e1"},
        {"command": "click", "ref": "@a:e1", "headed": "yes"},
        {"command": "get", "ref": "@a:e1", "value": "unknown"},
        {"command": "is", "ref": "@a:e1", "value": "text"},
        {"command": "list-apps", "options": {"x": 1}},
        {"command": "guide", "query": "other"},
        {"command": "snapshot", "app": "a\x00b"},
    ],
)
def test_extra_or_forbidden_arguments_are_rejected(args):
    with pytest.raises(ValueError):
        service.build_invocation(args)


def test_batch_has_no_nesting_text_or_session():
    item = {"command": "click", "ref": "@a:e1"}
    done = service.build_invocation({"command": "batch", "items": [item, {"command": "press", "combo": "cmd+c"}], "options": {"stop_on_error": True}})
    assert json.loads(done.argv[1]) == [
        {"command": "click", "args": {"ref_id": "@a:e1"}},
        {"command": "press", "args": {"combo": "cmd+c"}},
    ]
    assert done.argv[2:] == ["--stop-on-error"]
    for bad in (
        [{"command": "batch", "items": [item]}],
        [{"command": "type", "ref": "@a:e1", "text": "x"}],
        [{"command": "set-value", "ref": "@a:e1", "value": "x"}],
        [{"command": "clipboard-set", "text": "x"}],
        [{**item, "session": "s"}],
        [{**item, "options": {"trace": "x"}}],
        [item] * 65,
        [],
    ):
        with pytest.raises(ValueError):
            service.build_invocation({"command": "batch", "items": bad})


def test_text_goes_through_stdin_not_argv(computer):
    runner = enable(computer)
    secret = "пароль-sentinel-123"
    for args in (
        {"command": "type", "ref": "@a:e1", "text": secret},
        {"command": "set-value", "ref": "@a:e1", "value": secret},
        {"command": "clipboard-set", "text": secret},
    ):
        assert use(runner, **args)["ok"]
        call = [item for item in computer["calls"]() if args["command"] in item["argv"]][-1]
        assert call["stdin"] == secret and "--stdin" in call["argv"]
        assert secret not in " ".join(call["argv"])


def test_partial_text_is_not_reported_as_success_or_retried(computer):
    runner = enable(computer)
    computer["configure"](partial=True)
    result = use(runner, command="type", ref="@a:e1", text="Привет, мир", headed=True)
    assert result["ok"] is False and result["error_code"] == "ACTION_UNVERIFIED"
    assert result["retry"] == "never" and "не повторяйте" in result["hint"]
    assert sum("type" in item["argv"] for item in computer["calls"]()) == 1


def test_state_home_is_private_and_foreign_variables_are_dropped(computer):
    runner = enable(computer)
    assert use(runner, command="list-apps")["ok"]
    call = computer["calls"]()[-1]
    home = computer["path"] / "data" / "agent-desktop"
    if sys.platform == "win32":
        home /= "windows-private"
    assert call["home"] == str(home.resolve()) and call["leak"] is None
    if sys.platform == "win32":
        assert not home.exists()
    else:
        assert stat.S_IMODE(home.stat().st_mode) == 0o700


def test_chat_session_with_cursor_is_started_once_and_ended_on_revoke(computer):
    runner = enable(computer)
    assert use(runner, command="list-apps")["ok"] and use(runner, command="list-windows")["ok"]
    seen = [item["argv"] for item in computer["calls"]()]
    # курсор включается только со своей картинкой (иначе английское приветствие) и русской фразой
    assert seen[0][:2] == ["session", "start"] and "--cursor" not in seen[0]
    overlay = seen[1]
    assert overlay[:4] == ["--session", "sess-1", "cursor-overlay", "enable"]
    labels = [arg.removeprefix("--label=") for arg in overlay if arg.startswith("--label=")]
    assert labels == ["Докки"] and "--size=0.5" in overlay and "--hotspot=6,6" in overlay
    assert "--accent=#438dff" in overlay and f"--image={service.cursor_image()}" in overlay
    assert sum(1 for argv in seen if argv[:3] == ["--session", "sess-1", "cursor-overlay"]) == 1
    assert sum(1 for argv in seen if argv[:2] == ["session", "start"]) == 1
    assert seen[-1][:2] == ["--session", "sess-1"] and seen[-1][2] == "list-windows"
    service.set_consent(False)
    assert computer["calls"]()[-1]["argv"] == ["session", "end", "sess-1"]
    assert not service._sessions


def test_small_cursor_is_shipped_and_does_not_restart_during_work(computer, monkeypatch):
    assert service.cursor_image().is_file()
    with Image.open(service.cursor_image()) as image:
        assert image.format == "PNG" and image.size == (52, 52)
        alpha = image.getchannel("A")
        # остриё и обе стороны стрелки должны попасть в холст при экспорте
        assert all(alpha.getpixel(point) > 200 for point in [(6, 6), (38, 22), (22, 38)])
        assert alpha.getpixel((46, 46)) == 0
    runner = enable(computer)
    clock = [1000.0]
    monkeypatch.setattr(service.time, "monotonic", lambda: clock[0])
    assert use(runner, command="click", ref="@s1:e1")["ok"]
    clock[0] += 60
    assert use(runner, command="click", ref="@s1:e1")["ok"]
    overlays = [item["argv"] for item in computer["calls"]() if "cursor-overlay" in item["argv"]]
    assert len(overlays) == 1 and "--size=0.5" in overlays[0] and "--label=Докки" in overlays[0]


@pytest.mark.parametrize("data", [None, [{}], [{"is_primary": True, "bounds": {"height": 1}}],
                                   [{"is_primary": True, "bounds": {"x": 0, "y": 0, "width": 0, "height": 50}}]])
def test_invalid_display_bounds_have_no_pointer(data):
    assert service._primary_bounds(data) is None


def test_without_cursor_image_the_cursor_stays_off(computer, monkeypatch, tmp_path):
    monkeypatch.setattr(service, "cursor_image", lambda: tmp_path / "missing.png")
    assert use(enable(computer), command="list-apps")["ok"]
    assert not any("cursor-overlay" in item["argv"] for item in computer["calls"]())


def test_permission_denied_asks_macos_and_tells_model_to_stop(computer, monkeypatch):
    monkeypatch.setattr(service.sys, "platform", "darwin")
    asked = []
    monkeypatch.setattr(service.macos_permissions, "granted", lambda kind: False)
    monkeypatch.setattr(service.macos_permissions, "ensure", lambda kind, cancel: asked.append(kind) or False)
    computer["configure"](error={"code": "PERM_DENIED", "message": "Accessibility permission not granted"})
    result = use(enable(computer), command="list-windows")
    assert result["error_code"] == "PERM_DENIED" and result["permission"] == "accessibility"
    assert asked == ["accessibility"]
    assert "codesign" in result["hint"] and "osascript" in result["hint"]
    # английская подсказка agent-desktop больше не открывается
    assert not [item for item in computer["calls"]() if item["argv"][:1] == ["permissions"]]


def test_permission_granted_while_waiting_retries_the_command(computer, monkeypatch):
    monkeypatch.setattr(service.sys, "platform", "darwin")
    computer["configure"](error={"code": "PERM_DENIED", "message": "denied"})

    def ensure(kind, cancel):
        computer["configure"]()
        return True

    monkeypatch.setattr(service.macos_permissions, "ensure", ensure)
    result = use(enable(computer), command="list-windows")
    assert result["ok"]
    assert [argv for argv in commands(computer) if argv[0] == "list-windows"] == [["list-windows"]] * 2


def test_screenshot_without_screen_recording_asks_for_it():
    granted = {"accessibility": True}
    original = service.macos_permissions.granted
    service.macos_permissions.granted = lambda kind: granted.get(kind, False)
    try:
        assert service.permission_kind("screenshot") == "screen_recording"
        assert service.permission_kind("click") == "accessibility"
        granted["accessibility"] = False
        assert service.permission_kind("screenshot") == "accessibility"
    finally:
        service.macos_permissions.granted = original


def test_guide_drops_terminal_permission_advice():
    text = "# macOS\n\n## Requirements\n- Terminal\n\n## First contact\nrun permissions --guide\n\n## What differs on macOS\nrest"
    cleaned = service._own_permissions(text)
    assert "- Terminal" not in cleaned and "## What differs on macOS" in cleaned and "PERM_DENIED" in cleaned
    assert service._own_permissions("no sections") == "no sections"


def test_unrendered_cursor_is_not_an_error(computer):
    computer["configure"](rendered=False)
    assert use(enable(computer), command="list-apps")["ok"]
    assert service._sessions[computer["chat"]] == "sess-1"


def test_guide_is_cached(computer):
    runner = enable(computer)
    first = use(runner, command="guide")
    assert first["ok"] and "GUIDE desktop" in first["data"]["guide"] and "GUIDE platform" in first["data"]["guide"]
    count = len(computer["calls"]())
    assert use(runner, command="guide")["data"] == first["data"]
    assert len(computer["calls"]()) == count
    assert "commands-system" in use(runner, command="guide", query="commands-system")["data"]["guide"]


def test_target_app_from_app_snapshot_window_and_batch(computer):
    runner = enable(computer)
    chat = computer["chat"]
    assert service.target_app({"command": "launch", "app": "Notes"}, chat) == "Notes"
    assert service.target_app({"command": "click", "ref": "@snap1:e2"}, chat) is None
    assert use(runner, command="snapshot", app="Finder")["ok"]
    assert service.target_app({"command": "click", "ref": "@snap1:e2"}, chat) == "Finder"
    assert service.target_app({"command": "click", "ref": "@snap1:e2"}, chat + 1) is None
    assert service.target_app({"command": "focus-window", "window_id": "w-7"}, chat) is None
    assert use(runner, command="list-windows")["ok"]
    assert service.target_app({"command": "focus-window", "window_id": "w-7"}, chat) == "Finder"
    same = [{"command": "click", "ref": "@snap1:e1"}, {"command": "click", "ref": "@snap1:e2"}]
    assert service.target_app({"command": "batch", "items": same}, chat) == "Finder"
    mixed = [*same, {"command": "press", "combo": "cmd+c", "app": "Notes"}]
    assert service.target_app({"command": "batch", "items": mixed}, chat) is None
    assert service.target_app({"command": "batch", "items": "bad"}, chat) is None
    assert service.target_app({"command": "list-apps"}, chat) is None
    assert service.READ_COMMANDS == {"native-windows", "status", "list-apps", "list-windows", "list-displays", "guide"}


@pytest.mark.parametrize(
    "name",
    ["Terminal", "com.apple.Terminal", "iTerm2.app", "1Password", "System Settings", "Keychain Access", "Dokky", "Windows Terminal", "Ledger Live"],
)
def test_sensitive_apps_are_recognised_by_normalised_name(name):
    assert service.sensitive_app(name) and service.normalize_app(name) in service.SENSITIVE_APPS


def test_ordinary_apps_are_not_sensitive():
    assert not service.sensitive_app("Finder") and not service.sensitive_app(None) and not service.sensitive_app("")


@pytest.mark.parametrize(
    "code",
    [
        "STALE_REF", "AMBIGUOUS_TARGET", "PERM_DENIED", "POLICY_DENIED", "APP_NOT_FOUND", "APP_UNRESPONSIVE",
        "TIMEOUT", "ACTION_NOT_SUPPORTED", "ACTION_FAILED", "SNAPSHOT_NOT_FOUND", "ELEMENT_NOT_FOUND",
        "INVALID_ARGS", "WINDOW_NOT_FOUND", "PLATFORM_NOT_SUPPORTED", "NOTIFICATION_NOT_FOUND", "INTERNAL",
    ],
)
def test_error_code_gets_actionable_hint(computer, code):
    computer["configure"](error={"code": code, "message": "m", "suggestion": "s", "disposition": {"retry": "never"}})
    result = use(enable(computer), command="click", ref="@a:e1")
    assert result["ok"] is False and result["error_code"] == code
    assert result["hint"] and result["suggestion"] == "s" and result["retry"] == "never"


def test_windows_elevation_error_points_to_restart(computer, monkeypatch):
    runner = enable(computer)
    computer["configure"](error={"code": "ACTION_FAILED", "message": "The target process runs at a higher integrity level than this process; UIPI blocks input"})
    if sys.platform != "win32":
        assert "администратора" not in str(use(runner, command="click", ref="@a:e1"))
    monkeypatch.setattr(service.sys, "platform", "win32")
    monkeypatch.setattr(service.subprocess, "CREATE_NO_WINDOW", 0, raising=False)
    result = use(runner, command="click", ref="@a:e1")
    assert result["needs_elevation"] is True and "Перезапустить от администратора" in result["hint"]


def test_windows_process_flags(computer, monkeypatch):
    seen = {}

    class Stop(Exception):
        pass

    def popen(command, **kwargs):
        seen.update(kwargs)
        raise Stop

    monkeypatch.setattr(service.sys, "platform", "win32")
    monkeypatch.setattr(service.subprocess, "CREATE_NO_WINDOW", 0x08000000, raising=False)
    monkeypatch.setattr(service.subprocess, "Popen", popen)
    with pytest.raises(Stop):
        service.run_process(["list-apps"])
    assert seen["creationflags"] == 0x08000000 and seen["shell"] is False


def test_screenshot_is_private_attachment_and_temp_file_is_removed(computer):
    png(computer["path"] / "shot.png")
    computer["configure"](png=str(computer["path"] / "shot.png"))
    runner = enable(computer)
    result = use(runner, command="screenshot", app="Finder", window_id="w-7")
    assert result["ok"] and result["data"]["attachment_id"] and "path" not in result["data"]
    path = next(a for a in commands(computer) if a[0] == "screenshot")[-1]
    assert not __import__("pathlib").Path(path).exists()
    client = TestClient(create_app())
    response = client.get(result["data"]["image_url"])
    assert response.status_code == 200 and response.content.startswith(b"\x89PNG")
    storage.set_setting("dokky_user", {"id": "user-b"})
    assert client.get(result["data"]["image_url"]).status_code == 404


def test_large_screenshot_is_downscaled_and_invalid_is_rejected(computer):
    png(computer["path"] / "big.png", (4000, 3000))
    computer["configure"](png=str(computer["path"] / "big.png"))
    runner = enable(computer)
    result = use(runner, command="screenshot")
    assert result["ok"] and result["data"]["width"] == 4000
    content = TestClient(create_app()).get(result["data"]["image_url"]).content
    with Image.open(io.BytesIO(content)) as image:
        assert max(image.size) <= 2000
    (computer["path"] / "fake.png").write_bytes(b"not an image")
    computer["configure"](png=str(computer["path"] / "fake.png"))
    assert use(runner, command="screenshot")["ok"] is False


def test_consent_api_does_not_accept_truthy_strings(computer):
    client = TestClient(create_app())
    assert client.put("/api/computer/consent", json={"enabled": "true"}).status_code == 422
    assert service.consent_enabled()
    assert client.put("/api/computer/consent", json={"enabled": True}).status_code == 200
    assert service.consent_enabled()
    assert client.put("/api/computer/consent", json={"enabled": False}).status_code == 200
    assert service._revoked.is_set()


def test_missing_active_task_cancel_and_owner_switch_deny(computer):
    runner = enable(computer)
    standalone = ToolRunner(computer["path"], computer["project"])
    assert use(standalone, command="list-apps")["ok"] is False
    storage.set_setting("dokky_user", {"id": "user-b"})
    assert use(runner, command="list-apps")["ok"] is False
    storage.set_setting("dokky_user", {"id": "user-a"})
    with storage.db() as conn:
        conn.execute("UPDATE turns SET status='completed' WHERE id=?", (computer["turn"],))
    assert use(runner, command="list-apps")["ok"] is False
    runner.cancel_event.set()
    assert use(runner, command="list-apps")["cancelled"]
    assert not computer["calls"]()


def test_process_timeout_and_cancellation_do_not_leave_processes(computer):
    computer["configure"](sleep=30)
    with pytest.raises(service.ComputerUseTimeout, match="отведённое время"):
        service.run_process(["list-apps"], timeout=1)
    stop = threading.Event()
    timer = threading.Timer(0.2, stop.set)
    timer.start()
    try:
        with pytest.raises(ValueError, match="остановлено"):
            service.run_process(["list-apps"], cancel_event=stop)
    finally:
        timer.join()


def test_output_is_bounded_and_garbage_is_rejected(computer):
    computer["configure"](big=True)
    with pytest.raises(ValueError):
        service.run_process(["list-apps"])
    computer["configure"](garbage=True)
    with pytest.raises(ValueError, match="Некорректный"):
        service.run_process(["list-apps"])


def test_one_action_at_a_time(computer):
    runner = enable(computer)
    assert service._device_lock.acquire(blocking=False)
    try:
        assert use(runner, command="list-apps")["ok"] is False
    finally:
        service._device_lock.release()
    assert use(runner, command="list-apps")["ok"]


def test_revoked_consent_stops_running_call(computer):
    computer["configure"](sleep=5)
    runner = enable(computer)
    timer = threading.Timer(0.3, lambda: service.set_consent(False))
    timer.start()
    try:
        assert use(runner, command="list-apps")["ok"] is False
    finally:
        timer.join()


def test_status_reports_permissions_and_links(computer):
    status = service.status()
    assert status["native_available"] and status["accessibility"] is True and status["screen_capture"] is False
    assert status["ok"] is (sys.platform != "darwin")
    assert status["permissions"]["screen_recording"] == "denied"
    if sys.platform == "darwin":
        assert status["settings_links"]["accessibility"].startswith("x-apple.systempreferences:")


def test_status_without_binary_is_not_available(computer, monkeypatch):
    def missing():
        raise ValueError("нет")

    monkeypatch.setattr(service, "binary_path", missing)
    status = service.status()
    assert status["ok"] is False and status["native_available"] is False


@pytest.mark.parametrize("profile", ["ask", "trusted", "full"])
def test_screen_access_is_not_asked_again_or_extended(computer, profile):
    runner = computer["runner"]
    runner.review_actions = True
    storage.set_setting("permission_profile:user-a", profile)
    storage.set_setting("permission_full_account:user-a", True)
    service.set_screen_requests(True)
    request = {"command": "native-screen"}
    pending = runner.run("computer.use", request)
    assert pending["approval_required"] and not pending["review"]
    assert use(runner, **request)["ok"]
    deadline = runner.computer_session._screen_until
    for args in [request, {"command": "launch", "app": "com.apple.TextEdit"},
                 {"command": "snapshot", "app": "Notes"}, {"command": "click", "ref": "@snap1:e2"}]:
        assert runner.run("computer.use", args)["ok"]
    assert runner.computer_session._screen_until == deadline
    service.set_screen_requests(False)
    assert runner.run("computer.use", args)["blocked"]


def test_sensitive_names_are_never_linked_to_an_approved_app(computer):
    service._link_apps(computer["chat"], "Notes", "Terminal")
    assert service.app_key("Terminal", computer["chat"]) == "terminal"
    service._link_apps(computer["chat"], "Notes", "com.apple.Notes")
    assert service.app_key("com.apple.Notes", computer["chat"]) == service.app_key("Notes", computer["chat"])


@pytest.mark.parametrize("args", [
    {"command": "launch", "app": "Terminal"},
    {"command": "click", "ref": "@abc:e3"},
    {"command": "mouse-click", "x": 1, "y": 2},
    {"command": "type", "ref": "@abc:e1", "text": "Привет, мир!"},
])
def test_full_access_never_asks_for_computer_use(computer, args):
    runner = enable(computer)
    storage.set_setting("permission_profile", "allow-all")
    storage.set_setting("permission_profile:user-a", "full")
    storage.set_setting("permission_full_account:user-a", True)
    result = runner.run("computer.use", args)
    assert not result.get("approval_required") and not result.get("blocked")


def test_long_russian_text_is_limited_in_bytes():
    with pytest.raises(ValueError, match="байт"):
        service.build_invocation({"command": "type", "ref": "@a:e1", "text": "я" * 6000})
    assert service.build_invocation({"command": "type", "ref": "@a:e1", "text": "я" * 4000}).argv[-1] == "--stdin"


def test_launch_of_another_app_does_not_inherit_the_grant():
    assert service.same_app("com.apple.TextEdit", "TextEdit")
    assert service.same_app("notepad", "Notepad")
    assert service.same_app("Visual Studio Code", "Code")
    assert not service.same_app("Notes", "Mail")


@pytest.mark.parametrize("profile", ["ask", "trusted", "full"])
def test_native_window_exact_approval_and_single_use(computer, monkeypatch, profile, mock_window_commands):
    from pathlib import Path

    calls = []

    def native(argv, **kwargs):
        assert kwargs["native"]
        calls.append(argv)
        if argv[0] == "native-windows":
            return {"ok": True, "windows": [{"window": "47", "pid": 7, "app": "Notes"},
                                            {"window": "48", "pid": 8, "app": "Terminal"}]}
        if argv[0] == "native-view":
            png(Path(argv[-1]))
            return {"ok": True, "digest": "a" * 64}
        return {"ok": True}

    runner = enable(computer)
    runner.review_actions = True
    storage.set_setting("permission_profile:user-a", profile)
    storage.set_setting("permission_full_account:user-a", True)
    monkeypatch.setattr(service, "run_process", native)
    windows = use(runner, command="native-windows")["windows"]
    assert len(windows) == 1
    assert not use(runner, command="mouse-click", x=1, y=2).get("ok")
    request = dict(command="native-view", **windows[0])
    pending = runner.run("computer.use", request)
    assert pending["approval_required"] and not pending["review"]
    assert runner.run("computer.use", {**request, "app": "Mail"})["blocked"]
    assert len(calls) == 1
    older = use(runner, **request)["data"]
    frame = runner.run("computer.use", request)["data"]
    assert frame["attachment_id"] and frame["vision_transport"] == "requested"
    click = dict(command="native-click", app="Notes", window_id=frame["window_id"], x=300, y=100)
    assert runner.run("computer.use", {**click, "window_id": older["window_id"]})["blocked"]
    assert runner.run("computer.use", {**click, "window_id": request["window_id"]})["blocked"]
    assert runner.run("computer.use", click)["ok"]
    assert use(runner, **click)["blocked"]
    assert calls[-1][-3:] == ["a" * 64, "300", "100"]
    other = runner.run("computer.use", {"command": "native-windows"})["windows"][0]
    assert other["window_id"] != request["window_id"]
    next_frame = runner.run("computer.use", dict(command="native-view", **other))["data"]
    fill = dict(click, command="native-fill", text="тест", window_id=next_frame["window_id"])
    assert runner.run("computer.use", fill)["ok"]
    assert runner.run("computer.use", request)["ok"]
    assert runner.run("computer.use", {"command": "native-screen"})["approval_required"]
    service.set_consent(False)
    service.set_consent(True)
    assert not use(runner, **request).get("ok")


@pytest.mark.parametrize("failure", ["timeout", "twice", "revoked", "stop", "permission", "windows"])
def test_only_mac_capture_can_retry_once_with_the_same_grant(computer, monkeypatch, failure, mock_window_commands):
    from pathlib import Path

    calls = []
    runner = computer["runner"]

    def native(argv, **kwargs):
        if argv[0] == "native-windows":
            return {"ok": True, "windows": [{"app": "Notes", "window": "47", "pid": 7}]}
        calls.append((argv, kwargs["timeout"]))
        if argv[0] == "native-click":
            raise service.ComputerUseTimeout("timeout")
        assert argv[0] == "native-view"
        if len(calls) == 1 or failure == "twice":
            if failure == "revoked":
                service.set_consent(False)
                service.set_consent(True)
            if failure == "stop":
                runner.cancel_event.set()
            if failure == "permission":
                return {"ok": False, "error": "Нет прав на снимок"}
            Path(argv[-1]).write_bytes(b"unfinished")
            raise service.ComputerUseTimeout("timeout")
        png(Path(argv[-1]))
        return {"ok": True, "digest": "a" * 64}

    monkeypatch.setattr(service, "run_process", native)
    monkeypatch.setattr(service.windows, "sys", SimpleNamespace(platform="win32" if failure == "windows" else "darwin"))
    [item] = runner.run("computer.use", {"command": "native-windows"})["windows"]
    request = dict(command="native-view", **item)
    assert runner.run("computer.use", request)["approval_required"]
    result = use(runner, **request)
    assert len(calls) == (2 if failure in {"timeout", "twice"} else 1)
    assert sum(seconds for _, seconds in calls) <= 12
    assert all(not Path(args[-1]).exists() for args, _ in calls)
    if failure != "timeout":
        assert not result["ok"]
        return
    assert calls[0][0][:-1] == calls[1][0][:-1]
    assert calls[0][0][-1] != calls[1][0][-1]
    click = dict(command="native-click", app="Notes", window_id=result["data"]["window_id"], x=30, y=40)
    assert not runner.run("computer.use", click)["ok"]
    assert len(calls) == 3
    assert runner.run("computer.use", click)["blocked"]


def test_window_access_is_not_shared_by_app_pid_or_turn(computer, monkeypatch, mock_window_commands):
    from pathlib import Path

    items = [{"app": "Notes", "window": "47", "pid": 7}, {"app": "Notes", "window": "48", "pid": 7}]

    def native(argv, **kwargs):
        if argv[0] == "native-windows":
            return {"ok": True, "windows": items}
        assert argv[0] == "native-view"
        png(Path(argv[-1]))
        return {"ok": True, "digest": "a" * 64}

    monkeypatch.setattr(service, "run_process", native)
    runner = computer["runner"]

    def views():
        return [dict(command="native-view", **item) for item in
                runner.run("computer.use", {"command": "native-windows"})["windows"]]

    first, second = views()
    assert use(runner, **first)["ok"]
    assert runner.run("computer.use", second)["approval_required"]
    with pytest.raises(ValueError, match="Нет разрешения"):
        runner.computer_session.run(second)
    with storage.db() as conn:
        turn = conn.execute("INSERT INTO turns(chat_id,status) VALUES (?,'running')", (computer["chat"],)).lastrowid
    other = ToolRunner(computer["path"], computer["project"], turn)
    assert other.run("computer.use", first, approved=True)["blocked"]
    items[0]["pid"] = 9
    replacement = views()[0]
    assert runner.run("computer.use", replacement)["approval_required"]
    assert runner.run("computer.use", first)["blocked"]
    assert use(runner, **replacement)["ok"]
    runner.computer_session.close(computer["chat"])
    assert runner.run("computer.use", replacement)["blocked"]
    assert runner.run("computer.use", views()[0])["approval_required"]


@pytest.mark.parametrize("count", [1, 2])
def test_native_open_grants_only_an_unambiguous_window(computer, monkeypatch, count, mock_window_commands):
    from pathlib import Path

    app = "com.apple.TextEdit"
    items = [{"app": "TextEdit", "bundle": app, "window": str(i), "pid": 7} for i in range(count)]

    def native(argv, **kwargs):
        if argv == ["native-open", app]:
            return {"ok": True, "windows": items}
        assert argv[0] == "native-view"
        png(Path(argv[-1]))
        return {"ok": True, "digest": "a" * 64}

    monkeypatch.setattr(service, "run_process", native)
    monkeypatch.setattr(service.windows, "sys", SimpleNamespace(platform="darwin"))
    runner = computer["runner"]
    request = {"command": "native-open", "app": app}
    assert runner.run("computer.use", request)["approval_required"]
    for item in use(runner, **request)["windows"]:
        result = runner.run("computer.use", dict(command="native-view", **item))
        assert result["ok"] if count == 1 else result["approval_required"]


@pytest.mark.parametrize("extra", [{"x": -1}, {"y": 1000}, {"x": False}, {"text": "a\nb"}, {"app": ""}])
def test_native_fill_rejects_invalid_input(extra):
    with pytest.raises(ValueError):
        service.build_invocation(dict(command="native-fill", window_id="a"*24, app="Notes", x=1, y=1, text="ok") | extra)


def test_screen_scope_is_explicit_short_lived_and_revocable(computer):
    runner = computer["runner"]
    storage.set_setting("permission_profile:user-a", "full")
    storage.set_setting("permission_full_account:user-a", True)
    mouse = {"command": "mouse-click", "x": 51, "y": 123}
    assert not use(runner, **mouse).get("ok")
    assert not computer["calls"]()
    assert not service.screen_requests_enabled()
    assert use(runner, command="native-screen")["blocked"]
    service.set_screen_requests(True)
    computer["configure"](png=str(png(computer["path"] / "screen.png")))
    assert runner.run("computer.use", {"command": "native-screen"})["approval_required"]
    assert runner.run("computer.use", {"command": "screen-view"})["blocked"]
    with pytest.raises(ValueError, match="Нужно разрешение"):
        runner.computer_session.run({"command": "native-screen"})
    assert use(runner, command="native-screen")["scope"] == "screen"
    assert use(runner, **mouse)["ok"]
    shot = use(runner, command="screen-view")["data"]
    assert shot["vision_transport"] == "requested"
    assert shot["screen_bounds"] == {"x": 0, "y": 0, "width": 1440, "height": 900}
    assert runner.run("computer.use", {"command": "screen-view"})["ok"]
    runner.computer_session._screen_until = 0
    assert not use(runner, **mouse).get("ok")
    assert use(runner, command="native-screen")["ok"]
    service.set_consent(False)
    service.set_consent(True)
    assert not use(runner, **mouse).get("ok")


def test_open_cannot_grant_access_after_revocation(computer, monkeypatch, mock_window_commands):
    app = "com.apple.TextEdit"

    def native(argv, **kwargs):
        if argv[0] == "native-open":
            service.set_consent(False)
            service.set_consent(True)
        return {"ok": True, "windows": [{"app": "TextEdit", "bundle": app, "window": "47", "pid": 7}]}

    monkeypatch.setattr(service, "run_process", native)
    monkeypatch.setattr(service.windows, "sys", SimpleNamespace(platform="darwin"))
    runner = computer["runner"]
    assert not use(runner, command="native-open", app=app)["ok"]
    [item] = runner.run("computer.use", {"command": "native-windows"})["windows"]
    assert runner.run("computer.use", dict(command="native-view", **item))["approval_required"]


def test_window_and_screen_questions_explain_one_consent():
    from koddi.policy.describe import describe_action

    for command in ("native-view", "native-open", "native-screen"):
        args = {"command": command}
        if command != "native-screen":
            args["app"] = "TextEdit"
        if command == "native-view":
            args["window_id"] = "c" * 24
        card = describe_action("computer.use", args)
        text = " ".join(card[k] for k in ("title", "target", "detail")).lower()
        assert "модели" in text and "снимки" in text and "чате" in text and "конца хода" in text
        assert command not in text and "c" * 24 not in text
        assert ("5 минут" in text) == (command == "native-screen")


def test_native_open_only_launches_installed_app_by_id(monkeypatch):
    monkeypatch.setattr(service.sys, "platform", "darwin")
    for value in ("com.apple.Terminal", "com.apple.TextEdit/../x", "file:///tmp/test", "com.apple.ScriptEditor2"):
        with pytest.raises(ValueError):
            service.build_invocation({"command": "native-open", "app": value})
    args = {"command": "native-open", "app": "com.apple.TextEdit"}
    assert service.build_invocation(args).command == "native-open"
    with pytest.raises(ValueError):
        service.build_invocation({**args, "options": {"arg": ["x"]}})
    monkeypatch.setattr(service.sys, "platform", "win32")
    with pytest.raises(ValueError):
        service.build_invocation(args)


def test_screen_switch_is_strict_and_per_owner(computer):
    client = TestClient(create_app())
    url = "/api/computer/screen-requests"
    assert client.put(url, json={"enabled": 1}).status_code == 422
    assert client.put(url, json={"enabled": True}).json()["screen_requests"] is True
    assert not computer["runner"].run("computer.use", {"command": "native-screen"}).get("ok")
    storage.set_setting("dokky_user", {"id": "user-b"})
    assert not service.screen_requests_enabled()
    storage.set_setting("dokky_user", {"id": "user-a"})
    service.set_consent(False)
    assert not service.screen_requests_enabled()
    assert client.put(url, json={"enabled": True}).status_code == 422


def test_closing_turn_ends_cursor_and_revokes_screen(computer):
    runner = enable(computer)
    assert use(runner, command="list-windows")["ok"]
    runner.computer_session.close(computer["chat"])
    assert computer["calls"]()[-1]["argv"] == ["session", "end", "sess-1"]
    assert not use(runner, command="mouse-click", x=1, y=2).get("ok")


def test_pointer_failure_cannot_prevent_revocation(computer, monkeypatch):
    session = enable(computer).computer_session
    scope = (session.owner, computer["chat"], session.turn_id)
    window = service.windows.Window(scope, "Notes", "5", 1, float("inf"))
    service.windows._allowed.add(window.key)

    def failed(*args):
        raise OSError("kill")

    monkeypatch.setattr(service, "_hide_pointer", failed)
    with pytest.raises(OSError, match="kill"):
        session.close(computer["chat"])
    assert not session._has_screen()
    assert window.key not in service.windows._allowed


def test_pointer_returns_before_fade_and_stops_on_cancel(computer, monkeypatch):
    if sys.platform == "linux":
        monkeypatch.setattr(service, "sys", SimpleNamespace(platform="darwin"))
    folder = computer["path"]
    helper = folder / ("DokkyWindow.exe" if sys.platform == "win32" else "DokkyWindow")
    helper.write_text(f'#!{sys.executable}\nimport time\nprint(\'{{"ok":true,"cursor":"point"}}\', flush=True)\ntime.sleep(10)\n')
    helper.chmod(0o700)
    monkeypatch.setattr(service, "NATIVE", folder)
    cancel = threading.Event()
    try:
        previous = None
        for action in ("native-click", "native-fill"):
            result = service.run_process([action], native=True, cancel_event=cancel, timeout=2)
            assert result["cursor"] == "point"
            if previous is not None:
                assert previous.wait(timeout=1) != 0
            previous = service._pointer
            assert previous and previous.poll() is None
        cancel.set()
        assert previous.wait(timeout=1) != 0
        service.run_process(["native-click"], native=True, timeout=2)
        last = service._pointer
        service.end_sessions()
        assert last and last.wait(timeout=1) != 0
        session = service.ComputerSession(computer["turn"], computer["project"], threading.Event())
        service._revoked.clear()
        service.run_process(["native-click"], native=True, cancel_event=session.cancel_event, timeout=2)
        last = service._pointer
        other = service.ComputerSession(42, None, threading.Event())
        other.close(42)
        assert last and last.poll() is None
        session.close(computer["chat"])
        assert last.wait(timeout=1) != 0
    finally:
        service._hide_pointer()

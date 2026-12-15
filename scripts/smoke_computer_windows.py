"""Приёмка на рабочем столе Windows. Проверяем только два своих окна и не читаем содержимое других."""

import argparse
import ctypes
from ctypes import wintypes
import json
import os
import subprocess
import sys
import tempfile
import time
import uuid
from contextlib import ExitStack, contextmanager
from pathlib import Path


@contextmanager
def fixture(folder: Path, cover=False, *, pair=False):
    key = "cover" if cover else "window"
    options = ["pair"] if pair else ["cover"] if cover else []
    child = subprocess.Popen([str(folder / "WindowFixture.exe"), str(folder), *options])
    try:
        for _ in range(100):
            if (folder / key).exists() and (folder / key).stat().st_size:
                break
            if child.poll() is not None:
                raise RuntimeError("Окно не запустилось")
            time.sleep(.1)
        time.sleep(.5)
        yield [(folder / key).read_text(encoding="utf-8-sig"), str(child.pid), "WindowFixture"]
    finally:
        if child.poll() is None:
            child.terminate()
            child.wait(timeout=10)


def isolated_smoke(helper):
    import win32api
    import win32con
    import win32event
    import win32gui
    import win32process
    import win32service

    name = "DokkyTest" + uuid.uuid4().hex
    access = (win32con.DESKTOP_CREATEWINDOW | win32con.DESKTOP_READOBJECTS |
              win32con.DESKTOP_WRITEOBJECTS | win32con.DESKTOP_ENUMERATE)
    desktop = win32service.CreateDesktop(name, 0, access, None)
    try:
        info = win32process.STARTUPINFO()
        info.lpDesktop = "WinSta0\\" + name
        command = [sys.executable, __file__, "--helper", str(helper), "--desktop", name]
        # на неактивном столе GetCursorPos недоступен, поэтому наблюдаем из родительского процесса
        position = win32api.GetCursorPos()
        focus = win32gui.GetForegroundWindow()
        child, _, _, _ = win32process.CreateProcess(
            None, subprocess.list2cmdline(command), None, None, False, subprocess.CREATE_NO_WINDOW,
            None, None, info,
        )
        moved = switched = False
        samples = 0
        while win32event.WaitForSingleObject(child, 10) == win32event.WAIT_TIMEOUT:
            samples += 1
            moved |= win32api.GetCursorPos() != position
            switched |= win32gui.GetForegroundWindow() != focus
        assert win32process.GetExitCodeProcess(child) == 0, "Ошибка проверки на отдельном рабочем столе"
        assert samples and not moved, "Указатель сдвинулся. Не двигайте мышью во время проверки"
        assert not switched, "Сменился фокус окна"
        print(f"Отдельный рабочий стол, замеров указателя и фокуса: {samples}")
    finally:
        desktop.CloseDesktop()


def smoke(helper, folder, cover, *, observed=False):
    user32 = ctypes.windll.user32
    user32.GetForegroundWindow.restype = ctypes.c_void_p
    csc = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    src = Path(__file__).parent / "computer/WindowFixture.cs"
    subprocess.run([str(csc), "/nologo", "/codepage:65001", "/target:winexe", "/r:System.Drawing.dll",
                    "/r:System.Windows.Forms.dll", "/out:" + str(folder / "WindowFixture.exe"), str(src)], check=True)

    def position():
        point = wintypes.POINT()
        assert user32.GetCursorPos(ctypes.byref(point))
        return point.x, point.y

    def call(command, *args, text=""):
        pointer = None if observed else position()
        before = user32.GetForegroundWindow()
        result = subprocess.run([helper, command, *map(str, args)], check=True, input=text.encode("utf-8"),
                                capture_output=True, timeout=15, creationflags=subprocess.CREATE_NO_WINDOW)
        if not observed:
            assert pointer == position(), "Указатель сдвинулся. Не двигайте мышью во время проверки"
        assert before == user32.GetForegroundWindow(), "Сменился фокус окна"
        return json.loads(result.stdout)

    with ExitStack() as stack:
        target = stack.enter_context(fixture(folder, pair=cover == "pair"))
        if cover is True:
            stack.enter_context(fixture(folder, cover=True))
        assert any([w["window"], str(w["pid"]), w["app"]] == target for w in call("native-windows")["windows"])
        digest = call("native-view", *target, folder / "first.png")["digest"]
        assert not call("native-click", target[0], os.getpid(), target[2], digest, 500, 250)["ok"]
        assert not call("native-click", *target, digest, 50, 50)["ok"]
        assert not call("native-click", *target, "0"*64, 500, 250)["ok"]
        assert not (folder / "clicked").exists()
        start = time.monotonic()
        click = call("native-click", *target, digest, 500, 250)
        assert click["ok"] and click["cursor"] == ("occluded" if cover else "point") and (folder / "clicked").exists(), click
        if not cover:
            assert time.monotonic() - start > 2.5, "Стрелка закрылась слишком рано"
        assert not call("native-click", *target, digest, 500, 250)["ok"]
        frame = call("native-view", *target, folder / "second.png")["digest"]
        assert frame != digest
        assert not call("native-fill", *target, frame, 500, 760, text="Тест")["ok"]
        fill = call("native-fill", *target, frame, 500, 510, text="Тест")
        assert fill["ok"] and fill["cursor"] == ("occluded" if cover else "point"), fill
        filled = call("native-view", *target, folder / "filled.png")["digest"]
        assert filled != frame
        assert not call("native-fill", *target, filled, 500, 510, text="Дубль")["ok"]
        assert (folder / "text").read_text(encoding="utf-8-sig") == "Тест"
        assert not (folder / "unsafe").exists() and not (folder / "wrong-window").exists()
        user32.ShowWindow(ctypes.c_void_p(int(target[0])), 7)
        assert not call("native-view", *target, folder / "minimized.png")["ok"]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--helper", type=Path, required=True)
    parser.add_argument("--isolated", action="store_true", help="пустой рабочий стол без переключения экрана")
    parser.add_argument("--desktop", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if sys.platform != "win32" or not args.helper.is_file():
        parser.error("Нужны Windows и путь к собранному DokkyWindow.exe")
    if args.isolated:
        isolated_smoke(args.helper.resolve())
    else:
        if args.desktop:
            import win32api
            import win32con
            import win32service

            current = win32service.GetThreadDesktop(win32api.GetCurrentThreadId())
            if not args.desktop.startswith("DokkyTest") or win32service.GetUserObjectInformation(current, win32con.UOI_NAME) != args.desktop:
                parser.error("Не удалось изолировать тестовые окна")
        for cover in (False, True, "pair"):
            with tempfile.TemporaryDirectory(prefix="dokky-test-") as tmp:
                smoke(args.helper.resolve(), Path(tmp), cover, observed=bool(args.desktop))
    print("Видимое и перекрытое окно, курсор, фокус, ввод, запрет пароля и устаревшего кадра проверены")

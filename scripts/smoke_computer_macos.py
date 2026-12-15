"""Проверка DokkyWindow только на своём тестовом окне без передачи изображений в сеть."""

import argparse
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path


def window(folder, cover=False):
    import AppKit as kit
    import objc

    class Actions(kit.NSObject):
        @objc.IBAction
        def confirm_(self, sender):
            (folder / "clicked").write_text("ok")
            sender.setTitle_("Готово")

    class TestPanel(kit.NSPanel):
        def canBecomeKeyWindow(self):
            return False

        def canBecomeMainWindow(self):
            return False

    app = kit.NSApplication.sharedApplication()
    app.setActivationPolicy_(kit.NSApplicationActivationPolicyAccessory)
    view = TestPanel.alloc().initWithContentRect_styleMask_backing_defer_(
        kit.NSMakeRect(120, 120, 400, 240), kit.NSWindowStyleMaskTitled | kit.NSWindowStyleMaskNonactivatingPanel,
        kit.NSBackingStoreBuffered, False
    )
    view.setHidesOnDeactivate_(False)
    view.setLevel_(kit.NSFloatingWindowLevel if cover else kit.NSNormalWindowLevel)
    view.setIgnoresMouseEvents_(cover)
    view.setTitle_("Докки • тест управления")
    target = Actions.alloc().init()
    button = kit.NSButton.alloc().initWithFrame_(kit.NSMakeRect(80, 60, 240, 40))
    button.setTitle_("Проверить")
    button.setBezelStyle_(kit.NSBezelStyleRounded)
    button.setTarget_(target)
    if not cover:
        button.setAction_("confirm:")
    field = kit.NSTextField.alloc().initWithFrame_(kit.NSMakeRect(80, 150, 240, 30))
    view.contentView().addSubview_(button)
    view.contentView().addSubview_(field)
    view.center()
    view.orderFrontRegardless()
    (folder / ("cover" if cover else "window")).write_text(json.dumps([view.windowNumber(), view.frame().size.height]))
    app.run()


def check(helper, folder, proc):
    for _ in range(600):
        if (folder / "window").is_file():
            break
        if proc.poll() is not None:
            raise RuntimeError("Тестовое окно не запустилось")
        time.sleep(0.1)
    wid, height = json.loads((folder / "window").read_text())
    time.sleep(1)

    def call(*args, text=None):
        data = subprocess.run([helper, *map(str, args)], input=text or "", capture_output=True, text=True, timeout=25)
        if data.returncode:
            raise RuntimeError(data.stderr[:1500])
        return json.loads(data.stdout)

    windows = call("native-windows")
    if not windows.get("ok"):
        raise RuntimeError(windows.get("error"))
    item = next(w for w in windows["windows"] if w["pid"] == proc.pid and w["window"] == str(wid))
    ref = [wid, proc.pid, item["app"]]
    image = folder / "first.png"
    frame = call("native-view", *ref, image)
    assert frame["ok"] and image.stat().st_size > 1000, frame
    print("Окно и снимок проверены", flush=True)
    y = round((1 - 80/height)*1000)
    assert not call("native-click", *ref, "0"*64, 500, y)["ok"]
    assert not (folder / "clicked").exists()
    import AppKit as kit
    import ctypes

    last_event = ctypes.CDLL("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics").CGEventSourceSecondsSinceLastEventType
    last_event.restype = ctypes.c_double
    last_event.argtypes = [ctypes.c_int32, ctypes.c_uint32]

    def focus():
        return kit.NSWorkspace.sharedWorkspace().frontmostApplication().processIdentifier(), tuple(kit.NSEvent.mouseLocation()), time.monotonic()

    def verify_focus(before):
        after = focus()
        assert after[0] == before[0], ("Изменился фокус", after[0] == proc.pid)
        if after[1] != before[1]:
            age = min(last_event(source, kind) for source in (0, 1) for kind in (5, 6, 7, 27))
            assert age <= after[2] - before[2] + 0.1, (
                "Указатель переместился без движения мыши", tuple(round(b-a, 2) for a,b in zip(before[1], after[1]))
            )
            print("Во время теста мышью пользовались, проверен только фокус", flush=True)
        else:
            print("Фокус и курсор не изменились", flush=True)

    sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "backend"))
    from koddi.computer_use import service
    from unittest.mock import patch

    before = focus()
    with patch.object(service, "NATIVE", helper.parent), patch.object(service, "data_dir", return_value=folder):
        args = ["native-click", *ref, frame["digest"], 500, y]
        result = service.run_process(list(map(str, args)), native=True)
    print(f"Ответ на нажатие через {time.monotonic() - before[2]:.2f} с", flush=True)
    verify_focus(before)
    time.sleep(1.5)
    assert result["ok"] and (folder / "clicked").exists(), result
    if (folder / "cover").exists():
        assert result["cursor"] == "occluded" and service._pointer is None, result
    else:
        assert result["cursor"] == "point", result
        pointer = service._pointer
        assert pointer and pointer.poll() is None, "Курсор исчез слишком рано"
        assert pointer.wait(timeout=3) == 0
        print(f"Окно указателя закрылось через {time.monotonic() - before[2]:.2f} с", flush=True)
    print("Курсор", result["cursor"], flush=True)
    assert not call("native-click", *ref, frame["digest"], 500, y)["ok"]
    print("Нажатие и запрет повтора устаревшего кадра проверены", flush=True)
    frame = call("native-view", *ref, folder / "second.png")
    before = focus()
    result = call("native-fill", *ref, frame["digest"], 500, round((1 - 165/height)*1000), text="Тест")
    verify_focus(before)
    assert result["ok"], result
    assert frame["digest"] != call("native-view", *ref, folder / "third.png")["digest"]
    print("Ввод и изменение изображения проверены")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--window", type=Path)
    parser.add_argument("--helper", type=Path)
    parser.add_argument("--cover", action="store_true")
    args = parser.parse_args()
    if args.window:
        window(args.window, args.cover)
    elif args.helper:
        with tempfile.TemporaryDirectory() as temp:
            child = subprocess.Popen([sys.executable, __file__, "--window", temp])
            try:
                if args.cover:
                    for _ in range(100):
                        if (Path(temp) / "window").exists():
                            break
                        time.sleep(0.1)
                    cover = subprocess.Popen([sys.executable, __file__, "--window", temp, "--cover"])
                    try:
                        for _ in range(100):
                            if (Path(temp) / "cover").exists():
                                break
                            time.sleep(0.1)
                        assert (Path(temp) / "cover").exists()
                        check(args.helper.resolve(), Path(temp), child)
                    finally:
                        cover.terminate()
                        cover.wait(timeout=10)
                else:
                    check(args.helper.resolve(), Path(temp), child)
            finally:
                child.terminate()
                child.wait(timeout=10)
    else:
        parser.error("Укажите --helper")

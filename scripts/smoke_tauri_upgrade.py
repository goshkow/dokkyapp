"""Exercise two starts of a Windows executable, portable archive, macOS app or Linux installation."""
from __future__ import annotations

import ctypes
import json
import os
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

from koddi import __version__
from smoke_tauri_ready import check_pending, wait_ready


def check_browser(app: Path):
    """Run the shipped agent browser offline using only the binaries in this package."""
    driver = app / "playwright/driver"
    node = driver / ("node.exe" if sys.platform == "win32" else "node")
    env = dict(os.environ, PLAYWRIGHT_BROWSERS_PATH="0")
    subprocess.run([node, "-e", """
        const {chromium} = require('./package');
        (async () => {
            const browser = await chromium.launch({headless:true, args:['--disable-gpu']});
            try {
                const page = await browser.newPage();
                await page.setContent('<button onclick="this.textContent=42">Test</button>');
                await page.locator('button').click();
                if (await page.locator('button').textContent() !== '42') throw Error('DOM');
            } finally { await browser.close(); }
        })().catch(error => { console.error(error); process.exitCode = 1; });
    """], cwd=driver, env=env, check=True, timeout=40)
    print("Bundled Chromium and agent driver OK", flush=True)


def check_linux_paint(screenshot: Path) -> None:
    """Wait for actual text and controls inside the fixed Xvfb test window."""
    from PIL import Image

    start = time.monotonic()
    while True:
        subprocess.run(["import", "-window", "root", screenshot], timeout=15, check=True)
        with Image.open(screenshot) as image:
            # The 1000x660 fixture starts at (20, 30). Ignore the window
            # frame, the splash logo, and the cursor in an otherwise blank view.
            luminance = image.convert("L")
            assert image.width >= 1020 and image.height >= 710
            sidebar = luminance.crop((40, 90, 260, 660)).histogram()
            body = luminance.crop((310, 310, 980, 615)).histogram()
            if sum(sidebar[110:]) > 120 and sum(body[110:]) > 350:
                print(f"Painted controls in {time.monotonic() - start:.2f}s after ready", flush=True)
                return
        if time.monotonic() - start > 10:
            raise AssertionError("WebKit signalled ready but the application did not paint")
        time.sleep(.25)


def windows_window(profile: Path):
    from ctypes import wintypes

    sync = ctypes.WinDLL("kernel32", use_last_error=True)
    sync.OpenProcess.restype = wintypes.HANDLE
    sync.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    sync.CloseHandle.argtypes = [wintypes.HANDLE]
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        try:
            pid = json.loads((profile / "updates/ready.json").read_bytes())["pid"]
        except (FileNotFoundError, PermissionError):
            time.sleep(.1)
            continue
        handle = sync.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())

        def wait():
            try:
                assert sync.WaitForSingleObject(handle, 20000) == 0
            finally:
                sync.CloseHandle(handle)

        return pid, wait
    raise AssertionError("Portable launcher did not produce an interactive window")


def check(package: Path, tmp: Path):
    windows = sys.platform == "win32"
    env = dict(os.environ, KODDI_INTERNAL_TEST="1")
    for key in ("KODDI_PORT", "KODDI_DATA_DIR", "KODDI_PORTABLE", "DOKKY_PYTHON",
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"):
        env.pop(key, None)
    portable = windows and package.suffix.lower() == ".zip"
    if portable:
        with zipfile.ZipFile(package) as archive:
            archive.extractall(tmp)
        root = tmp / "Dokky"
        assert (root / "portable.dokky").exists()
        active = json.loads((root / "current.json").read_bytes())
        assert active["dir"] == f"app-{__version__}"
        assert (root / active["dir"] / "dokky-backend.exe").is_file()
        check_browser(root / active["dir"])
        exe = root / "Dokky.exe"
        profile = root / ".koddi-data"
        env["LOCALAPPDATA"] = str(tmp / "Local")
    else:
        profile = tmp / "profile"
        env["KODDI_DATA_DIR"] = str(profile)
        if windows:
            from smoke_tauri import check_worker

            assert package.name == "DokkyApp.exe" and package.with_name("dokky-backend.exe").is_file()
            exe = package
            check_worker(exe, tmp, env)
        elif sys.platform == "linux":
            exe = package
            assert exe.name == "DokkyApp" and os.access(exe, os.X_OK)
            assert (exe.parent / "koddi/desktop/web-next/index.html").is_file()
            assert not (exe.parent / "PySide6").exists()
            check_browser(exe.parent)
            check_pending(exe.with_name("dokky-backend"), tmp, env)
        else:
            assert sys.platform == "darwin" and package.suffix == ".app"
            exe = package / "Contents/MacOS/DokkyApp"
            check_browser(exe.parent)
            check_pending(exe.with_name("dokky-backend"), tmp, env)

    profile.mkdir()
    geometry = profile / "window.json"
    geometry.write_text(json.dumps(dict(width=1000, height=660, x=20, y=30, maximized=False)))
    if windows:
        (profile / "render-mode").write_text("software")
    previous_port = None
    for attempt in range(2):
        (profile / "updates/ready.json").unlink(missing_ok=True)
        started = time.monotonic()
        wait = None
        flags = [] if sys.platform == "linux" and attempt == 0 else ["--prefer-software"]
        proc = subprocess.Popen([exe, *flags], cwd=exe.parent, env=env)
        try:
            if portable:
                assert proc.wait(timeout=10) == 0
                pid, wait = windows_window(profile)
            else:
                pid = proc.pid
            try:
                wait_ready(profile, pid, 45 if windows else 75)
            except AssertionError:
                ready = profile / "updates/ready.json"
                saved = profile / "ui-port"
                same = saved.exists() and saved.read_text().strip() == str(previous_port)
                print(f"Start {attempt + 1} stalled, exit={proc.poll()}, ready={ready.exists()}, "
                      f"same_origin={same}, version={(profile / 'newest-version').exists()}", flush=True)
                raise
            port = int((profile / "ui-port").read_text())
            print(f"Start {attempt + 1} interactive in {time.monotonic() - started:.2f}s", flush=True)
            if attempt:
                assert port == previous_port, "Lost browser storage origin on restart"
            elif sys.platform == "linux":
                subprocess.run([exe], cwd=exe.parent, env=env, check=True, timeout=20)
                assert proc.poll() is None
                wait_ready(profile, pid)
            if sys.platform == "linux" and os.environ.get("DOKKY_TEST_SCREENSHOT"):
                shot = Path(os.environ["DOKKY_TEST_SCREENSHOT"])
                check_linux_paint(shot if not attempt else shot.with_name("dokky-software.png"))
            previous_port = port
            if windows:
                assert (profile / "render-starting").read_text().split()[0] == "software"
            # Prove the shell actually writes its state on exit, rather than
            # just reading the same fixture twice.
            geometry.unlink(missing_ok=True)
        finally:
            (profile / "dokky-quit.signal").touch()
            if wait is not None:
                wait()
            elif proc.poll() is None:
                assert proc.wait(timeout=20) == 0
        assert not (profile / "render-starting").exists()
        frame = json.loads(geometry.read_bytes())
        assert abs(frame["width"] - 1000) <= 2 and abs(frame["height"] - 660) <= 2, frame
        assert not frame["maximized"]
    print("OK: launcher, ready PID, restart, browser origin, window state, clean exit")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="dokky-upgrade-", ignore_cleanup_errors=True) as folder:
        check(Path(sys.argv[1]).resolve(), Path(folder).resolve())

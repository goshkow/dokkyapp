"""Два запуска локальной подписанной сборки с одного тома DMG, на чистом профиле без входа."""

import argparse
import hashlib
import json
import os
import plistlib
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import build_opener, ProxyHandler


def launch(app: Path, folder: Path) -> float:
    import AppKit

    env = {k: v for k, v in os.environ.items() if not k.startswith(("KODDI_", "DOKKY_"))}
    env["KODDI_DATA_DIR"] = str(folder)
    opener = build_opener(ProxyHandler({}))
    start = time.monotonic()
    proc = subprocess.Popen([str(app / "Contents/MacOS/DokkyApp")], cwd=folder, env=env,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        port_file, path = folder / "ui-port", folder / "koddi.sqlite3"
        while time.monotonic() - start < 90:
            if proc.poll() is not None:
                raise RuntimeError("Ранний выход из приложения")
            if port_file.exists() and path.exists() and (port := port_file.read_text().strip()):
                try:
                    with opener.open(f"http://127.0.0.1:{int(port)}/api/health",timeout=.4):
                        raise RuntimeError("API принял запрос без ключа окна")
                except HTTPError as exc:
                    if exc.code != 404:
                        raise
                    elapsed = round(time.monotonic() - start, 3)
                    break
                except (TimeoutError, URLError):
                    pass
            time.sleep(.05)
        else:
            raise TimeoutError("Не дождались локального API")
        time.sleep(5)
        with sqlite3.connect(f"file:{path}?mode=ro", uri=True) as db:
            db.execute("SELECT id FROM chats LIMIT 1").fetchone()
        db.close()
        if proc.poll() is not None or not AppKit.NSRunningApplication.runningApplicationWithProcessIdentifier_(proc.pid):
            raise RuntimeError("Окно не запустилось")
        return elapsed
    finally:
        if proc.poll() is None:
            own = AppKit.NSRunningApplication.runningApplicationWithProcessIdentifier_(proc.pid)
            if own:
                own.terminate()
            try:
                proc.wait(timeout=12)
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(timeout=8)


def benchmark(image: Path):
    info = json.loads(image.with_suffix(".json").read_text())
    with image.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != info["sha256"]:
            raise ValueError("Контрольная сумма образа отличается")
    mount = plistlib.loads(subprocess.check_output(["hdiutil","attach","-nobrowse","-readonly","-plist",str(image)]))
    volume = Path(next(e["mount-point"] for e in mount["system-entities"] if e.get("mount-point")))
    try:
        if volume.parent != Path("/Volumes"):
            raise ValueError("Ожидался отдельный том")
        app = volume / "Докки.app"
        if app.is_symlink() or not (app / "Contents/MacOS/DokkyApp").resolve().is_relative_to(volume):
            raise ValueError("Некорректный путь приложения")
        subprocess.run(["codesign", "--verify", "--deep", "--strict", str(app)], check=True)
        if plistlib.loads((app / "Contents/Info.plist").read_bytes()).get("CFBundleIdentifier") != "com.goshkow.dokky":
            raise ValueError("Другое приложение")
        with tempfile.TemporaryDirectory(prefix="dokky-start-") as directory:
            result = [launch(app, Path(directory)) for _ in range(2)]
        return {"version": info["app_version"], "source": "mounted_dmg", "api_first_s": result[0],
                "api_repeat_s": result[1], "authenticated": False}
    finally:
        # WebKit может ещё держать том несколько секунд после выхода приложения
        for delay in (1, 2, 4, 8, 12):
            time.sleep(delay)
            proc = subprocess.run(["hdiutil", "detach", str(volume)], capture_output=True)
            if proc.returncode != 16:
                break
        proc.check_returncode()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    args = parser.parse_args()
    if sys.platform != "darwin" or args.image.suffix != ".dmg":
        parser.error("Нужны macOS и локальная сборка DMG")
    print(json.dumps(benchmark(args.image.resolve(strict=True))))

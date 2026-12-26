"""Build the same DokkyApp.exe directory layout as the release launcher expects."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import ssl
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MANIFEST = ROOT / "src-tauri" / "Cargo.toml"


def run(*args):
    subprocess.run(args, cwd=ROOT, check=True)


def backend(stage: Path) -> Path:
    run(sys.executable, "scripts/fetch_agent_desktop.py")
    # Some Python distributions load a separate distrust list relative to ssl.py
    # on every SSLContext construction, even when httpx supplies certifi's roots.
    distrust = Path(ssl.__file__).with_name("codex-rejected-cas.pem")
    ssl_data = ["--add-data", f"{distrust}:."] if distrust.is_file() else []
    run(sys.executable, "-m", "PyInstaller", "--onedir", "--contents-directory", ".",
        "--workpath", stage / "work", "--distpath", stage / "dist", "--specpath", stage,
        "--name", "dokky-backend", "--paths", ROOT / "backend", "--console",
        "--exclude-module", "PySide6", "--exclude-module", "pytest",
        "--exclude-module", "numpy", "--exclude-module", "tkinter",
        "--collect-submodules", "koddi", "--collect-all", "pi_heif",
        "--collect-data", "certifi", *ssl_data, "--collect-submodules", "uvicorn",
        "--collect-all", "playwright", "backend/koddi/desktop/sidecar.py")
    app = stage / "dist" / "dokky-backend"
    for folder in ("prompts", "locales", "koddi/computer_use/native", "koddi/codeintel/native",
                   "koddi/licenses", "koddi/desktop/web-next", "koddi/storage/migrations"):
        src = ROOT / "backend" / folder if folder.startswith("koddi/") else ROOT / folder
        shutil.copytree(src, app / folder, dirs_exist_ok=True, ignore=shutil.ignore_patterns("__pycache__"))
    fx = Path(os.environ["WINDIR"]) / "Microsoft.NET/Framework64/v4.0.30319"
    run(fx / "csc.exe", "/nologo", "/codepage:65001", "/optimize+",
        f"/out:{app / 'koddi/computer_use/native/DokkyWindow.exe'}",
        "/r:Accessibility.dll", "/r:System.Drawing.dll", "/r:System.Windows.Forms.dll",
        "/r:System.Web.Extensions.dll", *(f"/r:{fx / 'WPF' / name}.dll" for name in
          ("WindowsBase", "UIAutomationClient", "UIAutomationTypes")), ROOT / "scripts/computer/Window.cs")
    return app


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--native-smoke", action="store_true", help="Test the packaged window without a WebView2 debug port")
    args = parser.parse_args()
    if sys.platform != "win32":
        raise SystemExit("Требуется Windows")
    output = ROOT / "dist_tauri"
    output.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output, prefix="stage-") as work:
        app = backend(Path(work))
        run("cargo", "build", "--locked", "--release", "--features", "custom-protocol", "--manifest-path", MANIFEST)
        meta = subprocess.check_output(["cargo", "metadata", "--format-version", "1", "--no-deps",
                                        "--manifest-path", MANIFEST], cwd=ROOT)
        target = Path(json.loads(meta)["target_directory"]) / "release"
        shutil.copy2(target / "dokky.exe", app / "DokkyApp.exe")
        loader = target / "WebView2Loader.dll"
        if loader.exists():
            shutil.copy2(loader, app)
        # Chromium contains deeply nested paths. Assemble directly in the short
        # destination, keeping any previously tested versions intact.
        dest = Path(tempfile.mkdtemp(dir=output, prefix="")) / "Dokky"
        app.rename(dest)
        run(sys.executable, "scripts/bundle_browser.py", dest)
        smoke = "scripts/smoke_tauri_upgrade.py" if args.native_smoke else "scripts/smoke_tauri.py"
        run(sys.executable, smoke, dest / "DokkyApp.exe")
        # Give the local preview its own persistent profile. Do not register
        # shortcuts, replace the installed copy, or force WARP in the package.
        (dest.parent / "Dokky-Tauri.cmd").write_text(
            '@echo off\nsetlocal\n'
            'set "KODDI_DATA_DIR=%LOCALAPPDATA%\\DokkyDev\\TauriPreview"\n'
            'start "" /D "%~dp0Dokky" "%~dp0Dokky\\DokkyApp.exe" --prefer-software\n',
            encoding="ascii", newline="\r\n",
        )
        # Keep a stable local entry point without replacing a running version.
        shortcut = output / "Dokky-Tauri.cmd"
        pending = dest.parent / "shortcut.tmp"
        pending.write_text(f'@"%~dp0{dest.parent.name}\\Dokky-Tauri.cmd"\n', encoding="ascii", newline="\r\n")
        pending.replace(shortcut)
        print(dest / "DokkyApp.exe")


if __name__ == "__main__":
    main()
